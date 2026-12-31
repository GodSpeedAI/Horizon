/**
 * The attention rules of design 5.2 as pure functions and one reducer (annex 5.2). Nothing here touches the page.
 * Rule 2: a poll changes `data` and nothing else. Rule 3: Escape closes one layer and returns focus to where it was.
 * Rule 5: a list you scrolled up in is frozen; new items are counted, not shown. Rule 6: states are words.
 * Rule 7: no record means "not recorded", counted as unchecked. Rule 9: a pin keeps its content and says when its source moved.
 */
import type { Because, ConnectionView } from "../../domain/connection.ts";
import { NOT_RECORDED } from "../workspace/compare-model.ts";
import type { ConversationRow } from "./conversation-model.ts";
import { isOpenAsk, type Panel } from "./panels-model.ts";
import type { ChoicePreview, DecisionPreview, DeskState, InspectionAnswer, NextState, RecordPin, SearchResult, ViewId } from "./model.ts";
import type { WorkData } from "./work-build.ts";

// ---- Rule 6: every state in words (design section 2) ----
export const STATES = ["requested", "allowed", "queued", "running", "done", "recorded", "checked", "accepted"] as const;
export type WorkState = (typeof STATES)[number];
export const SHOWN_STATES = ["preview", "changed since you looked", "not recorded"] as const;
export type ShownState = (typeof SHOWN_STATES)[number];
export type AnyState = WorkState | ShownState;

/** The sentence-case word shown for each state. Colour may repeat it; it never replaces it. */
export const STATE_WORDS: Readonly<Record<AnyState, string>> = {
  requested: "Requested",
  allowed: "Allowed",
  queued: "Queued",
  running: "Running",
  done: "Done",
  recorded: "Recorded",
  checked: "Checked",
  accepted: "Accepted",
  preview: "Preview: not real yet",
  "changed since you looked": "Changed since you looked",
  "not recorded": "Not recorded",
};

// ---- Rule 7: missing data is "not recorded", never 0 and never "passed" ----
export interface StepRecord {
  readonly name: string;
  /** What the record keeper holds about this step; null when it holds nothing. */
  readonly record: { readonly passed: boolean } | null;
}
export interface StepCheck {
  readonly name: string;
  readonly words: string;
  readonly counted: "unchecked" | "passed" | "failed";
}

/** Notes are accepted as an argument on purpose and ignored: a note, tag or link cannot make a check pass. */
export function stepCheck(step: StepRecord, _notes: readonly unknown[] = []): StepCheck {
  if (step.record === null) return { name: step.name, words: NOT_RECORDED, counted: "unchecked" };
  return step.record.passed ? { name: step.name, words: "passed", counted: "passed" } : { name: step.name, words: "failed", counted: "failed" };
}

export function checkSummary(steps: readonly StepRecord[], notes: readonly unknown[] = []): { readonly unchecked: number; readonly passed: number; readonly failed: number; readonly words: string } {
  const checks = steps.map((s) => stepCheck(s, notes));
  const count = (kind: StepCheck["counted"]): number => checks.filter((c) => c.counted === kind).length;
  const [unchecked, passed, failed] = [count("unchecked"), count("passed"), count("failed")];
  return { unchecked, passed, failed, words: `${passed} passed, ${failed} failed, ${unchecked} unchecked` };
}

// ---- Rule 5: never scroll away from what you are reading ----
export interface Feed {
  readonly scrolledUp: boolean;
  /** How many items were shown when the reader scrolled up. */
  readonly frozenCount: number;
}
export const FEED_START: Feed = { scrolledUp: false, frozenCount: 0 };

export function onScroll(feed: Feed, position: { readonly atBottom: boolean }, total: number): Feed {
  if (position.atBottom) return FEED_START;
  return feed.scrolledUp ? feed : { scrolledUp: true, frozenCount: total };
}
export function shownCount(feed: Feed, total: number): number {
  return feed.scrolledUp ? Math.min(feed.frozenCount, total) : total;
}
export function newCount(feed: Feed, total: number): number {
  return Math.max(0, total - shownCount(feed, total));
}

// ---- Rule 9: what you pin stays put ----
export interface Pin {
  readonly id: string;
  readonly kind: "note" | "case";
  readonly title: string;
  readonly content: string;
  readonly pinned_at: string;
  /** The source's version when it was pinned (a note's revision, a case's purpose). */
  readonly source_rev: string;
  readonly changed: boolean;
}
export function pinItem(pins: readonly Pin[], item: Omit<Pin, "pinned_at" | "changed">, now: Date): Pin[] {
  return [...pins.filter((p) => p.id !== item.id), { ...item, pinned_at: now.toISOString(), changed: false }];
}
export function unpin(pins: readonly Pin[], id: string): Pin[] {
  return pins.filter((p) => p.id !== id);
}
/** Marks a pin whose source moved on. The pinned content is never rewritten: unpin and pin again to take the new wording. */
export function checkPins(pins: readonly Pin[], currentRev: (id: string) => string | null): Pin[] {
  return pins.map((pin) => {
    const now = currentRev(pin.id);
    return now !== null && now !== pin.source_rev ? { ...pin, changed: true } : pin;
  });
}

// ---- Rules 2, 3: the reducer ----
export type LayerKind = "quick" | "keys" | "history";
export interface Layer {
  readonly kind: LayerKind;
  readonly returnFocus: string;
}
export type Mode = "write" | "find" | "ask" | "handoff";
export const MODES: readonly Mode[] = ["write", "find", "ask", "handoff"];

// ---- Rule 4: three strengths of interruption ----
export interface Interruptions {
  /** A count beside a view name. */
  readonly counts: Readonly<Record<ViewId, number>>;
  /** Notices wait in Decide; they never take the screen. */
  readonly notices: readonly string[];
  /** Decision cards in the order shown: waiting, oldest first, then held. Each shows its age. */
  readonly cardIds: readonly string[];
}
export function interruptionsOf(data: DeskState | null): Interruptions {
  const cards = data?.decide.cards ?? [];
  return {
    counts: { today: 0, conversation: 0, explore: 0, decide: cards.filter((c) => c.held === null).length, work: 0, organization: 0 },
    notices: data?.decide.notices ?? [],
    cardIds: cards.map((c) => c.id),
  };
}

/** What the operator is looking at before confirming a choice on a decision card. */
export interface OpenDecision {
  readonly cardId: string;
  readonly choice: "accept" | "reject" | "hold" | `option:${string}`;
  /** The preview code that was on screen when the preview opened. The confirm button works only while the card still has this code. */
  readonly code: string;
  readonly records: readonly RecordPin[];
  readonly reason: string;
  readonly busy: boolean;
  /** A refusal or an error from the last attempt, in plain words. */
  readonly problem: string | null;
  /** The condition a proposal rests on, with the words that say so. */
  readonly because?: { readonly on: Because; readonly words: string };
  /** Monotonic preview generation used to correlate delayed decision responses (VER-1-11). */
  readonly generation?: number;
}
/** What one choice of a card would do, or null when the card does not offer it. */
export const choiceOf = (preview: DecisionPreview, choice: OpenDecision["choice"]): ChoicePreview | null =>
  choice === "accept" || choice === "reject" || choice === "hold" ? preview[choice] : (preview.more?.find((m) => `option:${m.id}` === choice)?.choice ?? null);
export interface DecideNote {
  readonly ok: boolean;
  readonly message: string;
  readonly choice?: OpenDecision["choice"] | "release";
  readonly eventId?: number;
}
/** The one move the first-run path offers, as the fields a plain form posts. `null`: nothing can be submitted from here. */
export interface FirstMove {
  readonly action_id: string;
  readonly operation: string;
  readonly frame_id: string;
  readonly frame_revision: string;
  readonly focus: string;
  readonly label: string;
}
export interface WorkQuery {
  readonly source: string | null;
  readonly repo: string | null;
  readonly day: string | null;
  readonly session: string | null;
  readonly only: "contradicted" | null;
}

export interface UiState {
  readonly view: ViewId;
  /** The day the Today view shows; null means today. */
  readonly day: string | null;
  readonly cursor: number;
  readonly selection: string | null;
  /** Counts selections, so choosing the same thing again still opens the inspector. */
  readonly selections: number;
  /** The case being worked on in the centre, or none. What Details shows is `selection`: neither follows the other. */
  readonly board: string | null;
  /** The connection in Details, as the board last read it. A chosen item takes its place. */
  readonly connection: ConnectionView | null;
  /** The work under the open conversation: closing it returns exactly here. Null while it is closed. */
  readonly beneath: Beneath | null;
  /** Whether the Canvas canvas stands in place of the view. Going to any view leaves it. */
  readonly composing: boolean;
  readonly layers: readonly Layer[];
  /** A logical focus target: "list", "composer", "nav", "layer:<kind>" or "item:<id>". The page applies it. */
  readonly focus: string;
  readonly composer: { readonly mode: Mode; readonly text: string; readonly selStart: number; readonly selEnd: number };
  readonly feed: Feed;
  /** `record` is set when the person submitted the find, so the conversation keeps it. Find-as-you-type never sets it. */
  readonly find: { readonly q: string; readonly day: string | null; readonly tag: string | null; readonly record?: true };
  /** The conversation: the newest stored moves, oldest first. One record for every view and the composer. */
  readonly rows: readonly ConversationRow[];
  readonly results: SearchResult | null;
  readonly pins: readonly Pin[];
  readonly notice: string | null;
  readonly noticeGood?: boolean | undefined;
  readonly editing: string | null;
  readonly data: DeskState | null;
  readonly decision: OpenDecision | null;
  readonly decideNote: DecideNote | null;
  readonly work: WorkData | null;
  readonly workQuery: WorkQuery;
  /** `undefined` until asked for. */
  readonly firstMove?: FirstMove | null;
  /** The next decision from the shared frame; null until read. */
  readonly next: NextState | null;
  /** The last debugger answer asked for in the inspector. */
  readonly inspection: { readonly operation: string; readonly query: string; readonly busy: boolean; readonly answer: InspectionAnswer | null; readonly problem: string | null } | null;
  /** Visited desk views for Back / Forward navigation. */
  readonly viewHistory?: readonly NavEntry[];
  readonly viewIndex?: number;
  /** Monotonic counter incremented each time a decision preview opens (VER-1-11). */
  readonly decisionGeneration?: number;
}

export interface NavEntry {
  readonly view: ViewId;
  readonly day: string | null;
  readonly board: string | null;
  readonly beneath?: Beneath | null;
}
const MAX_NAV_HISTORY = 50;
function pushNav(ui: UiState, entry: NavEntry): Pick<UiState, "viewHistory" | "viewIndex"> {
  const hist = ui.viewHistory ?? [{ view: ui.view, day: ui.day, board: ui.board }];
  const idx = ui.viewIndex ?? hist.length - 1;
  const cur = hist[idx];
  if (cur && cur.view === entry.view && cur.day === entry.day && cur.board === entry.board) {
    return { viewHistory: hist, viewIndex: idx };
  }
  const next = [...hist.slice(0, idx + 1), entry].slice(-MAX_NAV_HISTORY);
  return { viewHistory: next, viewIndex: next.length - 1 };
}

interface Beneath {
  readonly view: ViewId;
  readonly day: string | null;
  readonly cursor: number;
  readonly selection: string | null;
}
const BENEATH_NOTHING: Beneath = { view: "today", day: null, cursor: 0, selection: null };
/** The view that holds the work: the conversation is never one. */
export const workView = (ui: Pick<UiState, "view" | "beneath">): ViewId => (ui.view === "conversation" ? (ui.beneath ?? BENEATH_NOTHING).view : ui.view);

export const START: UiState = {
  view: "today",
  day: null,
  cursor: 0,
  selection: null,
  selections: 0,
  board: null,
  connection: null,
  beneath: null,
  composing: false,
  layers: [],
  focus: "list",
  composer: { mode: "write", text: "", selStart: 0, selEnd: 0 },
  feed: FEED_START,
  find: { q: "", day: null, tag: null },
  rows: [],
  results: null,
  pins: [],
  notice: null,
  editing: null,
  data: null,
  decision: null,
  decideNote: null,
  work: null,
  workQuery: { source: null, repo: null, day: null, session: null, only: null },
  next: null,
  inspection: null,
  viewHistory: [{ view: "today", day: null, board: null }],
  viewIndex: 0,
  decisionGeneration: 0,
};

export type Action =
  | { readonly type: "poll"; readonly state: DeskState; readonly now?: Date }
  | { readonly type: "view"; readonly view: ViewId }
  | { readonly type: "close-conversation" }
  | { readonly type: "nav-back" }
  | { readonly type: "nav-forward" }
  | { readonly type: "connection"; readonly view: ConnectionView | null; /** The connection it answers for. */ readonly of?: string }
  | { readonly type: "board"; readonly case_ref: string | null }
  | { readonly type: "day"; readonly day: string | null }
  | { readonly type: "cursor"; readonly delta: number; readonly length: number }
  | { readonly type: "select"; readonly id: string | null }
  | { readonly type: "compose"; readonly on: boolean }
  | { readonly type: "open-layer"; readonly kind: LayerKind }
  /** `writing`: the key was pressed in the writing box. Without it, the last focus asked for is taken. */
  | { readonly type: "escape"; readonly writing?: boolean }
  | { readonly type: "focus"; readonly target: string }
  | { readonly type: "mode"; readonly mode: Mode }
  | { readonly type: "cycle-mode" }
  | { readonly type: "typing"; readonly text: string; readonly selStart: number; readonly selEnd: number }
  /** `was` is what stood in the box when it was sent: words typed since stay. */
  | { readonly type: "sent"; readonly was?: string }
  | { readonly type: "scrolled"; readonly atBottom: boolean; readonly total: number }
  | { readonly type: "jump-to-new" }
  | { readonly type: "find"; readonly q: string; readonly day?: string | null; readonly tag?: string | null; readonly record?: boolean }
  | { readonly type: "rows"; readonly rows: readonly ConversationRow[] }
  | { readonly type: "results"; readonly results: SearchResult }
  | { readonly type: "pin"; readonly pin: Omit<Pin, "pinned_at" | "changed">; readonly now: Date }
  | { readonly type: "unpin"; readonly id: string }
  | { readonly type: "pins"; readonly pins: readonly Pin[] }
  /** `good` says whether it is news of something done; without it the place that raised it decides. */
  | { readonly type: "notice"; readonly text: string | null; readonly good?: boolean }
  | { readonly type: "edit"; readonly id: string | null }
  | { readonly type: "draft"; readonly text: string }
  | { readonly type: "preview-open"; readonly cardId: string; readonly choice: OpenDecision["choice"] }
  | { readonly type: "preview-close" }
  | { readonly type: "propose"; readonly cardId: string; readonly on: Because; readonly words: string }
  | { readonly type: "reason"; readonly text: string }
  | { readonly type: "decision-busy" }
  | { readonly type: "decision-result"; readonly ok: boolean; readonly message: string; readonly choice?: OpenDecision["choice"] | "release"; readonly eventId?: number; readonly cardId?: string; readonly code?: string; readonly generation?: number }
  | { readonly type: "first-move"; readonly move: FirstMove | null }
  | { readonly type: "next"; readonly next: NextState }
  | { readonly type: "inspect-start"; readonly operation: string; readonly query: string }
  | { readonly type: "inspect-result"; readonly answer: InspectionAnswer | null; readonly problem: string | null }
  | { readonly type: "work"; readonly work: WorkData }
  | { readonly type: "work-query"; readonly patch: Partial<WorkQuery> };

export function currentRevOf(state: DeskState | null): (id: string) => string | null {
  return (id) => {
    if (state === null) return null;
    if (id.startsWith("case:")) return state.cases.find((c) => c.case_ref === id)?.purpose ?? null;
    const note = [...state.notes, ...state.caseNotes, ...(state.selected ? [state.selected.note] : [])].find((n) => n.note_id === id);
    return note ? String(note.rev) : null;
  };
}

/**
 * Whether the preview a confirm was pressed on is still the one open, unedited. Every opening has its own list of records,
 * so one that was cancelled and opened again is another, and waits for its own confirm.
 */
export const stillThePreview = (asked: NonNullable<UiState["decision"]>, now: UiState["decision"]): boolean =>
  now !== null
  && now.cardId === asked.cardId
  && now.choice === asked.choice
  && now.code === asked.code
  && now.generation === asked.generation
  && now.records === asked.records
  && now.reason === asked.reason;

export function deskReducer(ui: UiState, action: Action): UiState {
  const next = step(ui, action);
  // Only an open board keeps a connection up to date. Without one it would be shown as it once was.
  return next.board === null && next.connection !== null ? { ...next, connection: null } : next;
}

function step(ui: UiState, action: Action): UiState {
  switch (action.type) {
    case "poll":
      // Rule 2: an update from outside changes the numbers, list ends and inspector (all derived from `data`) and nothing else.
      // Presenting was turned on or off: what still holds the words from before goes. It can be opened again, as it is shown now.
      return {
        ...ui,
        data: action.state,
        pins: checkPins(ui.pins, currentRevOf(action.state)),
        ...(ui.data !== null && ui.data.status.presenting !== action.state.status.presenting ? { connection: null, decision: ui.decision?.because === undefined ? ui.decision : null } : {}),
      };
    case "close-conversation": {
      if (ui.view !== "conversation") return ui;
      const { view, day, cursor, selection } = ui.beneath ?? BENEATH_NOTHING;
      const hist = ui.viewHistory ?? [];
      const idx = ui.viewIndex ?? 0;
      const prev = idx > 0 ? hist[idx - 1] : undefined;
      const nav = prev && prev.view === view && prev.day === day && prev.board === ui.board
        ? { viewHistory: hist, viewIndex: idx - 1 }
        : pushNav(ui, { view, day, board: ui.board });
      return { ...ui, view, day, cursor, selection, beneath: null, focus: "kept", ...nav };
    }
    case "nav-back": {
      const hist = ui.viewHistory ?? [];
      const idx = ui.viewIndex ?? 0;
      if (idx <= 0 || !hist[idx - 1]) return ui;
      const target = hist[idx - 1]!;
      return { ...ui, composing: false, connection: null, beneath: target.view === "conversation" ? (target.beneath ?? null) : null, decision: null, view: target.view, day: target.day, board: target.board, cursor: 0, feed: FEED_START, focus: "heading", viewIndex: idx - 1 };
    }
    case "nav-forward": {
      const hist = ui.viewHistory ?? [];
      const idx = ui.viewIndex ?? 0;
      if (idx >= hist.length - 1 || !hist[idx + 1]) return ui;
      const target = hist[idx + 1]!;
      return { ...ui, composing: false, connection: null, beneath: target.view === "conversation" ? (target.beneath ?? null) : null, decision: null, view: target.view, day: target.day, board: target.board, cursor: 0, feed: FEED_START, focus: "heading", viewIndex: idx + 1 };
    }
    case "view":
      if (action.view === "conversation") {
        // Opened over the work, which stays as it is.
        if (ui.view === "conversation") return ui;
        const beneath: Beneath = { view: ui.view, day: ui.day, cursor: ui.cursor, selection: ui.selection };
        return { ...ui, view: "conversation", beneath, cursor: 0, focus: "heading", ...pushNav(ui, { view: "conversation", day: ui.day, board: ui.board, beneath }) };
      }
      // Focus lands on the view's heading, so the reader sees where they are and J/K starts from the top.
      return { ...ui, composing: false, board: null, connection: null, beneath: null, view: action.view, cursor: 0, feed: FEED_START, focus: "heading", decision: null, ...pushNav(ui, { view: action.view, day: ui.day, board: null }) };
    case "day":
      return { ...ui, composing: false, board: null, connection: null, beneath: null, view: "today", day: action.day, cursor: 0, feed: FEED_START, focus: "list", ...pushNav(ui, { view: "today", day: action.day, board: null }) };
    case "cursor": {
      if (action.length === 0) return ui;
      const next = Math.min(action.length - 1, Math.max(0, ui.cursor + action.delta));
      return { ...ui, cursor: next, focus: "list" };
    }
    case "select":
      return { ...ui, selection: action.id, connection: null, selections: ui.selections + 1 };
    case "connection":
      // The answer for one that is no longer open changes nothing on the screen.
      if (action.of !== undefined && ui.connection?.connection_id !== action.of) return ui;
      return { ...ui, connection: action.view, ...(action.view !== null && action.view.connection_id !== ui.connection?.connection_id ? { selection: null, selections: ui.selections + 1 } : {}) };
    case "board": {
      const nextView = workView(ui);
      return { ...ui, composing: false, view: nextView, beneath: null, connection: null, board: action.case_ref, focus: "heading", ...pushNav(ui, { view: nextView, day: ui.day, board: action.case_ref }) };
    }
    case "compose":
      return { ...ui, composing: action.on };
    case "open-layer":
      return { ...ui, layers: [...ui.layers, { kind: action.kind, returnFocus: ui.focus }], focus: `layer:${action.kind}` };
    case "escape": {
      // Rule 3: one layer per press, and focus goes back to where it was before that layer opened.
      if (ui.layers.length > 0) {
        const top = ui.layers[ui.layers.length - 1]!;
        return { ...ui, layers: ui.layers.slice(0, -1), focus: top.returnFocus };
      }
      // Leaving the writing box closes nothing else.
      if (action.writing ?? ui.focus === "composer") return { ...ui, focus: "list" };
      // The conversation lies over the work: what is under it, a decision being read or an open edit, is not closed first.
      if (ui.view === "conversation") return deskReducer(ui, { type: "close-conversation" });
      if (ui.decision !== null) return { ...ui, decision: null, focus: "list" };
      if (ui.editing !== null) return { ...ui, editing: null, focus: "list" };
      return ui;
    }
    case "focus":
      return { ...ui, focus: action.target };
    case "mode":
      return { ...ui, composer: { ...ui.composer, mode: action.mode } };
    case "cycle-mode":
      return { ...ui, composer: { ...ui.composer, mode: MODES[(MODES.indexOf(ui.composer.mode) + 1) % MODES.length]! } };
    case "typing":
      return { ...ui, composer: { ...ui.composer, text: action.text, selStart: action.selStart, selEnd: action.selEnd } };
    case "draft":
      return { ...ui, composer: { ...ui.composer, text: action.text, selStart: action.text.length, selEnd: action.text.length } };
    case "sent":
      if (action.was !== undefined && action.was !== ui.composer.text) return { ...ui, notice: null };
      return { ...ui, composer: { ...ui.composer, text: "", selStart: 0, selEnd: 0 }, notice: null };
    case "scrolled":
      return { ...ui, feed: onScroll(ui.feed, { atBottom: action.atBottom }, action.total) };
    case "jump-to-new":
      return { ...ui, feed: FEED_START };
    case "find":
      return { ...ui, composing: false, beneath: null, board: null, view: "explore", cursor: 0, feed: FEED_START, find: { q: action.q, day: action.day ?? null, tag: action.tag ?? null, ...(action.record === true ? { record: true as const } : {}) }, ...pushNav(ui, { view: "explore", day: ui.day, board: null }) };
    case "rows":
      return { ...ui, rows: action.rows };
    case "results":
      return { ...ui, results: action.results };
    case "pin":
      return { ...ui, pins: pinItem(ui.pins, action.pin, action.now) };
    case "unpin":
      return { ...ui, pins: unpin(ui.pins, action.id) };
    case "pins":
      return { ...ui, pins: action.pins };
    case "notice":
      return { ...ui, notice: action.text, noticeGood: action.good };
    case "edit":
      return { ...ui, editing: action.id };
    case "preview-open": {
      // Opens a preview of what a choice will do. Nothing is decided here. Only the operator can open one (A, R, H or a click).
      const card = ui.data?.decide.cards.find((c) => c.id === action.cardId);
      if (!card) return ui;
      // A choice the card does not offer cannot be opened (a key press must not get past a button that is not drawn).
      if (action.choice !== "hold" && (choiceOf(card.preview, action.choice) === null || card.blocked !== null)) return { ...ui, decideNote: { ok: false, message: card.blocked ?? (action.choice === "accept" ? "Accepting is not available here." : "Rejecting is not available here.") } };
      const generation = (ui.decisionGeneration ?? 0) + 1;
      return { ...ui, decisionGeneration: generation, decision: { cardId: card.id, choice: action.choice, code: card.preview.code, records: [...card.preview.records], reason: "", busy: false, problem: null, generation }, decideNote: null, focus: "decision" };
    }
    case "propose": {
      // The same preview as pressing the button on that card, with the condition named and a reason to start from. While
      // presenting names are replaced on the screen, and a replaced name must not become the recorded reason.
      const nav = pushNav(ui, { view: "decide", day: ui.day, board: null });
      const there = deskReducer({ ...ui, composing: false, view: "decide", board: null, beneath: null, ...nav }, { type: "preview-open", cardId: action.cardId, choice: "accept" });
      return there.decision === null ? { ...there, ...nav } : { ...there, ...nav, decision: { ...there.decision, reason: ui.data?.status.presenting === true ? "" : action.words.slice(0, 400), because: { on: action.on, words: action.words } } };
    }
    case "preview-close":
      return { ...ui, decision: null, focus: "list" };
    case "reason":
      return ui.decision === null ? ui : { ...ui, decision: { ...ui.decision, reason: action.text } };
    case "decision-busy":
      return ui.decision === null ? ui : { ...ui, decision: { ...ui.decision, busy: true, problem: null } };
    case "decision-result": {
      const note: DecideNote = {
        ok: action.ok,
        message: action.message,
        ...(action.choice !== undefined ? { choice: action.choice } : {}),
        ...(action.eventId !== undefined ? { eventId: action.eventId } : {}),
      };
      const matchesCurrent =
        ui.decision !== null
        && (action.cardId === undefined || ui.decision.cardId === action.cardId)
        && (action.code === undefined || ui.decision.code === action.code)
        && (action.generation === undefined || ui.decision.generation === action.generation);
      if (action.ok) {
        return matchesCurrent
          ? { ...ui, decision: null, decideNote: note, focus: "list" }
          : { ...ui, decideNote: note };
      }
      return matchesCurrent
        ? { ...ui, decision: { ...ui.decision!, busy: false, problem: action.message } }
        : { ...ui, decideNote: note };
    }
    case "next":
      return { ...ui, next: action.next };
    case "inspect-start":
      return { ...ui, inspection: { operation: action.operation, query: action.query, busy: true, answer: null, problem: null } };
    case "inspect-result":
      return ui.inspection === null ? ui : { ...ui, inspection: { ...ui.inspection, busy: false, answer: action.answer, problem: action.problem } };
    case "first-move":
      return { ...ui, firstMove: action.move };
    case "work":
      return { ...ui, work: action.work };
    case "work-query":
      return { ...ui, workQuery: { ...ui.workQuery, ...action.patch } };
  }
}

/**
 * How many things wait for the person in the Conversation: open questions, agent proposals waiting for Confirm, and their own
 * unsent previews. An answer waiting for the agent and a panel's own entry are not counted (the panel's questions are).
 * The nav, the composer's Conversation button and the Conversation header all use this one number.
 */
export function conversationWaiting(rows: readonly ConversationRow[], panels: readonly Panel[]): number {
  const open = panels.reduce((n, p) => n + p.blocks.filter(isOpenAsk).length, 0);
  return open + rows.filter((r) => r.status === "waiting" && r.kind !== "answer" && r.kind !== "panel").length;
}
