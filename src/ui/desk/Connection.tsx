/** @jsxImportSource react */
/** Connecting two items of a case and reviewing that connection (REQ-DESK-005). Every condition is said in words. */
import { useId, useState, type ReactNode } from "react";
import type { BoardItem } from "../../domain/arrangement.ts";
import { ASSESSMENTS, ASSESSMENT_WORDS, canFollow, CONDITION_WORDS, movedOn, type Assessment, type ConnectionView, type EndView, type Scope } from "../../domain/connection.ts";
import { pinOf } from "../../domain/document.ts";
import type { BoardIo } from "./CaseBoard.tsx";
import { SavedSource, type SourceIo } from "./SourceNote.tsx";

export interface ConnectionWish {
  readonly case_ref: string;
  readonly connection_id?: string;
  readonly expected_rev: number;
  readonly label: string;
  readonly follow: boolean;
  readonly assessment: Assessment;
  readonly first_note: string;
  readonly first_rev: number;
  readonly first_passage?: number;
  readonly first_reference?: string;
  readonly second_note: string;
  readonly second_rev: number;
  readonly second_passage?: number;
  readonly second_reference?: string;
}
/** Tells the board to read again at once instead of at its next turn. */
export const BOARD_CHANGED = "horizon-board-changed";
const LABEL_MAX = 80;

interface Side {
  readonly note_id: string;
  readonly rev: number;
  readonly scope: Scope;
}
const sides = (first: Side, second: Side) => ({
  first_note: first.note_id, first_rev: first.rev, ...(first.scope.passage === undefined ? {} : { first_passage: first.scope.passage }), ...(first.scope.reference === undefined ? {} : { first_reference: first.scope.reference }),
  second_note: second.note_id, second_rev: second.rev, ...(second.scope.passage === undefined ? {} : { second_passage: second.scope.passage }), ...(second.scope.reference === undefined ? {} : { second_reference: second.scope.reference }),
});

/** Which part of a wording is meant. An empty choice stays empty until the person makes one. */
function ScopeSelect({ label, passages, sources, value, onChange }: { readonly label: string; readonly passages: readonly string[]; readonly sources: readonly string[]; readonly value: Scope | null; readonly onChange: (scope: Scope | null) => void }): ReactNode {
  const code = value === null ? "" : value.reference !== undefined ? `s${value.reference}` : value.passage !== undefined ? `p${value.passage}` : "note";
  const read = (raw: string): Scope | null => (raw === "" ? null : raw === "note" ? {} : raw.startsWith("p") ? { passage: Number(raw.slice(1)) } : { reference: raw.slice(1) });
  return (
    <label>
      {label}
      <select value={code} onChange={(event) => onChange(read(event.target.value))}>
        {value === null ? <option value="">Choose the part</option> : null}
        <option value="note">The whole note</option>
        {passages.map((words, index) => (sources.includes(words.trim()) ? null : <option key={index} value={`p${index}`}>Part {index + 1}: {words.trim().slice(0, 60)}</option>))}
        {sources.map((reference, index) => <option key={reference} value={`s${reference}`}>Source {index + 1} from Workbench</option>)}
      </select>
    </label>
  );
}

export function ConnectForm({ caseRef, first, second, io, onDone, onCancel }: { readonly caseRef: string; readonly first: BoardItem | undefined; readonly second: BoardItem | undefined; readonly io: BoardIo; readonly onDone: (view: ConnectionView) => void; readonly onCancel: () => void }): ReactNode {
  // What was on the screen when the two were chosen. That is what is reviewed, also if a note changes meanwhile.
  const [items] = useState({ first, second });
  const [scopes, setScopes] = useState<{ readonly first: Scope; readonly second: Scope }>({ first: {}, second: {} });
  const [label, setLabel] = useState("");
  const [follow, setFollow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  if (!items.first?.available || !items.second?.available) return <p role="alert">One of the items is not available. <button type="button" onClick={onCancel}>Cancel</button></p>;
  const [one, other] = [items.first, items.second];
  const may = canFollow(scopes.first, scopes.second);
  const save = async (): Promise<void> => {
    setBusy(true);
    const answer = await io.connect({ case_ref: caseRef, expected_rev: 0, label, follow: follow && may, assessment: "none", ...sides({ note_id: one.note_id, rev: one.rev, scope: scopes.first }, { note_id: other.note_id, rev: other.rev, scope: scopes.second }) });
    setBusy(false);
    if (answer.ok) onDone(answer.connection);
    else setMessage(answer.message);
  };
  return (
    <form className="connect-form" aria-label="Connect two items" onSubmit={(event) => { event.preventDefault(); if (!busy) void save(); }} onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onCancel(); } }}>
      <label>
        How they are connected, in a few words
        <input type="text" value={label} maxLength={LABEL_MAX} readOnly={busy} autoFocus dir="auto" onChange={(event) => setLabel(event.target.value)} />
      </label>
      <ScopeSelect label={`Of “${one.words.split("\n")[0]!.slice(0, 60)}”`} passages={one.passages} sources={one.sources} value={scopes.first} onChange={(scope) => scope && setScopes({ ...scopes, first: scope })} />
      <ScopeSelect label={`Of “${other.words.split("\n")[0]!.slice(0, 60)}”`} passages={other.passages} sources={other.sources} value={scopes.second} onChange={(scope) => scope && setScopes({ ...scopes, second: scope })} />
      <FollowChoice may={may} value={follow} onChange={setFollow} />
      {message !== null ? <p role="alert">{message}</p> : null}
      <p className="row">
        <button type="submit" className="primary" disabled={busy || label.trim() === ""}>Save the connection</button>
        <button type="button" disabled={busy} onClick={onCancel}>Cancel</button>
      </p>
    </form>
  );
}

function FollowChoice({ may, value, onChange }: { readonly may: boolean; readonly value: boolean; readonly onChange: (value: boolean) => void }): ReactNode {
  if (!may) return <p className="muted">A source is one observation, so there are no changes to follow.</p>;
  return (
    <label className="row">
      <input type="checkbox" checked={value} onChange={(event) => onChange(event.target.checked)} /> Follow changes: compare with the wording now by itself
    </label>
  );
}

/** One line for the list. Not followed, it compares nothing. */
export function summaryOf(view: ConnectionView): string {
  const ends = [view.first, view.second];
  const judged = view.assessment === "none" ? "" : ` ${ASSESSMENT_WORDS[view.assessment]}, by ${view.reviewed_by}${movedOn(view) ? ", for an earlier wording" : ""}.`;
  if (ends.some((end) => end.condition === "not_available")) return `One item is not available.${judged}`;
  if (!view.follow) return `${movedOn(view) ? "Fixed to the wording reviewed; there is a newer one." : "As reviewed."}${judged}`;
  const said = ends.some((end) => end.condition === "cannot_match") ? "Cannot be matched for certain." : ends.some((end) => end.condition === "changed") ? "Changed since it was reviewed." : movedOn(view) ? "No relevant change." : "As reviewed.";
  return said + judged;
}

function End({ end, name, compared, source, adopt, part, onPart }: { readonly end: EndView; readonly name: string; readonly compared: boolean; readonly source: SourceIo | undefined; readonly adopt: boolean; readonly part: Scope | null; readonly onPart: (scope: Scope | null) => void }): ReactNode {
  const [against, setAgainst] = useState("");
  const { reference } = end.scope;
  const heading = useId();
  if (end.condition === "not_available") return <section aria-labelledby={heading}><h4 id={heading}>{name}</h4><p role="status">{CONDITION_WORDS.not_available}</p></section>;
  const others = end.now?.sources.filter((one) => one !== reference) ?? [];
  return (
    <section aria-labelledby={heading} data-end={end.condition}>
      <h4 id={heading}>{name}: <span dir="auto">{end.title}</span></h4>
      <p className="muted">Reviewed: wording {end.rev}{end.scope.passage !== undefined ? `, part ${end.scope.passage + 1}` : reference !== undefined ? ", one source" : ", the whole note"}</p>
      {reference !== undefined ? (
        <>
          {source ? <SavedSource note={end} rev={end.rev} pin={pinOf(reference)} io={source} /> : null}
          <p>{CONDITION_WORDS.observation}</p>
          {others.length > 0 ? (
            <label>
              Compare with
              <select value={against} onChange={(event) => setAgainst(event.target.value)}>
                <option value="">Choose another source of this note</option>
                {others.map((one, index) => <option key={one} value={one}>Another source {index + 1}</option>)}
              </select>
            </label>
          ) : null}
          {against !== "" && end.now ? (
            <div data-compared>
              <p role="status">{pinOf(against).content_digest === pinOf(reference).content_digest ? "The same words in both observations." : "Other words. Read both to judge whether that matters."}</p>
              {source ? <SavedSource key={against} note={end} rev={end.now.rev} pin={pinOf(against)} io={source} /> : null}
            </div>
          ) : null}
        </>
      ) : (
        <blockquote dir="auto" data-reviewed>{end.reviewed}</blockquote>
      )}
      {reference === undefined && compared && end.now ? (
        <>
          <p role="status" data-condition={end.condition}>{CONDITION_WORDS[end.condition]}</p>
          {end.now.rev !== end.rev ? (
            <>
              <p className="muted">Now: wording {end.now.rev}{end.now.scope === null ? ", the whole note" : ""}</p>
              <blockquote dir="auto" data-now>{end.now.words}</blockquote>
            </>
          ) : null}
        </>
      ) : null}
      {adopt && end.now ? <ScopeSelect label="Part to review from now on" passages={end.now.passages} sources={end.now.sources} value={part} onChange={onPart} /> : null}
    </section>
  );
}

/** The wording on the screen for one side: a later one never slips in between looking and saving. */
const nowSide = (end: EndView, part: Scope | null): Side | null => (end.now === null || part === null ? null : { note_id: end.note_id, rev: end.now.rev, scope: part });
const basisSide = (end: EndView): Side => ({ note_id: end.note_id, rev: end.rev, scope: end.scope });

export function ConnectionDetails({ view, io, source, onChange, onOpen }: { readonly view: ConnectionView; readonly io: BoardIo; readonly source: SourceIo | undefined; readonly onChange: (view: ConnectionView | null) => void; readonly onOpen: (noteId: string) => void }): ReactNode {
  // While something is being decided the view it is decided on stays, whatever the board reads meanwhile.
  const [held, hold] = useState<ConnectionView | null>(null);
  const shown = held ?? view;
  const [asked, ask] = useState(false);
  const [label, setLabel] = useState<string | null>(null);
  const [follow, setFollow] = useState<boolean | null>(null);
  const [assessment, setAssessment] = useState<Assessment | null>(null);
  const [adopt, setAdopt] = useState<{ readonly first: Scope | null; readonly second: Scope | null } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const begin = (): void => hold(shown);
  const ends = [shown.first, shown.second];
  const available = ends.every((end) => end.condition !== "not_available");
  const compared = shown.follow || asked || adopt !== null;
  const scopes = adopt ?? { first: shown.first.scope, second: shown.second.scope };
  const may = canFollow(scopes.first ?? {}, scopes.second ?? {});
  const changed = label !== null || follow !== null || assessment !== null || adopt !== null;
  const newer = held !== null && JSON.stringify(held) !== JSON.stringify(view);
  const reset = (): void => {
    hold(null);
    setLabel(null);
    setFollow(null);
    setAssessment(null);
    setAdopt(null);
  };
  const save = async (): Promise<void> => {
    const [first, second] = adopt === null ? [basisSide(shown.first), basisSide(shown.second)] : [nowSide(shown.first, adopt.first), nowSide(shown.second, adopt.second)];
    if (first === null || second === null) return setMessage("Choose the part to review on each side first.");
    setBusy(true);
    // An assessment is of the wordings it was made for: with another basis it is made again.
    const answer = await io.connect({ case_ref: shown.case_ref, connection_id: shown.connection_id, expected_rev: shown.rev, label: label ?? shown.label, follow: (follow ?? shown.follow) && may, assessment: assessment ?? (adopt === null ? shown.assessment : "none"), ...sides(first, second) });
    setBusy(false);
    if (answer.ok) {
      reset();
      setMessage("Saved.");
      onChange(answer.connection);
    } else {
      // The words typed stay; the connection is shown as it is now.
      hold(null);
      setAdopt(null);
      setMessage(answer.message);
    }
    window.dispatchEvent(new Event(BOARD_CHANGED));
  };
  const remove = async (): Promise<void> => {
    setBusy(true);
    const answer = await io.disconnect({ case_ref: shown.case_ref, connection_id: shown.connection_id, expected_rev: shown.rev });
    setBusy(false);
    if (answer.ok) onChange(null);
    else setMessage(answer.message);
    window.dispatchEvent(new Event(BOARD_CHANGED));
  };
  return (
    <div className="connection" data-selected="connection">
      <h3 dir="auto">{shown.label}</h3>
      <End end={shown.first} name="First item" compared={compared} source={source} adopt={adopt !== null} part={scopes.first} onPart={(scope) => setAdopt({ ...scopes, first: scope })} />
      <End end={shown.second} name="Second item" compared={compared} source={source} adopt={adopt !== null} part={scopes.second} onPart={(scope) => setAdopt({ ...scopes, second: scope })} />
      <p data-assessment={shown.assessment}>
        {shown.assessment === "none" ? "Nobody has assessed this connection." : `${ASSESSMENT_WORDS[shown.assessment]}: the judgement of ${shown.reviewed_by}, ${shown.reviewed_at.slice(0, 16).replace("T", " ")} UTC, for wordings ${shown.first.rev} and ${shown.second.rev}.${movedOn(shown) ? " There is a newer wording since." : ""}`}
      </p>
      <p className="muted">Comparing words does not check whether anything is true.</p>
      {available && !shown.follow && !compared && canFollow(shown.first.scope, shown.second.scope) ? <button type="button" onClick={() => ask(true)}>Compare with the wording now</button> : null}
      {available ? (
        <form className="connect-form" aria-label="Review this connection" onSubmit={(event) => { event.preventDefault(); if (!busy) void save(); }}>
          <label>
            Label
            <input type="text" value={label ?? shown.label} maxLength={LABEL_MAX} readOnly={busy} dir="auto" onChange={(event) => { begin(); setLabel(event.target.value); }} />
          </label>
          <label>
            Your assessment
            <select value={assessment ?? (adopt === null ? shown.assessment : "none")} onChange={(event) => { begin(); setAssessment(event.target.value as Assessment); }}>
              {ASSESSMENTS.map((one) => <option key={one} value={one}>{ASSESSMENT_WORDS[one]}</option>)}
            </select>
          </label>
          <FollowChoice may={may} value={follow ?? shown.follow} onChange={(value) => { begin(); setFollow(value); }} />
          {movedOn(shown) || adopt !== null ? (
            <label className="row">
              <input type="checkbox" checked={adopt !== null} onChange={(event) => { begin(); setAdopt(event.target.checked ? { first: shown.first.now!.scope, second: shown.second.now!.scope } : null); }} /> Take the wordings shown as now as the reviewed ones
            </label>
          ) : null}
          {newer ? <p role="status">Something changed since you began. You are deciding on what is shown here.</p> : null}
          <p className="row">
            <button type="submit" className="primary" disabled={busy || !changed || (label ?? shown.label).trim() === ""}>Save the review</button>
            {changed ? <button type="button" disabled={busy} onClick={() => { reset(); setMessage(null); }}>Discard</button> : null}
          </p>
        </form>
      ) : null}
      {message !== null ? <p role="status">{message}</p> : null}
      <p className="row">
        {ends.map((end) => (end.condition === "not_available" ? null : <button key={end.note_id} type="button" onClick={() => onOpen(end.note_id)}>Open “{end.title.slice(0, 40)}”</button>))}
        <button type="button" disabled={busy} onClick={() => void remove()}>Remove the connection</button>
      </p>
    </div>
  );
}
