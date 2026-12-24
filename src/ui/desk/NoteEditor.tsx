/** @jsxImportSource react */
/**
 * Notes are written by people and never shown by agents, so the desk draws them with its own components (ruling CF10):
 * the page-part vocabulary has no note part. Every piece of text goes through React's escaping; nothing is injected as markup.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { NoteRevision, NoteView } from "../../capabilities/notes.ts";
import { timeLabel } from "./model.ts";
import type { BoardIo } from "./CaseBoard.tsx";
import { SavedSource, type SourceIo } from "./SourceNote.tsx";
import type { LinkKind } from "../../domain/note.ts";

export interface NoteIo {
  /** The case as a place to arrange notes. Absent: the screen offers none. */
  readonly board?: BoardIo;
  /** Notes with a source from Workbench. Absent: the screen offers none. */
  readonly source?: SourceIo;
  readonly saveNote: (input: { body: string; note_id?: string; expected_rev?: number; tags?: string[]; case_ref?: string | null; shared_with_agents?: boolean }) => Promise<{ ok: true; note: NoteView; recorded_words?: string } | { ok: false; message: string }>;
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
export function NoteBody({ body, onLink }: { readonly body: string; readonly onLink: OpenLink }): ReactNode {
  return (
    <div className="note-body" dir="auto">
      {body.split("\n").map((line, index) => {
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
const unsaved = new Map<string, { readonly rev: number; readonly body: string; readonly tags: string; readonly shared: boolean }>();

export function NoteEditor({ note, io, timeZone, onDone: done }: { readonly note: NoteView; readonly io: NoteIo; readonly timeZone: string; readonly onDone: (saved: NoteView | null) => void }): ReactNode {
  // Saved against the wording the person started from: a newer one arriving meanwhile is never overwritten.
  const kept = unsaved.get(note.note_id);
  const [openedRev] = useState(kept?.rev ?? note.rev);
  const [body, setBody] = useState(kept?.body ?? note.body);
  const [tags, setTags] = useState(kept?.tags ?? note.tags.join(", "));
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [shared, setShared] = useState(kept?.shared ?? note.shared_with_agents === true);
  const [asOpened] = useState({ body, tags, shared, kept: kept !== undefined });
  useEffect(() => {
    if (asOpened.kept || body !== asOpened.body || tags !== asOpened.tags || shared !== asOpened.shared) unsaved.set(note.note_id, { rev: openedRev, body, tags, shared });
  }, [note.note_id, openedRev, asOpened, body, tags, shared]);
  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  // The answer may come when Details shows something else: only what was saved is let go, and nothing else is closed.
  const onDone = (after: NoteView | null): void => {
    const now = unsaved.get(note.note_id);
    if (now !== undefined && now.body === body && now.tags === tags && now.shared === shared) unsaved.delete(note.note_id);
    if (here.current) done(after);
  };
  // A note that was saved but not recorded in the conversation stays open until its warning has been seen.
  const [saved, setSaved] = useState<{ readonly note: NoteView; readonly warning: string } | null>(null);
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
      <NoteBody body={note.body} onLink={onLink} />
      <TagList tags={note.tags} />
    </article>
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
          <NoteBody body={revision.body} onLink={onLink} />
          {revision.source && source ? <SavedSource note={revision} rev={revision.rev} io={source} /> : null}
        </li>
      ))}
    </ol>
  );
}
