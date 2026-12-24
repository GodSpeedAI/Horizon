/** @jsxImportSource react */
/**
 * A note with a source: one paragraph kept in Workbench (REQ-SRC-004, REQ-SRC-007). The person sees source and
 * destination together and confirms them; the source of a saved wording is opened again only on request.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { referenceOf } from "../../domain/document.ts";
import type { PinnedSource } from "../../domain/source.ts";
import { Unsaved, useUnsaved } from "./unsaved.ts";
import type { SourcePreview, SourceReceipt } from "../../capabilities/source-notes.ts";
import type { NoteView } from "../../capabilities/notes.ts";
import type { SourceContent } from "../../domain/source.ts";

export interface SourceDraft {
  readonly reference: string;
  readonly case_ref: string;
  readonly body: string;
  readonly tags: readonly string[];
  readonly shared_with_agents: boolean;
  readonly note_id: string | null;
  readonly expected_rev: number | null;
}
/** `refused` is the server's own no. Without it nobody knows whether the request arrived. */
type Refused = { readonly ok: false; readonly refused?: boolean; readonly message: string };
export interface SourceIo {
  /** While presenting, no source is on the screen, also not one opened before. */
  readonly presenting: boolean;
  readonly prepare: (draft: SourceDraft) => Promise<{ readonly ok: true; readonly preview: SourcePreview } | Refused>;
  readonly save: (requestId: string, draft: SourceDraft) => Promise<{ readonly ok: true; readonly receipt: SourceReceipt; readonly note: NoteView } | Refused>;
  readonly open: (noteId: string, rev: number, reference: string) => Promise<{ readonly ok: true; readonly source: SourceContent } | Refused>;
}

function SourceWords({ source }: { readonly source: SourceContent }): ReactNode {
  const live = /^https?:\/\//i.test(source.url);
  return (
    <figure className="source-words">
      <blockquote dir="auto">{source.text}</blockquote>
      <figcaption>
        <span dir="auto">{source.title || "A page without a title"}</span>, seen {source.observed_at.slice(0, 16).replace("T", " ")} UTC
        <br />
        <span className="muted">{source.url}</span>{" "}
        {live ? (
          <a href={source.url} target="_blank" rel="noopener noreferrer">
            Open the page as it is now
          </a>
        ) : null}
      </figcaption>
    </figure>
  );
}

const WHILE_PRESENTING = "You are presenting, so sources are not shown.";

/** The source of one saved wording. Nothing is asked of Workbench until the person opens it. */
export function SavedSource({ note, rev, pin, io, onWriteFrom }: { readonly note: Pick<NoteView, "note_id">; readonly rev: number; readonly pin: PinnedSource; readonly io: SourceIo; readonly onWriteFrom?: (() => void) | undefined }): ReactNode {
  const [shown, setShown] = useState<{ readonly source: SourceContent } | { readonly message: string } | "asking" | null>(null);
  const presenting = useRef(io.presenting);
  presenting.current = io.presenting;
  useEffect(() => { if (io.presenting) setShown(null); }, [io.presenting]);
  const open = async (): Promise<void> => {
    setShown("asking");
    const answer = await io.open(note.note_id, rev, referenceOf(pin));
    if (presenting.current) return setShown({ message: WHILE_PRESENTING });
    setShown(answer.ok ? { source: answer.source } : { message: answer.message });
  };
  return (
    <section className="saved-source" aria-label="A source, observed on a page" data-source-rev={rev} data-source={pin.capture_ref}>
      {!io.presenting && shown !== null && shown !== "asking" && "source" in shown ? <SourceWords source={shown.source} /> : <p>A source from Workbench.</p>}
      {shown !== null && shown !== "asking" && "message" in shown ? <p role="status">Source not available. {shown.message}</p> : null}
      <button type="button" disabled={shown === "asking"} onClick={() => void open()}>
        {shown === null || shown === "asking" ? "Open the source" : "Open the source again"}
      </button>
      {onWriteFrom ? <button type="button" onClick={onWriteFrom}>Write from this source</button> : null}
    </section>
  );
}

/** What was typed in this form and not saved, by note or by case, in this page only. The confirmation is asked again, except
 * where a save was sent and its answer never came: that same request is kept, so it cannot become a second note. */
type Confirming = { readonly draft: SourceDraft; readonly preview: SourcePreview };
const unsaved = new Unsaved<{ readonly note: NoteView | null; readonly reference: string; readonly body: string; readonly caseRef: string; readonly sent: Confirming | null }>();
const keyFor = (note: NoteView | null, caseRef: string | undefined): string => (note === null ? `case ${caseRef ?? ""}` : `note ${note.note_id}`);
export const hasUnsavedSource = (note: NoteView | null, caseRef?: string): boolean => unsaved.get(keyFor(note, caseRef)) !== undefined;

export function SourceNoteForm({ io, note: current, reference: named, cases, onDone: done }: { /** A reference already standing in the text of `note`. */ readonly reference?: string | undefined;  readonly io: SourceIo; readonly note: NoteView | null; readonly cases: readonly { readonly case_ref: string; readonly purpose: string }[]; readonly onDone: (saved: NoteView | null) => void }): ReactNode {
  // The wording the person started from. A newer one arriving meanwhile is refused at the save, never overwritten.
  const key = keyFor(current, cases[0]?.case_ref);
  const kept = named === undefined ? unsaved.get(key) : undefined;
  const [note] = useState(kept === undefined ? current : kept.note);
  const [reference, setReference] = useState(kept?.reference ?? named ?? "");
  const [body, setBody] = useState(kept?.body ?? note?.body ?? "");
  const [caseRef, setCaseRef] = useState(kept?.caseRef ?? cases[0]?.case_ref ?? "");
  const [sent, setSent] = useState<Confirming | null>(kept?.sent ?? null);
  const [confirming, setConfirming] = useState<Confirming | null>(sent);
  const onDone = useUnsaved(unsaved, key, sent === null && reference === "" && body === (note?.body ?? "") && caseRef === (cases[0]?.case_ref ?? "") ? null : { note, reference, body, caseRef, sent }, done);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const look = async (): Promise<void> => {
    const draft: SourceDraft = { reference, case_ref: caseRef, body, tags: note?.tags ?? [], shared_with_agents: note?.shared_with_agents === true, note_id: note?.note_id ?? null, expected_rev: note?.rev ?? null };
    setBusy(true);
    setMessage(null);
    const answer = await io.prepare(draft);
    setBusy(false);
    if (answer.ok) setConfirming({ draft, preview: answer.preview });
    else setMessage(answer.message);
  };
  // Pressed again after a lost answer, this is the same request: it returns the same receipt and saves nothing twice.
  const save = async (): Promise<void> => {
    if (confirming === null) return;
    setBusy(true);
    setMessage(null);
    setSent(confirming);
    const answer = await io.save(confirming.preview.confirmation_id, confirming.draft);
    setBusy(false);
    // Details may have shown something else meanwhile: what is kept is settled by its request, not by what this form last drew.
    const left = unsaved.get(key);
    if (left?.sent?.preview.confirmation_id === confirming.preview.confirmation_id && (answer.ok || answer.refused === true)) unsaved.keep(key, answer.ok ? null : { ...left, sent: null });
    if (answer.ok) return onDone(answer.note);
    // Refused is an answer: nothing was saved, so a new request is safe.
    if (answer.refused === true) setSent(null);
    setMessage(answer.message);
  };

  if (confirming !== null) {
    const { preview, draft } = confirming;
    return (
      <form className="note-editor" aria-label="Confirm the source and the note" data-source-confirm onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <h4>Source</h4>
        {io.presenting ? <p role="status">{WHILE_PRESENTING} Go back, or stop presenting to see what you confirm.</p> : <SourceWords source={preview.source} />}
        <h4>Goes to</h4>
        <p>
          Case: <strong dir="auto">{preview.destination.case_title}</strong>
          <br />
          {preview.destination.note === "new" ? "A new note" : <>Your note <strong dir="auto">{preview.destination.note.body.split("\n")[0]?.slice(0, 80)}</strong>, wording {preview.destination.note.rev}. A new wording is saved and this one is kept.</>}
          <br />
          {draft.shared_with_agents ? "Your connected agents can read this note." : "Only you can read this note."}
        </p>
        <h4>Your words</h4>
        <p className="source-note-words" dir="auto">{draft.body}</p>
        <p className="row">
          <button type="submit" className="primary" disabled={busy || io.presenting} autoFocus>Save with this source</button>
          <button type="button" disabled={busy || sent !== null} onClick={() => { setConfirming(null); setMessage(null); }}>Back</button>
        </p>
        {message ? <p role="alert">{message}</p> : null}
        {sent !== null && !busy ? <p className="muted">Whether this was saved is not known yet. Press Save again: nothing is saved twice. After that you can go back and change it.</p> : null}
        <p className="muted">A source is something you read. It is not evidence, and it cannot make a check pass.</p>
      </form>
    );
  }
  return (
    <form className="note-editor" aria-label={note === null ? "New note from Workbench" : "Give this note a source"} data-source-form onSubmit={(event) => { event.preventDefault(); void look(); }}>
      <label>
        Reference from Workbench
        <input type="text" value={reference} autoFocus spellCheck={false} onChange={(event) => setReference(event.target.value)} />
      </label>
      <p className="muted">In Workbench, select a paragraph in Inspect, press Keep for a Desk note, and copy the reference.</p>
      {cases.length > 1 ? (
        <label>
          Case
          <select value={caseRef} onChange={(event) => setCaseRef(event.target.value)}>
            {cases.map((c) => <option key={c.case_ref} value={c.case_ref}>{c.purpose}</option>)}
          </select>
        </label>
      ) : null}
      <label>
        Your words
        <textarea value={body} rows={5} dir="auto" onChange={(event) => setBody(event.target.value)} />
      </label>
      <p className="row">
        <button type="submit" disabled={busy || reference.trim() === "" || body.trim() === "" || caseRef === ""}>Look at source and note</button>
        <button type="button" onClick={() => onDone(null)}>Cancel</button>
      </p>
      {message ? <p role="alert">{message}</p> : null}
    </form>
  );
}
