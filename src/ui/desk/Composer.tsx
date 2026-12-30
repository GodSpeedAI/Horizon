/** @jsxImportSource react */
/**
 * The composer (design 5.3): one box. Before you send, the mode tag shows how your text will be taken. Tab changes it.
 * Write saves a note on today (and on the open case). Find searches in place. Ask says "Not connected" when there is no
 * reference library. Hand off turns your words into a step in a case: it shows a preview first, and nothing is sent until you confirm. Typing @ offers a link to a case, a day or a recent note. A line starting with / runs a command (find, handoff, note, done, hold).
 * This is the one composer for every view: the conversation (the stored record of moves) is drawn by Conversation.tsx and shares this box.
 */
import { needsShown } from "./organization/needs.ts";
import { goTo, placeNow } from "./organization/place.ts";
import { bringWords } from "./organization/Together.tsx";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { MODES, START, conversationWaiting, type Action, type Mode, type UiState } from "./attention.ts";
import { NOT_CONNECTED, VIEWS, parseFind } from "./model.ts";
import type { NoteIo } from "./NoteEditor.tsx";
import { Words } from "./Words.tsx";
import { CommitSummary, type CommitFacts } from "./Commitment.tsx";
import { COMMAND_HINTS, hintsFor, parseLine, unknownCommandWords, type CommandName } from "./commands.ts";
import type { ConversationRow, RowStatus } from "./conversation-model.ts";
import type { DisclosureAnswerView, DisclosurePreview } from "../../capabilities/disclosure.ts";
import { DisclosurePreviewCard, DisclosureResultCard, type DisclosureIo, type DisclosureRequest } from "./Disclosure.tsx";

const MODE_LABEL: Readonly<Record<Mode, string>> = { write: "Write", find: "Find", ask: "Ask", handoff: "Hand off" };
const PLACEHOLDER: Readonly<Record<Mode, string>> = {
  write: "Write a note. Enter saves it on today. Type / for commands.",
  find: "Find notes, days, tags, cases. Try: invoice #urgent day:2026-11-04",
  ask: "Ask a question (needs a reference library)",
  handoff: "Say what you want done. It becomes a step in a case.",
};

export interface HandoffPreview {
  readonly draft_id: string;
  readonly case_id: string;
  readonly case_title: string;
  readonly step_name: string;
  readonly step_id: string;
  readonly check: string;
  readonly plan_precondition: { readonly ref: string; readonly expected_digest: string };
  readonly agent: { readonly offered: boolean; readonly words: string };
  /** Who would take the step, by name, when Workbench could be asked. */
  readonly agent_choice?: { readonly agent: string; readonly model: string; readonly folder: string; readonly access?: string; readonly task: string; readonly tools?: string; readonly instructions?: string; readonly limits?: string };
  /** Names this preview; confirming an agent hand off sends it back. Absent when the agent could not be read. */
  readonly preview_id?: string;
  readonly agent_unconfirmable?: string;
  /** Other steps already waiting in the case. Sending starts the whole case, so these start too. The send carries their ids back, and a different set is refused. */
  readonly also_starts?: readonly { readonly step_id: string; readonly name: string }[];
  /** Set when the step is a review: the steps with finished work that it can check. */
  readonly review?: { readonly reviewable: readonly { readonly step_id: string; readonly name: string }[] } | null;
  /** The assignment approval an agent hand-off would be admitted under (#226), shown before
   *  anything is sent. Present only when evaluated delegation is configured; the card renders
   *  it for an agent hand-off, never for an exploratory or review step. */
  readonly assignment?: {
    readonly delegate_principal: string;
    readonly domain_meaning: string;
    readonly budget: readonly { readonly currency: string; readonly limit: number | "unknown"; readonly unit: string }[];
    readonly delegate_session_id: string;
  };
}
export interface DraftInfo {
  readonly draftId: string;
  readonly text: string;
  readonly mode: string;
  readonly agent: { readonly offered: boolean; readonly words: string };
}
export interface HandoffIo {
  readonly draft: () => Promise<DraftInfo | null>;
  readonly saveDraft: (input: { draft_id: string; text: string }) => void;
  readonly preview: (input: { draft_id: string; text: string; case_id?: string; review?: { step_id?: string } }) => Promise<{ readonly ok: true; readonly preview: HandoffPreview } | { readonly ok: false; readonly message: string }>;
  readonly send: (input: { draft_id: string; text: string; case_id: string; plan_precondition: HandoffPreview["plan_precondition"]; also_starts?: readonly string[]; assign: boolean; preview_id?: string; review?: { step_id: string } }) => Promise<{ readonly ok: true; readonly message: string; readonly draft_id: string } | { readonly ok: false; readonly outcome: string; readonly message: string }>;
}

export interface Suggestion {
  readonly kind: "case" | "day" | "note";
  readonly ref: string;
  readonly label: string;
}

/** The text after the last @ before the cursor, or null when the cursor is not in a link being typed. */
/** Words are kept only under the desk's own draft id, never under the id a proposal brought along. */
export const keepsDraft = (draftId: string, proposalDraftId: string | null): boolean => draftId !== proposalDraftId;

export function atQuery(text: string, cursor: number): { readonly start: number; readonly query: string } | null {
  const before = text.slice(0, cursor);
  const match = /(?:^|\s)@([^\s@]*)$/.exec(before);
  return match ? { start: before.length - match[1]!.length - 1, query: match[1]!.toLowerCase() } : null;
}

export function suggestionsFor(ui: UiState, query: string): Suggestion[] {
  const data = ui.data;
  if (data === null) return [];
  const all: Suggestion[] = [
    { kind: "day", ref: data.today, label: `Today, ${data.today}` },
    ...data.cases.map((c): Suggestion => ({ kind: "case", ref: c.case_ref, label: c.purpose })),
    ...data.notes.slice(-5).map((n): Suggestion => ({ kind: "note", ref: n.note_id, label: n.body.split("\n")[0]!.slice(0, 50) })),
  ];
  return all.filter((s) => s.label.toLowerCase().includes(query)).slice(0, 6);
}

export function insertLink(text: string, start: number, cursor: number, s: Suggestion): { readonly text: string; readonly cursor: number } {
  const token = `[[${s.kind}:${s.ref}|${s.label.replace(/[\]|]/g, " ")}]] `;
  return { text: text.slice(0, start) + token + text.slice(cursor), cursor: start + token.length };
}

export interface HandoffPreviewCardProps {
  readonly pv: HandoffPreview;
  readonly assign: boolean;
  readonly outOfDate: boolean;
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly onRefresh: () => void;
  /** The finished step chosen to review (review previews only). */
  readonly reviewStep?: string;
  readonly onReviewStep?: (stepId: string) => void;
}

/** What Hand off will add, before anything is sent. A changed case turns Confirm off and says "preview out of date". */
/** The button names what it does. */
export function handoffButtonLabel(pv: HandoffPreview, assign: boolean): string {
  return pv.review ? "Run a review" : assign && pv.agent.offered ? "Send step to agent" : "Add step to the case";
}

/** Exactly what starts. The case keeper starts a whole case, so every step waiting in it starts, not only the new one. */
export function startsWords(pv: HandoffPreview): string {
  const others = pv.also_starts ?? [];
  if (others.length === 0) return `The step "${pv.step_name}" is added to the case and started. Only this step will start.`;
  return `The step "${pv.step_name}" is added to the case. Starting the case starts all of these waiting steps: "${pv.step_name}", ${others.map((o) => `"${o.name}"`).join(", ")}.`;
}

/** The four facts above the hand off button. */
export function handoffFacts(pv: HandoffPreview, assign: boolean): CommitFacts {
  const toAgent = assign && pv.agent.offered;
  return {
    action: pv.review ? `Run a review: ${pv.step_name}` : toAgent ? `Send step to agent: ${pv.step_name}` : `Add step to the case: ${pv.step_name}`,
    destination: pv.case_title,
    next: `${startsWords(pv)} ${toAgent ? "An agent is given the new step. " : ""}You see what came of each stage in the conversation.`,
    undo: { can: false, words: "A step that is added stays on record." },
  };
}

export function HandoffPreviewCard({ pv, assign, outOfDate, busy, onCancel, onConfirm, onRefresh, reviewStep = "", onReviewStep = () => undefined }: HandoffPreviewCardProps): ReactNode {
  // Nothing is handed to an agent on a preview that could not say who, which model and where.
  const unread = assign && pv.agent.offered && pv.preview_id === undefined;
  const confirmOff = busy || outOfDate || unread || (pv.review != null && reviewStep === "");
  return (
    <section className="preview handoff-preview cv-card" aria-label="Hand off preview" data-stale={outOfDate ? "yes" : "no"}>
      <p className="cv-eyebrow">{outOfDate ? "Out of date" : "Needs your OK"}</p>
      <h2>{pv.review ? "Preview: Run a review" : "Preview: Hand off"}</h2>
      <dl className="preview-grid">
        <dt>Step that will be added</dt>
        <dd>{pv.step_name}</dd>
        <dt>To this case</dt>
        <dd>{pv.case_title}</dd>
        <dt>Check</dt>
        <dd>{pv.check}</dd>
        {pv.review ? (
          <>
            <dt>Work to review</dt>
            <dd>
              {pv.review.reviewable.length === 0 ? (
                "No step in this case has finished work yet, so there is nothing to review."
              ) : (
                <select value={reviewStep} onChange={(event) => onReviewStep(event.target.value)} aria-label="Finished work to review">
                  <option value="">Choose finished work</option>
                  {pv.review.reviewable.map((st) => (
                    <option key={st.step_id} value={st.step_id}>
                      {st.name}
                    </option>
                  ))}
                </select>
              )}
            </dd>
          </>
        ) : null}
        <dt>Will start</dt>
        <dd>
          {[pv.step_name, ...(pv.also_starts ?? []).map((o) => o.name)].join(", ")}
          {(pv.also_starts ?? []).length > 0 ? " (starting a case starts every step waiting in it)" : ""}
        </dd>
        <dt>Agent</dt>
        <dd>{pv.agent.offered ? (assign ? "Yes, an agent will also take it" : "No, it stays with you") : pv.agent.words}</dd>
        {assign && pv.agent.offered && pv.agent_choice ? (
          <>
            <dt>Agent</dt>
            <dd>{pv.agent_choice.agent}</dd>
            <dt>Model</dt>
            <dd>{pv.agent_choice.model}</dd>
            <dt>Folder</dt>
            <dd>{pv.agent_choice.folder}</dd>
            {pv.agent_choice.access === undefined ? null : (
              <>
                <dt>May</dt>
                <dd>{pv.agent_choice.access}</dd>
              </>
            )}
            {pv.agent_choice.limits ? (
              <>
                <dt>Limits</dt>
                <dd>{pv.agent_choice.limits}</dd>
              </>
            ) : null}
            {pv.agent_choice.instructions ? (
              <>
                <dt>Tools</dt>
                <dd>{pv.agent_choice.tools}</dd>
                <dt>Told</dt>
                <dd>
                  <details>
                    <summary>Its instructions</summary>
                    <p>{pv.agent_choice.instructions}</p>
                  </details>
                </dd>
              </>
            ) : null}
            <dt>Task</dt>
            <dd>{pv.agent_choice.task}</dd>
          </>
        ) : null}
        {assign && pv.assignment && !pv.review ? (
          <>
            <dt>Agent delegate</dt>
            <dd>{pv.assignment.delegate_principal}</dd>
            <dt>What the assignment means</dt>
            <dd>{pv.assignment.domain_meaning}</dd>
            <dt>Budget ceilings</dt>
            <dd>{pv.assignment.budget.map((entry) => `${entry.currency}: ${entry.limit} ${entry.unit.replace(/_/g, " ")}`).join(", ")}</dd>
          </>
        ) : null}
      </dl>
      {outOfDate ? (
        <p role="alert" className="error" data-out-of-date>
          Preview out of date. This case changed after you looked at it, so nothing was sent.
        </p>
      ) : null}
      {unread ? (
        <p role="alert" className="error">
          {pv.agent_unconfirmable ?? "Workbench could not be read, so this cannot be handed to an agent yet."}
        </p>
      ) : null}
      <CommitSummary facts={handoffFacts(pv, assign)} />
      <div className="row cv-actions">
        <button type="button" className="primary" disabled={confirmOff} aria-disabled={confirmOff} onClick={onConfirm} data-confirm-handoff>
          {outOfDate ? `${handoffButtonLabel(pv, assign)} (preview out of date)` : handoffButtonLabel(pv, assign)}
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        {outOfDate ? (
          <button type="button" onClick={onRefresh}>
            Show the new preview
          </button>
        ) : null}
      </div>
    </section>
  );
}

const TRY: Readonly<Record<Mode, readonly string[]>> = {
  write: ["Call the supplier about the invoice", "Ideas for the Friday meeting", "Remember to renew the licence"],
  find: ["invoice #urgent", "day:2026-11-04", "rollback"],
  ask: [],
  handoff: ["Fix the checkout total", "Write the rollback note", "Check the release notes"],
};

/** A request from the conversation to the composer: show the hand-off preview for these words. `draftId` is set when the move already has a draft. */
export interface ComposerRequest {
  readonly n: number;
  readonly words: string;
  readonly draftId?: string;
}

const STATUS_TONE: Readonly<Record<RowStatus, "ok" | "bad" | "wait" | "quiet">> = { done: "ok", waiting: "wait", refused: "bad", unseen: "quiet", claimed: "quiet", partial: "wait" };

export interface ComposerProps {
  readonly ui: UiState;
  readonly dispatch: (action: Action) => void;
  readonly io: NoteIo & { readonly handoff: HandoffIo; readonly disclosure?: DisclosureIo };
  /** Set by the conversation when you press Confirm on a waiting move. */
  readonly request?: ComposerRequest | null;
  /** Set when checking a connection with a model from Details (#83). */
  readonly disclosureRequest?: DisclosureRequest | null;
  readonly disclosureAvailable?: boolean;
  readonly onClearDisclosureRequest?: () => void;
}

/** The case the words in the box were begun for. It is kept beside the draft, so both come back together after a reload. */
type Begun = { readonly case_ref: string | null };
const BEGUN_KEY = "horizon.draft-case";
function readBegun(): Begun | null {
  try {
    const kept = JSON.parse(window.localStorage.getItem(BEGUN_KEY) ?? "null") as Partial<Begun> | null;
    return kept !== null && (kept.case_ref === null || typeof kept.case_ref === "string") ? { case_ref: kept.case_ref ?? null } : null;
  } catch {
    return null;
  }
}
function keepBegun(begun: Begun | null): void {
  try {
    if (begun === null) window.localStorage.removeItem(BEGUN_KEY);
    else window.localStorage.setItem(BEGUN_KEY, JSON.stringify(begun));
  } catch {
    // Blocked storage keeps no draft either.
  }
}

export function Composer({
  ui,
  dispatch,
  io,
  request = null,
  disclosureRequest = null,
  disclosureAvailable = false,
  onClearDisclosureRequest,
}: ComposerProps): ReactNode {
  const { mode, text, selStart } = ui.composer;
  const data = ui.data;
  // A note goes to the case being worked on; without one, to the case that is open.
  const noteCase = ui.board === null ? (data?.status.openCase ?? null) : (data?.cases.find((c) => c.case_ref === ui.board) ?? { case_ref: ui.board, purpose: "the case you are working on" });
  const latest: ConversationRow | undefined = ui.rows[ui.rows.length - 1];
  const waitingRows = conversationWaiting(ui.rows, data?.panels?.open ?? []);
  const inConversation = ui.view === "conversation";
  const [active, setActive] = useState(0);
  // Rows that came since the conversation was last open: said quietly, and nothing moves.
  const lastSeen = useRef<string | null>(null);
  if ((inConversation || lastSeen.current === null) && latest !== undefined) lastSeen.current = latest.row_id;
  // Read, and empty: the first row that comes is new.
  else if (lastSeen.current === null && ui.rows !== START.rows) lastSeen.current = "";
  const seenAt = ui.rows.findIndex((row) => row.row_id === lastSeen.current);
  const newRows = lastSeen.current === null || inConversation ? 0 : ui.rows.length - 1 - seenAt;
  const [busy, setBusy] = useState(false);
  const [noticeTone, setNoticeTone] = useState<"ok" | "bad">("bad");
  /** Shows words in the status line; a problem unless said otherwise. */
  const notify = (text: string, good = false): void => {
    setNoticeTone(good ? "ok" : "bad");
    dispatch({ type: "notice", text });
  };
  // The "type something first" hint shows only after an empty box was sent, never because the box is empty again after a success.
  const [triedEmpty, setTriedEmpty] = useState(false);
  const [draft, setDraft] = useState<DraftInfo | null>(null);
  const [pv, setPv] = useState<HandoffPreview | null>(null);
  const [pvText, setPvText] = useState("");
  // Active-interaction-only disclosure state (#83): never persisted to localStorage or history.
  const presenting = data?.status.presenting === true;
  const presentingRef = useRef(presenting);
  presentingRef.current = presenting;
  const [discPreview, setDiscPreview] = useState<DisclosurePreview | null>(null);
  const [discResult, setDiscResult] = useState<DisclosureAnswerView | null>(null);
  const [discBusy, setDiscBusy] = useState(false);
  const discSeqRef = useRef(0);
  const lastDiscReqId = useRef<string | null>(null);
  // Clear all protected disclosure state and invalidate in-flight completions whenever Presenting starts.
  useEffect(() => {
    if (!presenting) return;
    discSeqRef.current += 1;
    setDiscPreview(null);
    setDiscResult(null);
    setDiscBusy(false);
    if (mode === "ask") dispatch({ type: "typing", text: "", selStart: 0, selEnd: 0 });
    dispatch({ type: "notice", text: null });
    onClearDisclosureRequest?.();
  }, [presenting]);
  const loadDisclosurePreview = async (
    params: Parameters<DisclosureIo["preview"]>[0],
  ): Promise<void> => {
    if (presentingRef.current) {
      notify("You are presenting, so model disclosure is paused.");
      return;
    }
    if (!io.disclosure) {
      notify("Asking a model is not available: no isolated disclosure path is connected.");
      return;
    }
    const seq = ++discSeqRef.current;
    setDiscBusy(true);
    const answer = await io.disclosure.preview(params);
    if (discSeqRef.current !== seq || presentingRef.current) return;
    setDiscBusy(false);
    if (answer.ok) {
      setDiscPreview(answer.preview);
      notify("");
    } else {
      setDiscPreview(null);
      notify(answer.message);
    }
  };
  useEffect(() => {
    if (!disclosureRequest || disclosureRequest.id === lastDiscReqId.current) return;
    lastDiscReqId.current = disclosureRequest.id;
    if (presentingRef.current) {
      notify("You are presenting, so model disclosure is paused.");
      onClearDisclosureRequest?.();
      return;
    }
    void loadDisclosurePreview({
      mode: disclosureRequest.mode,
      case_ref: disclosureRequest.case_ref,
      question: disclosureRequest.question,
      ...(disclosureRequest.connection_id !== undefined ? { connection_id: disclosureRequest.connection_id } : {}),
      ...(disclosureRequest.expected_rev !== undefined ? { expected_rev: disclosureRequest.expected_rev } : {}),
      ...(disclosureRequest.first_now !== undefined ? { first_now: disclosureRequest.first_now } : {}),
      ...(disclosureRequest.second_now !== undefined ? { second_now: disclosureRequest.second_now } : {}),
      ...(disclosureRequest.note_ids !== undefined ? { note_ids: disclosureRequest.note_ids } : {}),
    });
  }, [disclosureRequest]);
  const confirmDisclosure = async (): Promise<void> => {
    if (!io.disclosure || !discPreview || discBusy || presentingRef.current) return;
    const seq = ++discSeqRef.current;
    setDiscBusy(true);
    const answer = await io.disclosure.send({
      disclosure_id: discPreview.request_id,
      mode: discPreview.mode,
      case_ref: discPreview.case_ref,
      question: discPreview.question,
      ...(discPreview.connection_id !== undefined ? { connection_id: discPreview.connection_id } : {}),
      ...(discPreview.expected_rev !== undefined ? { expected_rev: discPreview.expected_rev } : {}),
      ...(discPreview.first_now !== undefined ? { first_now: discPreview.first_now } : {}),
      ...(discPreview.second_now !== undefined ? { second_now: discPreview.second_now } : {}),
      ...(discPreview.note_ids !== undefined ? { note_ids: discPreview.note_ids } : {}),
      provider_id: discPreview.recipient.provider_id,
      model: discPreview.recipient.model,
      base_url_origin: discPreview.recipient.base_url_origin,
      confirmation_digest: discPreview.confirmation_digest,
      confirmed_at: new Date().toISOString(),
    });
    if (discSeqRef.current !== seq || presentingRef.current) return;
    setDiscBusy(false);
    if (answer.ok) {
      setDiscPreview(null);
      setDiscResult(answer.result);
      if (mode === "ask") dispatch({ type: "typing", text: "", selStart: 0, selEnd: 0 });
      onClearDisclosureRequest?.();
      notify("Answered in this view only.", true);
    } else {
      notify(answer.message);
    }
  };
  const [assign, setAssign] = useState(false);
  const [outOfDate, setOutOfDate] = useState(false);
  const [caseId, setCaseId] = useState("");
  // Run a review: the step added is a review of finished work.
  const [reviewing, setReviewing] = useState(false);
  const [reviewStep, setReviewStep] = useState("");
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The draft id an agent's proposal came with. The desk keeps one draft of its own, so words under another id are not saved (the server refuses them). */
  const proposalDraft = useRef<string | null>(null);
  const handoff = mode === "handoff";
  // Entering Hand off loads the draft: the same draft number comes back after a restart, with the words written so far.
  useEffect(() => {
    if (!handoff || draft !== null) return;
    void io.handoff.draft().then((d) => {
      if (d === null) return;
      setDraft(d);
      if (text.trim() === "" && d.text.trim() !== "" && d.mode === "handoff") dispatch({ type: "typing", text: d.text, selStart: d.text.length, selEnd: d.text.length });
    });
  }, [handoff]);
  // The words are kept as you type, a moment after you stop.
  useEffect(() => {
    if (!handoff || draft === null || !keepsDraft(draft.draftId, proposalDraft.current)) return;
    if (saveTimer.current !== null) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => io.handoff.saveDraft({ draft_id: draft.draftId, text }), 700);
    return () => {
      if (saveTimer.current !== null) clearTimeout(saveTimer.current);
    };
  }, [text, handoff, draft?.draftId]);
  const keeperCases = (data?.cases ?? []).filter((c) => c.source === "case keeper" && (c.state === "Running" || c.state === "Waiting for your approval"));
  const at = atQuery(text, selStart);
  const suggestions = at && mode === "write" ? suggestionsFor(ui, at.query) : [];
  const hints = hintsFor(text);
  const typed = parseLine(text);
  const selectedNoteId = ui.selection?.startsWith("note:") ? ui.selection : undefined;
  const askCaseRef = ui.connection?.case_ref ?? ui.board ?? noteCase?.case_ref ?? undefined;
  const canAskScoped = Boolean(!presenting && io.disclosure && disclosureAvailable && askCaseRef && (ui.connection !== null || selectedNoteId !== undefined));
  const askBlocked = mode === "ask" && typed.kind === "plain" && !canAskScoped;
  const empty = text.trim() === "";
  useEffect(() => {
    if (!empty) setTriedEmpty(false);
  }, [empty]);
  const reasonOff = askBlocked
    ? presenting
      ? "Ask is paused while Presenting is on."
      : io.disclosure && disclosureAvailable
        ? "Select a note or connection on a case first."
        : "Ask is not connected: no reference library is set up."
    : empty
      ? mode === "write"
        ? "Type a note first."
        : handoff
          ? "Type what you want done first."
          : mode === "ask"
            ? "Type your question first."
            : "Type what to look for first."
      : null;

  const hint = empty && !triedEmpty ? null : reasonOff;

  const closePreview = (): void => {
    setPv(null);
    setOutOfDate(false);
  };
  /** The preview for these words. Nothing is sent: the person sees what would happen and presses Confirm. */
  const showPreview = async (words: string = text, using: DraftInfo | null = draft): Promise<void> => {
    let useDraft = using;
    if (useDraft === null) {
      useDraft = await io.handoff.draft();
      if (useDraft !== null) setDraft(useDraft);
    }
    if (useDraft === null) {
      notify("The draft is not ready yet. Try again in a moment.");
      return;
    }
    setBusy(true);
    setOutOfDate(false);
    const result = await io.handoff.preview({ draft_id: useDraft.draftId, text: words, ...(caseId !== "" ? { case_id: caseId } : {}), ...(reviewing ? { review: reviewStep !== "" ? { step_id: reviewStep } : {} } : {}) });
    setBusy(false);
    if (result.ok) {
      setPv(result.preview);
      setPvText(words);
      // New words after a send that landed get a draft of their own.
      if (result.preview.draft_id !== useDraft.draftId) setDraft({ ...useDraft, draftId: result.preview.draft_id });
      setAssign(assign && result.preview.agent.offered);
      if (!result.preview.review) setReviewStep("");
      notify("");
    } else {
      setPv(null);
      notify(result.message);
    }
  };
  // The conversation asked for a preview (Confirm on a waiting move): the words go in the box in Hand off mode, then the preview shows.
  useEffect(() => {
    if (request === null) return;
    dispatch({ type: "mode", mode: "handoff" });
    dispatch({ type: "typing", text: request.words, selStart: request.words.length, selEnd: request.words.length });
    proposalDraft.current = request.draftId ?? null;
    const own: DraftInfo | null = request.draftId === undefined ? null : { draftId: request.draftId, text: request.words, mode: "handoff", agent: draft?.agent ?? { offered: false, words: "" } };
    if (own !== null) setDraft(own);
    void showPreview(request.words, own);
  }, [request?.n]);
  const confirmHandoff = async (): Promise<void> => {
    if (pv === null || draft === null) return;
    const was = text;
    setBusy(true);
    const result = await io.handoff.send({ draft_id: pv.draft_id, text: pvText, case_id: pv.case_id, plan_precondition: pv.plan_precondition, also_starts: (pv.also_starts ?? []).map((o) => o.step_id), assign: assign && pv.agent.offered, ...(pv.preview_id === undefined ? {} : { preview_id: pv.preview_id }), ...(pv.review ? { review: { step_id: reviewStep } } : {}) });
    setBusy(false);
    if (result.ok) {
      setPv(null);
      setOutOfDate(false);
      setAssign(false);
      setDraft({ ...draft, draftId: result.draft_id || draft.draftId, text: "" });
      dispatch({ type: "sent", was });
      notify(result.message, true);
    } else if (result.outcome === "preview_out_of_date") {
      setOutOfDate(true);
      notify(result.message);
    } else {
      notify(result.message);
    }
  };

  // The case these words were begun for. Another one now is said once before anything is saved there.
  const begunFor = useRef(readBegun());
  useEffect(() => {
    const before = begunFor.current;
    if (text.trim() === "") begunFor.current = null;
    else if (begunFor.current === null && data !== null) begunFor.current = { case_ref: noteCase?.case_ref ?? null };
    if (begunFor.current !== before) keepBegun(begunFor.current);
  });
  const saveWords = async (words: string): Promise<void> => {
    const now = { case_ref: noteCase?.case_ref ?? null, purpose: noteCase?.purpose ?? "no case" };
    if (begunFor.current !== null && begunFor.current.case_ref !== now.case_ref) {
      // Its name is read now, never kept: while presenting it is shown another way.
      const then = begunFor.current.case_ref;
      const begunName = then === null ? "no case" : (data?.cases.find((c) => c.case_ref === then)?.purpose ?? "another case");
      notify(`You began this for ${begunName}. Not saved yet: press Enter again to save it for ${now.purpose}.`);
      begunFor.current = { case_ref: now.case_ref };
      keepBegun(begunFor.current);
      return;
    }
    setBusy(true);
    const was = text;
    const result = await io.saveNote({ body: words, case_ref: noteCase?.case_ref ?? null });
    setBusy(false);
    if (result.ok) {
      dispatch({ type: "sent", was });
      notify(result.recorded_words ? `Saved. ${result.recorded_words}` : "Saved.", true);
    } else notify(result.message);
  };
  const findWords = (words: string): void => {
    const parsed = parseFind(words);
    dispatch({ type: "find", q: parsed.q, day: parsed.day, tag: parsed.tag, record: true });
  };
  /** /done and /hold open the same preview as the Decide buttons. Nothing happens until you confirm there. */
  const decideCommand = (name: "done" | "hold", arg: string): void => {
    const cards = (data?.decide.cards ?? []).filter((c) => c.held === null);
    const n = /^\d+$/.test(arg) ? Number(arg) : 0;
    // A number means the card with that number in Needs You, which joins and narrows the list.
    const card = arg === "" ? undefined : n > 0 ? needsShown(cards, placeNow())[n - 1]?.lead : cards.find((c) => c.id === arg || c.title.toLowerCase().includes(arg.toLowerCase()));
    if (card === undefined) {
      notify(arg === "" ? `Say which step, like /${name} 1. Open Needs You to see what is waiting.` : `Nothing waiting matches "${arg}". Open Needs You to see what is waiting.${name === "hold" ? " To pause a responsibility, open it in Organization." : ""}`);
      return;
    }
    dispatch({ type: "view", view: "decide" });
    dispatch({ type: "preview-open", cardId: card.id, choice: name === "done" ? "accept" : "hold" });
    dispatch({ type: "sent" });
    notify("");
  };
  const runCommand = async (name: CommandName, arg: string): Promise<void> => {
    if (name === "done" || name === "hold") return decideCommand(name, arg);
    if (arg === "") {
      notify(name === "find" ? "Say what to look for, like /find invoice." : name === "note" ? "Say what to write, like /note Call the supplier." : "Say what you want done, like /handoff Fix the checkout total.");
      return;
    }
    if (name === "find") {
      findWords(arg);
      dispatch({ type: "sent" });
      notify("");
    } else if (name === "note") await saveWords(arg);
    else {
      if (keeperCases.length === 0) {
        giveToTeam(arg);
        return;
      }
      dispatch({ type: "mode", mode: "handoff" });
      dispatch({ type: "typing", text: arg, selStart: arg.length, selEnd: arg.length });
      await showPreview(arg);
    }
  };

  /** Work for a team is asked for in Organization, where the teams are. The words go along; nothing is given to anybody yet. */
  const giveToTeam = (words: string): void => {
    const trimmed = words.trim();
    if (!trimmed) {
      notify("Type what you want a team to do after /handoff.");
      return;
    }
    // All teams, whatever was looked at last: that is where the words are.
    goTo({ team: null, institution: null, part: null, duty: null, case: null, from: null });
    bringWords(trimmed);
    dispatch({ type: "sent" });
    dispatch({ type: "view", view: "organization" });
    notify(presentingRef.current
      ? "Moved your request to Organization. Press Go or choose a team there — nothing starts until you say so."
      : `Moved "${trimmed.length > 60 ? `${trimmed.slice(0, 60)}…` : trimmed}" to Organization. Press Go or choose a team there — nothing starts until you say so.`);
  };

  const send = async (): Promise<void> => {
    if (typed.kind === "unknown") {
      notify(unknownCommandWords(typed.name));
      return;
    }
    if (typed.kind === "command") {
      await runCommand(typed.name, typed.arg);
      return;
    }
    if (reasonOff !== null) {
      if (empty) setTriedEmpty(true);
      if (!askBlocked) notify(mode === "write" ? "A note needs some words. Type something, then press Enter." : "Type what to look for first.");
      return;
    }
    if (handoff && keeperCases.length === 0) {
      giveToTeam(text.trim());
      return;
    }
    if (handoff) {
      await showPreview();
      return;
    }
    if (mode === "ask" && canAskScoped && askCaseRef) {
      await loadDisclosurePreview(
        ui.connection !== null
          ? {
              mode: "check_connection",
              case_ref: ui.connection.case_ref,
              question: text.trim(),
              connection_id: ui.connection.connection_id,
              expected_rev: ui.connection.rev,
              first_now: ui.connection.first.now?.rev ?? ui.connection.first.rev,
              second_now: ui.connection.second.now?.rev ?? ui.connection.second.rev,
            }
          : {
              mode: "ask",
              case_ref: askCaseRef,
              question: text.trim(),
              note_ids: selectedNoteId ? [selectedNoteId] : [],
            },
      );
      return;
    }
    if (mode === "find") {
      findWords(text);
      return;
    }
    await saveWords(text);
  };

  const agentConnected = data?.status.parts.find((p) => p.name === "Agent work")?.connected === true;
  const openCase = noteCase?.purpose ?? "no case open";
  const sendLabel = mode === "write" ? "Save note" : mode === "find" ? "Find" : mode === "ask" ? "Ask" : "Preview hand off";
  const shownNotice = ui.notice !== null && ui.notice !== "" ? ui.notice : null;
  // The notice carries successes too (Saved, Handed off); only a problem is shown as an alert.
  const noticeIsGood = shownNotice !== null && (ui.noticeGood ?? noticeTone === "ok");
  // Beside a question still being answered, an earlier "Answered" reads as if it were about this one.
  const told = ui.decision !== null ? undefined : latest;
  const statusText = busy ? "Sending…" : askBlocked ? (reasonOff ?? "Ask is unavailable.") : hint ?? (told !== undefined ? told.outcome : "Ready");
  const stateWord = MODE_LABEL[mode];
  const tone = busy ? "wait" : (shownNotice !== null && !noticeIsGood) || (hint !== null && !askBlocked) || askBlocked ? "bad" : hint === null && told !== undefined ? STATUS_TONE[told.status] : "ok";
  const tries = TRY[mode];
  const tryOut = (phrase: string): void => {
    dispatch({ type: "typing", text: phrase, selStart: phrase.length, selEnd: phrase.length });
    dispatch({ type: "focus", target: "composer" });
  };
  const viewLabel = VIEWS.find((v) => v.id === ui.view)?.label ?? "";
  return (
    <div className="convo">
      {!presenting && discResult !== null ? (
        <div className="cv-pending">
          <DisclosureResultCard result={discResult} onClose={() => setDiscResult(null)} />
        </div>
      ) : null}
      {!presenting && discPreview !== null ? (
        <div className="cv-pending">
          <DisclosurePreviewCard
            preview={discPreview}
            busy={discBusy}
            onRecipientChange={(provider_id, model) => {
              void loadDisclosurePreview({
                mode: discPreview.mode,
                case_ref: discPreview.case_ref,
                question: discPreview.question,
                ...(discPreview.connection_id !== undefined ? { connection_id: discPreview.connection_id } : {}),
                ...(discPreview.expected_rev !== undefined ? { expected_rev: discPreview.expected_rev } : {}),
                ...(discPreview.first_now !== undefined ? { first_now: discPreview.first_now } : {}),
                ...(discPreview.second_now !== undefined ? { second_now: discPreview.second_now } : {}),
                ...(discPreview.note_ids !== undefined ? { note_ids: discPreview.note_ids } : {}),
                provider_id,
                model,
              });
            }}
            onConfirm={() => void confirmDisclosure()}
            onCancel={() => {
              discSeqRef.current += 1;
              setDiscBusy(false);
              setDiscPreview(null);
              onClearDisclosureRequest?.();
              notify("");
            }}
          />
        </div>
      ) : null}
      {pv !== null ? (
        <div className="cv-pending">
          <HandoffPreviewCard
            pv={pv}
            assign={assign}
            outOfDate={outOfDate}
            busy={busy}
            reviewStep={reviewStep}
            onReviewStep={setReviewStep}
            onCancel={() => {
              closePreview();
              notify("");
            }}
            onConfirm={() => void confirmHandoff()}
            onRefresh={() => void showPreview(pvText)}
          />
        </div>
      ) : tries.length > 0 && empty ? (
        <p className="cv-try">
          <span className="cv-meta">Try</span>
          {tries.map((phrase) => (
            <button key={phrase} type="button" className="cv-try-btn" onClick={() => tryOut(phrase)}>
              {phrase}
            </button>
          ))}
        </p>
      ) : null}
      <form
        className="composer cv-composer"
        // Away from notes and talk it rests as one line, and opens when it is used.
        data-rest={empty && (ui.composing || !["today", "conversation"].includes(ui.view)) ? "" : undefined}
        data-empty={empty || undefined}
        aria-label="Composer"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        {shownNotice !== null && noticeIsGood ? (
          <p role="status" className="cv-status" data-notice data-tone="ok">
            <span className="cv-dot" aria-hidden="true" />
            <span>
              <Words text={shownNotice} />
            </span>
            <span className="cv-state">{stateWord}</span>
          </p>
        ) : shownNotice !== null ? (
          <p role="alert" className="cv-status notice" data-notice data-tone="bad">
            <span className="cv-dot" aria-hidden="true" />
            <span>
              <Words text={shownNotice} />
            </span>
            <span className="cv-state">{stateWord}</span>
          </p>
        ) : (
          <p role="status" className="cv-status" data-tone={tone} data-latest={hint === null && told !== undefined ? "yes" : undefined}>
            <span className="cv-dot" aria-hidden="true" />
            <span>{statusText}</span>
            <span className="cv-state">{stateWord}</span>
          </p>
        )}
        <div className="cv-box">
          <div className="cv-chips">
            <select className="mode-tag cv-chip" data-mode={mode} aria-label="Composer mode" value={mode}
              onChange={(event) => dispatch({ type: "mode", mode: event.target.value as Mode })}>
              {MODES.map((choice) => <option key={choice} value={choice}>{MODE_LABEL[choice]}</option>)}
            </select>
            {handoff && keeperCases.length > 1 ? (
              <label className="cv-chip">
                <span aria-hidden="true">Case</span>
                <select value={caseId} onChange={(event) => setCaseId(event.target.value)} aria-label="Case for the step">
                  <option value="">The newest running case</option>
                  {keeperCases.map((c) => (
                    <option key={c.case_ref} value={c.case_ref}>
                      {c.purpose}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <span className="cv-chip cv-chip-static">{handoff ? `Case: ${keeperCases[0]?.purpose ?? "none running"}` : mode === "write" ? `Today${noteCase ? ` · ${openCase}` : ""}` : "All notes"}</span>
            )}
            {handoff && agentConnected ? (
              <label className="cv-chip cv-chip-check">
                <input type="checkbox" checked={assign} onChange={(event) => setAssign(event.target.checked)} /> Also give this step to an agent
              </label>
            ) : null}
            {handoff ? (
              <label className="cv-chip cv-chip-check">
                <input type="checkbox" checked={reviewing} onChange={(event) => { setReviewing(event.target.checked); setReviewStep(""); if (pv !== null) closePreview(); }} /> Run a review of finished agent work
              </label>
            ) : null}
          </div>
          <div className="cv-input">
            <label className="sr-only" htmlFor="composer-input">
              {MODE_LABEL[mode]}
            </label>
            <textarea
              id="composer-input"
              data-focus="composer"
              rows={2}
              dir="auto"
              value={text}
              placeholder={PLACEHOLDER[mode]}
              aria-describedby="composer-hint"
              onChange={(event) => {
                dispatch({ type: "typing", text: event.target.value, selStart: event.target.selectionStart, selEnd: event.target.selectionEnd });
                setActive(0);
              }}
              onSelect={(event) => {
                const t = event.currentTarget;
                if (t.selectionStart !== selStart) dispatch({ type: "typing", text: t.value, selStart: t.selectionStart, selEnd: t.selectionEnd });
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  // Esc leaves the box: focus goes back to the list.
                  event.currentTarget.blur();
                  dispatch({ type: "focus", target: "list" });
                  return;
                }
                if (suggestions.length > 0 && at) {
                  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    event.preventDefault();
                    setActive((n) => (n + (event.key === "ArrowDown" ? 1 : suggestions.length - 1)) % suggestions.length);
                    return;
                  }
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    const next = insertLink(text, at.start, selStart, suggestions[active] ?? suggestions[0]!);
                    dispatch({ type: "typing", text: next.text, selStart: next.cursor, selEnd: next.cursor });
                    return;
                  }
                }
                if (event.key === "Tab" && !event.shiftKey) {
                  event.preventDefault();
                  dispatch({ type: "cycle-mode" });
                } else if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  if (!event.repeat) void send(); // a key held down is one answer, not two
                }
              }}
            />
            <button type="submit" className="primary cv-send" disabled={busy || askBlocked} aria-label={sendLabel} aria-describedby="composer-hint">
              <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
                <path d="M3 8h9M8.5 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
        </div>
        {(mode === "write" || mode === "handoff") && typed.kind === "plain" && !empty ? (
          <p className="cv-hints"><button type="button" onClick={() => giveToTeam(text.trim())}>Give this to a team</button></p>
        ) : null}
        {hints.length > 0 ? (
          <ul className="cv-hints" aria-label="Commands you can type">
            {hints.map((h) => (
              <li key={h.name}>
                <button type="button" onClick={() => tryOut(`/${h.name} `)}>
                  <code>{h.usage}</code> <span>{h.does}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {suggestions.length > 0 ? (
          <ul className="suggestions" role="listbox" aria-label="Link to…">
            {suggestions.map((s, index) => (
              <li key={`${s.kind}:${s.ref}`} role="option" aria-selected={index === active}>
                <button
                  type="button"
                  data-active={index === active ? "true" : undefined}
                  onClick={() => {
                    if (!at) return;
                    const next = insertLink(text, at.start, selStart, s);
                    dispatch({ type: "typing", text: next.text, selStart: next.cursor, selEnd: next.cursor });
                  }}
                >
                  {s.kind === "case" ? "Case" : s.kind === "day" ? "Day" : "Note"}: {s.label}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <p id="composer-hint" className="sr-only">
          {mode === "write"
            ? `Saves a note on today (${data?.today ?? "…"})${noteCase ? ` and on the case "${noteCase.purpose}"` : ""}. Enter saves, Shift+Enter adds a line, @ adds a link.`
            : mode === "find"
              ? "Searches notes, days, tags and cases. Enter shows the results in Explore."
              : handoff
                ? `Turns your words into one step in a case. Enter shows a preview; nothing is sent until you confirm. ${agentConnected ? "An agent can take the step." : "Agent work: Not connected, so the step stays with you."}`
                : askBlocked
                  ? !presenting && !(io.disclosure && disclosureAvailable)
                    ? `Ask: ${NOT_CONNECTED}. No reference library is set up, so questions cannot be answered. Use Find to search your own notes.`
                    : (reasonOff ?? `Ask: ${NOT_CONNECTED}.`)
                  : "Enter previews the exact selected material and model recipient before anything is sent."}{" "}
          Start a line with / to run a command: {COMMAND_HINTS.map((h) => h.usage).join(", ")}. Tab changes the mode. Esc leaves the box.
          {hint !== null && !askBlocked ? ` (${hint})` : ""}
        </p>
        <div className="cv-foot">
          <span className="cv-where">
            {[data?.status.setup, openCase, ui.composing ? "Canvas" : viewLabel].filter(Boolean).join(" · ")}
          </span>
          <button type="button" className="cv-open" data-open-conversation aria-expanded={inConversation} aria-controls="conversation-sheet" onClick={() => dispatch(inConversation ? { type: "close-conversation" } : { type: "view", view: "conversation" })}>
            Conversation ({waitingRows}){newRows > 0 ? <span data-new-rows={newRows}> · {newRows} new</span> : null}
            <span className="sr-only"> {waitingRows === 1 ? "1 item is" : `${waitingRows} items are`} waiting for you. {inConversation ? "Closes" : "Opens"} the full conversation.</span>
          </button>
          <span className="cv-keys" aria-hidden="true">
            <kbd>Enter</kbd> send <span>·</span> <kbd>Shift</kbd> <kbd>Enter</kbd> new line <span>·</span> <kbd>Tab</kbd> mode <span>·</span> <kbd>Esc</kbd> leave
          </span>
        </div>
      </form>
    </div>
  );
}
