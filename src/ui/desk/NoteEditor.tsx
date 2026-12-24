/** @jsxImportSource react */
/**
 * Notes are written by people and never shown by agents, so the desk draws them with its own components (ruling CF10):
 * the page-part vocabulary has no note part. Every piece of text goes through React's escaping; nothing is injected as markup.
 */
import { useState, type ReactNode } from "react";
import type { NoteRevision, NoteView } from "../../capabilities/notes.ts";
import { timeLabel } from "./model.ts";
import { passagesOf, movedPassage, notPlaced, referenceOf, sourceAt, sourcesOf, unconfirmedReference } from "../../domain/document.ts";
import type { PinnedSource } from "../../domain/source.ts";
import { Unsaved, useUnsaved } from "./unsaved.ts";
import type { BoardIo } from "./CaseBoard.tsx";
import { SavedSource, type SourceIo } from "./SourceNote.tsx";
import type { LinkKind } from "../../domain/note.ts";

export interface NoteIo {
  /** The case as a place to arrange notes. Absent: the screen offers none. */
  readonly board?: BoardIo;
  /** Notes with a source from Workbench. Absent: the screen offers none. */
  readonly source?: SourceIo;
  readonly saveNote: (input: { body: string; note_id?: string; expected_rev?: number; tags?: string[]; case_ref?: string | null; shared_with_agents?: boolean; new_id?: string; from_note?: string; from_rev?: number; from_reference?: string }) => Promise<{ ok: true; note: NoteView; recorded_words?: string } | { ok: false; message: string; saved_before?: boolean }>;
}

const TOKEN = /\[\[(case|step|session|record|day|note):([^|\]]{1,300})\|([^\]]{0,200})\]\]/g;

export type OpenLink = (kind: LinkKind, ref: string) => void;

function Line({ text, onLink }: { readonly text: string; readonly onLink: OpenLink }): ReactNode {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(TOKEN)) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    const [, kind, ref, label] = match as unknown as [string, LinkKind, string, string];
    parts.push(
      <button key={`${match.index}`} type="button" className="link-box" data-link-kind={kind} onClick={() => onLink(kind, ref)}>
        {label || ref}
      </button>,
    );
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

/** The body as paragraphs and checklists. A checklist item says "To do" or "Done" in words. */
export function NoteBody({ body, onLink, sources = [], source = () => <p className="muted">A source from Workbench.</p> }: { readonly body: string; readonly onLink: OpenLink; readonly sources?: readonly PinnedSource[]; /** How a source is shown where it stands. */ readonly source?: (pin: PinnedSource) => ReactNode }): ReactNode {
  const all = body.split("\n");
  const stood = new Set<string>();
  return (
    <div className="note-body" dir="auto">
      {all.map((line, index) => {
        // A second line with the same reference is only text: one source stands in one place.
        const pin = stood.has(line.trim()) ? undefined : sourceAt(line, sources);
        if (pin !== undefined) stood.add(line.trim());
        if (pin !== undefined) return <div key={index}>{source(pin)}</div>;
        const item = /^\s*[-*] \[( |x|X)\] (.*)$/.exec(line);
        if (item) {
          const done = item[1] !== " ";
          return (
            <p key={index} className="check-item" data-done={done ? "yes" : "no"}>
              <span className="check-word">{done ? "Done:" : "To do:"}</span> <Line text={item[2] ?? ""} onLink={onLink} />
            </p>
          );
        }
        return line.trim() === "" ? <br key={index} /> : (
          <p key={index}>
            <Line text={line} onLink={onLink} />
          </p>
        );
      })}
    </div>
  );
}

export function TagList({ tags }: { readonly tags: readonly string[] }): ReactNode {
  if (tags.length === 0) return null;
  return (
    <ul className="tags" aria-label="Tags">
      {tags.map((tag) => (
        <li key={tag}>Tag: {tag}</li>
      ))}
    </ul>
  );
}

/** Edit one note: a new revision is saved and the earlier wording is kept. */
/** Words not saved yet, by note, in this page only: looking at another item in Details does not lose them. */
const unsaved = new Unsaved<{ readonly rev: number; readonly body: string; readonly tags: string; readonly shared: boolean; readonly asOpened: string }>();

/** The note with the words typed for it and not saved, if there are any. */
export function withTyped(note: NoteView): NoteView {
  const kept = unsaved.get(note.note_id);
  return kept === undefined ? note : { ...note, rev: kept.rev, body: kept.body, tags: kept.tags.split(/[,\s]+/).filter(Boolean), shared_with_agents: kept.shared };
}
/** These words were saved another way, with a source. Others typed for the note stay. */
export const letGo = (noteId: string, saved: string): void => { if (unsaved.get(noteId)?.body === saved) unsaved.keep(noteId, null); };

export function NoteEditor({ note, io, timeZone, onDone: done, onSource }: { /** Look at a source that is named in the text and not confirmed yet. */ readonly onSource?: ((reference: string, words: NoteView) => void) | undefined; readonly note: NoteView; readonly io: NoteIo; readonly timeZone: string; readonly onDone: (saved: NoteView | null) => void }): ReactNode {
  // Saved against the wording the person started from: a newer one arriving meanwhile is never overwritten.
  const kept = unsaved.get(note.note_id);
  const [openedRev] = useState(kept?.rev ?? note.rev);
  const [body, setBody] = useState(kept?.body ?? note.body);
  const [tags, setTags] = useState(kept?.tags ?? note.tags.join(", "));
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [shared, setShared] = useState(kept?.shared ?? note.shared_with_agents === true);
  const [asOpened] = useState(kept?.asOpened ?? JSON.stringify([body, tags, shared]));
  // A note that was saved but not recorded in the conversation stays open until its warning has been seen.
  const [saved, setSaved] = useState<{ readonly note: NoteView; readonly warning: string } | null>(null);
  const onDone = useUnsaved(unsaved, note.note_id, saved !== null || JSON.stringify([body, tags, shared]) === asOpened ? null : { rev: openedRev, body, tags, shared, asOpened }, done);
  const save = async (): Promise<void> => {
    setBusy(true);
    const result = await io.saveNote({ note_id: note.note_id, expected_rev: openedRev, body, tags: tags.split(/[,\s]+/).filter(Boolean), shared_with_agents: shared });
    setBusy(false);
    if (!result.ok) setMessage(result.message);
    else if (result.recorded_words) setSaved({ note: result.note, warning: result.recorded_words });
    else onDone(result.note);
  };
  return (
    <form
      className="note-editor"
      aria-label={`Edit the note from ${timeLabel(note.created_at, timeZone)}`}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <label>
        Note
        <textarea value={body} readOnly={busy} rows={6} dir="auto" onChange={(event) => setBody(event.target.value)} autoFocus />
      </label>
      {onSource && unconfirmedReference(body, note.sources) !== null ? (
        <p>
          The text names a source that is not confirmed. Saved like this, it is only text.{" "}
          <button type="button" disabled={busy} onClick={() => onSource(unconfirmedReference(body, note.sources)!, { ...note, rev: openedRev, body, tags: tags.split(/[,\s]+/).filter(Boolean), shared_with_agents: shared })}>Look at this source</button>
        </p>
      ) : null}
      {passagesOf(body).length > 1 ? (
        <details data-order>
          <summary>Order of the {passagesOf(body).length} parts</summary>
          <ol>
            {passagesOf(body).map((passage, index, all) => {
              const name = sourceAt(passage, note.sources) ? "A source from Workbench" : passage.trim().slice(0, 60);
              const move = (by: -1 | 1) => (): void => { if (!busy && saved === null) setBody(movedPassage(body, index, by)); };
              return (
                <li key={index}>
                  <span dir="auto">{name}</span> <button type="button" aria-disabled={index === 0} aria-label={`Up: ${name}`} onClick={move(-1)}>Up</button> <button type="button" aria-disabled={index === all.length - 1} aria-label={`Down: ${name}`} onClick={move(1)}>Down</button>
                </li>
              );
            })}
          </ol>
        </details>
      ) : null}
      <label>
        Tags (separate with commas)
        <input type="text" value={tags} readOnly={busy} onChange={(event) => setTags(event.target.value)} />
      </label>
      <label className="row" data-share-with-agents>
        <input type="checkbox" checked={shared} disabled={busy} onChange={(event) => setShared(event.target.checked)} /> Let agents read this note
      </label>
      <p className="muted">{shared ? "Agents can read this note." : "Agents cannot read this note. Only you can."}</p>
      <p className="muted">Saving keeps the earlier wording. A tag is a label to find things by; it does not approve or prove anything.</p>
      {message !== null ? (
        <p role="alert" className="error">
          {message}
        </p>
      ) : null}
      {saved !== null ? (
        <p role="status" className="warn" data-recorded-warning>
          The note was saved. {saved.warning}
        </p>
      ) : null}
      <div className="row">
        {saved !== null ? (
          <button type="button" className="primary" onClick={() => onDone(saved.note)}>
            Close
          </button>
        ) : (
          <>
            <button type="submit" className="primary" disabled={busy}>
              {busy ? "Saving…" : "Save changes"}
            </button>
            <button type="button" onClick={() => onDone(null)}>
              Cancel (Esc)
            </button>
          </>
        )}
      </div>
    </form>
  );
}

/** One note as it reads in a list. */
export function NoteCard({ note, timeZone, onLink }: { readonly note: NoteView; readonly timeZone: string; readonly onLink: OpenLink }): ReactNode {
  return (
    <article className="note" data-note-id={note.note_id}>
      <p className="meta">
        <time dateTime={note.created_at}>{timeLabel(note.created_at, timeZone)}</time> · {note.rev > 1 ? `edited, revision ${note.rev}` : "first version"}
        {note.cases.length > 0 ? " · on a case" : ""}{note.shared_with_agents === true ? " · shared with agents" : ""}
      </p>
      <NoteBody body={note.body} sources={note.sources} onLink={onLink} />
      <TagList tags={note.tags} />
    </article>
  );
}

/** One exact wording with its own sources: where they stand in the text, and below it those that stand nowhere in it. */
export function SourcedBody({ note, onLink, io, onWriteFrom }: { readonly note: Pick<NoteRevision, "note_id" | "rev" | "body" | "source" | "sources">; readonly onLink: OpenLink; readonly io: SourceIo | undefined; readonly onWriteFrom?: (pin: PinnedSource) => void }): ReactNode {
  const sources = sourcesOf(note);
  const one = (pin: PinnedSource): ReactNode => io ? <SavedSource key={`${note.note_id}:${note.rev}:${referenceOf(pin)}`} note={note} rev={note.rev} pin={pin} io={io} onWriteFrom={onWriteFrom && (() => onWriteFrom(pin))} /> : <p className="muted">A source from Workbench.</p>;
  return (
    <>
      <NoteBody body={note.body} onLink={onLink} sources={sources} source={one} />
      {notPlaced(note.body, sources).map((pin) => <div key={referenceOf(pin)}>{one(pin)}</div>)}
    </>
  );
}

/** What a new note is written from, and the words kept while they are not saved. */
export interface WriteFrom {
  readonly note_id: string;
  readonly rev: number;
  readonly reference?: string;
}
/** Kept by what it is written from and the case it goes to, with the exact wording it was begun from: a newer wording neither hides nor replaces that. */
const unsavedFrom = new Unsaved<{ readonly from: WriteFrom; readonly body: string; readonly new_id: string }>();
const fromKey = (from: WriteFrom, caseRef: string | null): string => JSON.stringify([from.note_id, from.reference ?? null, caseRef]);

/** A new note in the person's own words, which names what it was written from. The input stays as it is. */
export function WriteFromForm({ from: asked, caseRef, io, onDone: done }: { readonly from: WriteFrom; readonly caseRef: string | null; readonly io: NoteIo; readonly onDone: (saved: NoteView | null) => void }): ReactNode {
  const kept = unsavedFrom.get(fromKey(asked, caseRef));
  const [from] = useState(kept?.from ?? asked);
  // Asked again after a lost answer it is the same request, and the note is written once.
  const [new_id, setNewId] = useState(() => kept?.new_id ?? crypto.randomUUID());
  // A note that was saved but not recorded in the conversation stays open until its warning has been seen.
  const [saved, setSaved] = useState<{ readonly note: NoteView; readonly warning: string } | null>(null);
  const [body, setBody] = useState(kept?.body ?? "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const onDone = useUnsaved(unsavedFrom, fromKey(from, caseRef), body === "" || saved !== null ? null : { from, body, new_id }, done);
  const save = async (): Promise<void> => {
    setBusy(true);
    const result = await io.saveNote({ body, case_ref: caseRef, new_id, from_note: from.note_id, from_rev: from.rev, ...(from.reference === undefined ? {} : { from_reference: from.reference }) });
    setBusy(false);
    if (result.ok && result.recorded_words) setSaved({ note: result.note, warning: result.recorded_words });
    else if (result.ok) onDone(result.note);
    else {
      if (result.saved_before === true) setNewId(crypto.randomUUID());
      setMessage(result.message);
    }
  };
  if (saved !== null) return (
    <div data-recorded-warning>
      <p role="status" className="warn">The note was saved. {saved.warning}</p>
      <button type="button" className="primary" onClick={() => onDone(saved.note)} autoFocus>Close</button>
    </div>
  );
  return (
    <form className="note-editor" aria-label="Write a new note from this" data-write-from onSubmit={(event) => { event.preventDefault(); if (!busy) void save(); }}>
      <p>{from.reference === undefined ? `Written from wording ${from.rev} of this note.` : `Written from a source of wording ${from.rev} of this note.`} The new note keeps that as where it came from.</p>
      <label>
        Your words
        <textarea value={body} readOnly={busy} rows={6} dir="auto" onChange={(event) => setBody(event.target.value)} autoFocus />
      </label>
      {message !== null ? <p role="alert">{message}</p> : null}
      <p className="row">
        <button type="submit" className="primary" disabled={busy}>Save the new note</button>
        <button type="button" disabled={busy} onClick={() => onDone(null)}>Cancel</button>
      </p>
    </form>
  );
}

/** Where a note came from: the exact wording or source it was written from, opened only when asked for. */
export function Lineage({ from, input, io, onLink, onOpen }: { readonly from: WriteFrom; /** Undefined while it is still being read. */ readonly input: NoteView | null | undefined; readonly io: SourceIo | undefined; readonly onLink: OpenLink; readonly onOpen: (id: string) => void }): ReactNode {
  const [open, setOpen] = useState(false);
  const pin = from.reference === undefined ? undefined : sourceAt(from.reference, input?.sources ?? []);
  return (
    <section aria-label="Where this note came from" data-lineage={from.note_id}>
      <p>
        {from.reference === undefined ? `Written from wording ${from.rev} of another note.` : `Written from a source of wording ${from.rev} of another note.`}{" "}
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide it" : "Show it"}</button>{" "}
        {input ? <button type="button" onClick={() => onOpen(input.note_id)}>Open that note</button> : null}
      </p>
      {!open ? null : input === undefined ? <p role="status">Opening…</p> : input === null || (from.reference !== undefined && pin === undefined) ? (
        <p role="status">What this was written from is not available.</p>
      ) : pin !== undefined ? (
        io ? <SavedSource note={input} rev={from.rev} pin={pin} io={io} /> : <p role="status">The source is not available.</p>
      ) : (
        <figure>
          <figcaption>Your words, as they were then</figcaption>
          <SourcedBody note={input} onLink={onLink} io={io} />
        </figure>
      )}
    </section>
  );
}

export function RevisionList({ history, timeZone, onLink, source }: { readonly history: readonly NoteRevision[]; readonly timeZone: string; readonly onLink: OpenLink; readonly source?: SourceIo | undefined }): ReactNode {
  return (
    <ol className="revisions">
      {history.map((revision) => (
        <li key={`${revision.note_id}:${revision.rev}`}>
          <p className="meta">
            Revision {revision.rev} · {new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(revision.at))} · by {revision.author}
          </p>
          <SourcedBody note={revision} onLink={onLink} io={source} />
        </li>
      ))}
    </ol>
  );
}
