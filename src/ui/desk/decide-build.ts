/**
 * Builds the decision cards (design 5.5) and their previews (5.6) from what the connected parts report.
 * Pure: no store, no socket. The server passes in what it read; the same input always gives the same cards and the same codes.
 *
 * A preview's `code` is a hash of everything the preview shows plus the versions it pins. If any of it changes while the
 * operator is looking, the code changes, the confirm button turns off ("preview out of date"), and the server refuses an old code.
 */
import { createHash } from "node:crypto";
import type { InboxItem, InboxReadout } from "../../domain/approval-inbox.ts";
import type { WorkspaceMove } from "../workspace/model.ts";
import type { AgentRunView } from "./agent-run.ts";
import { decidedLine } from "./decision-words.ts";
import type { AttentionItem } from "../../capabilities/organization-work.ts";
import { inWords, plainAsk } from "./organization/words.ts";
import { joinedBy, needKind } from "./organization/needs.ts";
import { plainWords, type CaseApprovalRow, type ChoicePreview, type DecideState, type DecisionCardData, type DecisionPreview, type RecordPin } from "./model.ts";

export type CaseApprovals = { readonly kind: "none" } | { readonly kind: "listed"; readonly approvals: readonly CaseApprovalRow[]; readonly unreadable: string | null } | { readonly kind: "notice"; readonly words: string };

/** A step that waits for a person: a human task that is running and not yet settled, with the case version it was read at. */
export interface HumanStepInput {
  readonly case_id: string;
  readonly case_title: string;
  readonly plan_item_id: string;
  readonly name: string;
  readonly last_event_at: string | null;
  readonly digest: { readonly ref: string; readonly expected_digest: string } | null;
  /** What the agent given this step is doing, when one was. */
  readonly agent?: AgentRunView;
}
/** A lesson proposed from a review's findings that no person has decided yet. */
export interface LessonInput {
  readonly lesson_id: string;
  readonly text: string;
  readonly source: string | null;
  readonly proposed_by: string;
  readonly proposed_at: string;
}
/** An action a generated app asked for through the sandbox bridge (#146). It only ever appears here, for a person to decide. */
export interface AppProposalInput {
  readonly proposal_id: string;
  readonly app_id: string;
  readonly action: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly rationale: string | null;
  readonly requested_at: string;
}
export interface DecideInput {
  readonly appProposals?: readonly AppProposalInput[];
  readonly lessons?: readonly LessonInput[];
  /** What the person's working organizations wait on them for, and whether they could be asked at all. */
  readonly matters?: readonly AttentionItem[];
  readonly unasked?: boolean;
  readonly humanSteps?: readonly HumanStepInput[];
  /** Notices from reading the steps (the case keeper did not answer). */
  readonly extraNotices?: readonly string[];
  readonly inbox: InboxReadout;
  readonly moves: readonly WorkspaceMove[];
  readonly caseApprovals: CaseApprovals;
  readonly holds: ReadonlyMap<string, { readonly reason: string; readonly at: string }>;
}

type PreviewBody = Omit<DecisionPreview, "code">;

export function codeOf(body: PreviewBody): string {
  return createHash("sha256").update(JSON.stringify(body)).digest("hex").slice(0, 12);
}

const HOLD: ChoicePreview = {
  kind: "can be undone",
  button: "Hold this",
  effects: [{ text: "Nothing changes anywhere. The step keeps waiting and you keep the reason you type.", certainty: "certain" }],
  undo: "Release the hold. The card comes back to Needs you.",
  next: "You can decide later.",
};

function preview(body: Omit<PreviewBody, "hold">): DecisionPreview {
  const full: PreviewBody = { ...body, hold: HOLD };
  return { ...full, code: codeOf(full) };
}

const pins = (records: readonly RecordPin[]): readonly RecordPin[] => records.map((r) => ({ ref: r.ref, expected_digest: r.expected_digest }));

function escalationCard(item: InboxItem, move: WorkspaceMove | undefined): DecisionCardData {
  const decidable = item.decision.kind === "decidable";
  const body: Omit<PreviewBody, "hold"> = {
    touches: [`The move "${item.operation_name}" (${item.operation_kind}) on ${item.resource_id}`, `Asked for by ${item.requester}`, `Answer needed before ${item.expires_at}`],
    who: "Only someone other than the asker may answer. The case keeper refuses an answer from the asker, and checks the move again before it runs.",
    stops_if: item.past_expiry ? "It has already run out of time, so nothing can be done with it." : "The time to answer runs out, or the case keeper's own checks fail when it looks again.",
    limits: `Applies to this one request only. It must be answered before ${item.expires_at}.`,
    accept: decidable
      ? {
          kind: "changes things",
          button: "Accept: allow this move",
          effects: [
            { text: "Your approval is recorded by the case keeper under your name.", certainty: "certain" },
            { text: "The case keeper checks the move again against the rules, then runs it once.", certainty: "follows from the rules" },
            { text: "Whether the move then succeeds is only known afterwards.", certainty: "only known afterwards" },
          ],
          undo: "An approval cannot be taken back, but it is used once. You can reject any later request.",
          next: "The move goes ahead and its result appears under Work.",
        }
      : null,
    reject: decidable
      ? {
          kind: "changes things",
          button: "Reject: stop this move",
          effects: [
            { text: "Your refusal is recorded by the case keeper under your name.", certainty: "certain" },
            { text: "The move fails and the failure is written down, so it can be seen later.", certainty: "follows from the rules" },
          ],
          undo: "Ask for the move again; that makes a new request.",
          next: "The step stays unfinished until someone asks again.",
        }
      : null,
    records: pins([]),
  };
  return {
    id: `approval:${item.approval_id}`,
    kind: "escalation",
    title: item.operation_name === "invoke" && item.resource_id.startsWith("tool.") ? `Let the agent use its "${item.resource_id.slice(5)}" tool?` : `Allow "${item.operation_name}" to go ahead?`,
    facts: [`Asked by ${item.requester}`, `On ${item.resource_id}`, `Answer before ${item.expires_at}${item.past_expiry ? " (already past)" : ""}`],
    requested_at: move?.at ?? null,
    preview: preview(body),
    held: null,
    blocked: decidable ? null : item.decision.kind === "not_decidable_here" ? `This cannot be decided here: ${item.decision.reason}.` : null,
    reason_for_accept: false,
  };
}

function caseTaskCard(row: CaseApprovalRow): DecisionCardData {
  const records: RecordPin[] = row.digest ? [{ ref: row.digest.ref, expected_digest: row.digest.expected_digest }] : [];
  const usable = records.length > 0 && !row.expired;
  const body: Omit<PreviewBody, "hold"> = {
    touches: [`Step ${row.plan_item_id || "(unnamed)"} of case ${row.case_id}`, `Answer needed before ${row.expires_at}`],
    who: "Whoever the case's rules name. The case keeper refuses an answer from anyone else.",
    stops_if: "The approval changes after you looked at it, or runs out of time. Then nothing is done and you are told so.",
    limits: `This one approval only, before ${row.expires_at}.`,
    accept: usable
      ? {
          kind: "changes things",
          button: "Accept: let the step go on",
          effects: [
            { text: "The case keeper records your approval and lets the step run.", certainty: "certain" },
            { text: "The step's result is only known afterwards.", certainty: "only known afterwards" },
          ],
          undo: "An approval cannot be taken back.",
          next: "The step runs and its result appears under Work.",
        }
      : null,
    reject: usable
      ? {
          kind: "changes things",
          button: "Reject: stop the step",
          effects: [{ text: "The case keeper records your refusal. The step does not run.", certainty: "certain" }],
          undo: "Ask for the step again; that makes a new approval request.",
          next: "The step stays unfinished.",
        }
      : null,
    records: pins(records),
  };
  return {
    id: `case-task:${row.approval_id}`,
    kind: "case_task",
    title: "Let this step go ahead?",
    facts: [`Step ${row.plan_item_id || "(unnamed)"}`, `Case ${row.case_id}`, `Answer before ${row.expires_at}${row.expired ? " (already past)" : ""}`],
    requested_at: row.requested_at || null,
    preview: preview(body),
    held: null,
    blocked: row.expired ? "This approval ran out of time, so it cannot be decided." : records.length === 0 ? "The case keeper did not give a version code for this approval, so a decision cannot be tied to what you see. Try again in a moment." : null,
    reason_for_accept: false,
  };
}

/**
 * A human step waiting for a person. "Mark done" needs a typed reason. The case keeper's `human_task_complete` takes no
 * preconditions, so the version the card pins (`case:<id>`) is compared by Horizon itself, just before sending (src/app.ts).
 */
/**
 * A generated app's request. Fail closed: no executor is bound to app proposals, so accepting is off ("blocked") and the card
 * can only be held. The request is shown in full so the person sees exactly what the app asked for.
 */
function appProposalCard(p: AppProposalInput): DecisionCardData {
  const shown = JSON.stringify(p.params);
  const body: Omit<PreviewBody, "hold"> = {
    touches: [`The app "${p.app_id}" asks to run "${p.action}"`, `With: ${shown.length > 300 ? `${shown.slice(0, 300)}…` : shown}`, ...(p.rationale ? [`Its reason: ${p.rationale}`] : [])],
    who: "You. A generated app can only ask. It cannot run anything itself.",
    stops_if: "Nothing is bound to run app requests yet, so this cannot be accepted.",
    limits: "This one request only.",
    records: pins([]),
    accept: {
      kind: "changes things",
      button: "Accept: run this request",
      effects: [{ text: "Nothing runs: no part is connected to run requests from generated apps.", certainty: "certain" }],
      undo: "Nothing to undo.",
      next: "Hold it, or leave it.",
    },
    reject: {
      kind: "can be undone",
      button: "Reject this request",
      effects: [{ text: "The request is dropped. The app is not told why.", certainty: "certain" }],
      undo: "The app may ask again.",
      next: "The card goes away.",
    },
  };
  return { id: `app_proposal:${p.proposal_id}`, kind: "app_proposal", title: `A generated app asks: ${p.action}`, facts: [`App: ${p.app_id}`, `Action: ${p.action}`, "Waiting for you. Nothing has run."], requested_at: p.requested_at, preview: preview(body), held: null, blocked: "No part is connected to run requests from generated apps, so this can only be held.", reason_for_accept: false };
}

function lessonCard(lesson: LessonInput): DecisionCardData {
  const body: Omit<PreviewBody, "hold"> = {
    touches: [`The lesson: "${lesson.text}"`, `Proposed by ${lesson.proposed_by}`, ...(lesson.source ? [`From: ${lesson.source}`] : [])],
    who: "You. A lesson becomes active only when a person accepts it. Notes and agent guesses never become active on their own.",
    stops_if: "Nothing else can make it active. If you do nothing it stays waiting.",
    limits: "This one lesson only.",
    accept: {
      kind: "can be undone",
      button: "Make it active",
      effects: [{ text: "Horizon records the lesson as active, with your name and the time.", certainty: "certain" }],
      undo: "A decided lesson cannot be changed here. Propose it again as a new finding.",
      next: "The lesson is kept as one you accepted.",
    },
    reject: {
      kind: "can be undone",
      button: "Reject it",
      effects: [{ text: "Horizon records the lesson as rejected, with your name and the time. It never becomes active.", certainty: "certain" }],
      undo: "Propose the lesson again as a new finding.",
      next: "The card goes away.",
    },
    records: [],
  };
  return { id: lesson.lesson_id, kind: "lesson", title: `Lesson from a review: ${lesson.text}`, facts: [`Lesson: ${lesson.text}`, `Proposed by ${lesson.proposed_by}`, "Waiting for you to accept or reject it"], requested_at: lesson.proposed_at, preview: preview(body), held: null, blocked: null, reason_for_accept: false };
}

function humanStepCard(step: HumanStepInput): DecisionCardData {
  const records: RecordPin[] = step.digest ? [{ ref: step.digest.ref, expected_digest: step.digest.expected_digest }] : [];
  const body: Omit<PreviewBody, "hold"> = {
    touches: [`The step "${step.name}" in the case "${step.case_title}"`],
    who: "You. This step is waiting for a person, and only a person can mark it done.",
    stops_if: "The case is no longer the one shown here when Horizon checks it, right before sending. Then nothing is sent and you are told so.",
    limits: "This one step only.",
    accept: records.length === 0
      ? null
      : {
          kind: "changes things",
          button: "Mark done",
          effects: [
            { text: "The case keeper records that you finished this step, with the reason you type.", certainty: "certain" },
            { text: "The next steps that were waiting for it can start.", certainty: "follows from the rules" },
          ],
          undo: "A finished step cannot be un-finished here. Add a new step to redo the work.",
          next: "The case moves on to what comes after this step.",
        },
    reject: null,
    records: pins(records),
  };
  return {
    id: `human:${step.case_id}:${step.plan_item_id}`,
    kind: "human_step",
    title: `${step.name}: ${step.case_title}`,
    facts: [`Step: ${step.name}`, `Case: ${step.case_title}`, "Waiting for you to do it and mark it done"],
    requested_at: step.last_event_at,
    preview: preview(body),
    held: null,
    blocked: records.length === 0 ? "The case keeper did not give a version code for this case, so marking it done cannot be tied to what you see. Try again in a moment." : null,
    reason_for_accept: true,
    // Shown beside the preview and left out of its code: an agent's account never changes what is confirmed.
    ...(step.agent === undefined ? {} : { agent: step.agent }),
  };
}

/**
 * A matter from a working organization. The version Workbench showed is pinned as the record, so an answer to anything that
 * has changed is refused, here and again by Workbench.
 */
function organizationCard(item: AttentionItem): DecisionCardData {
  const say = (sentence: string): string => inWords(sentence, [...new Set([...item.evidence.map((e) => e.step), ...(item.step ? [item.step] : [])])], [...new Set([...(item.role ? [item.role] : []), .../^([A-Z][a-z]+(?:[A-Z][a-z]+)+) (?=did not|could not|has not)/.exec(sentence)?.slice(1) ?? []])]);
  const known = Object.entries(item.facts ?? {}).map(([name, value]) => `${name.replace(/_/g, " ")}: ${value === true ? "yes" : value === false ? "no" : value}`);
  // Who did it, for somebody who never saw how Workbench names its fixed checks and its teams.
  const by = (name: string): string => (/^facts\.\w+$/.test(name) ? "a fixed check" : /^inst-/.test(name) ? "another team" : /^cell:/.test(name) ? "a team on another machine" : name);
  const choice = (c: AttentionItem["choices"][number] | undefined): ChoicePreview | null =>
    c === undefined ? null : { kind: "changes things", button: c.label, effects: [{ text: `${say(c.then)}.`, certainty: "follows from the rules" }], undo: "An answer cannot be taken back here.", next: say(c.then) };
  const first = item.choices[0], answerable = first !== undefined;
  const about = item.caseId !== null ? "Case" : item.mandateId !== null || item.kind === "paused" || item.kind === "resource" ? "Standing responsibility" : "Team", need = needKind({ kind: item.kind, choices: item.choices, change: item.proposal?.kind ?? item.proposed?.kind ?? null });
  // A step says what is known and asks for a judgment. Everything else says what happened as its reason.
  const step = item.kind === "step", more = item.choices.slice(2).flatMap((c) => { const p = choice(c); return p ? [{ id: c.id, choice: p }] : []; });
  const body: Omit<PreviewBody, "hold"> = {
    touches: [`The organization "${item.institution}"`, ...(item.alike ? item.alike.map((one, n) => `${n + 1} of ${item.alike!.length}. ${about}: ${one.title}${one.caseId ? ` (${one.caseId})` : ""}`) : [`${about}: ${item.title}`])],
    who: "You. Only a person can answer this.",
    stops_if: "What is shown here changes before your answer arrives. Then nothing is done and you are told so.",
    limits: item.alike ? `These ${item.alike.length} matters, each listed here, and no other.` : "This one matter only.",
    accept: choice(first),
    reject: choice(item.choices[1]),
    ...(more.length ? { more } : {}),
    // The first is what is answered. Its version covers the others, and each of them is pinned too.
    records: [{ ref: item.id, expected_digest: item.digest }, ...(item.alike ?? []).map((one) => ({ ref: one.id, expected_digest: one.digest }))],
  };
  const recommended = item.recommend && item.choices.find((c) => c.id === item.recommend!.choice);
  return {
    id: `organization:${item.id}`,
    kind: "organization",
    title: plainAsk(say(item.asks)),
    facts: [`Organization: ${item.institution}`, `${about}: ${item.title}`, `Why: ${say(item.because)}`, ...(known.length ? [`What is known: ${known.join(", ")}`] : [])],
    requested_at: item.since ?? item.at,
    preview: preview(body),
    held: null,
    blocked: answerable ? null : "Workbench gave no choices for this. Look at it there.",
    reason_for_accept: false,
    organization: {
      need, institution: item.institution, place: { institution: item.institutionId, duty: item.mandateId, case: item.caseId }, joined: joinedBy(item), alike: Math.max(0, (item.count ?? 1) - 1),
      happened: [step ? item.title : say(item.because), ...(known.length ? [`Known so far: ${known.join(", ")}`] : [])].map((w) => w.replace(/\.$/, "")).filter(Boolean).join(". "),
      why: item.who ? `${item.who.holder} answers for ${item.who.institution}` : step ? say(item.because) : null,
      asks: item.proposal ? `${by(item.proposal.by.holder)}, for ${item.institution}` : item.institution, stake: item.stake || null, if_nothing: item.ifNothing || null,
      standing: item.standing && item.standing !== "observed" ? item.standing : null, ...(item.proposal ? { change: item.proposal } : {}), ...(item.between?.length ? { between: item.between } : {}),
      choices: item.choices,
      recommend: recommended ? { label: recommended.label, because: say(item.recommend!.because.replace(/\b(?:facts\.\w+|inst-[\w-]+|cell:\w+)/g, by)) } : null,
      evidence: item.evidence.map((e) => ({ ...e, by: by(e.by) })),
    },
  };
}

function acceptanceCard(move: WorkspaceMove): DecisionCardData | null {
  if (!move.observable && !move.settleable) return null;
  const finalStep = move.settleable;
  const facts = [`Move ${move.operation_ref}`, `Decided: ${plainWords(move.decided.text)}`, `Recorded: ${plainWords(move.recorded.text)}`, `Observed: ${plainWords(move.observed.text)}`];
  const body: Omit<PreviewBody, "hold"> = {
    touches: [`The move "${move.operation_ref}" (${move.intent_id})`, plainWords(move.settlement.text)],
    who: finalStep ? "The case keeper rules on the evidence. You are asking it to rule now." : "The record keeper watches what was done and passes the evidence to the case keeper.",
    stops_if: finalStep ? "The case keeper refuses to rule, for example because evidence is missing." : "The record keeper cannot be reached. Nothing is recorded then.",
    limits: "This one move only.",
    accept: {
      kind: finalStep ? "cannot be undone" : "changes things",
      button: finalStep ? "Accept: final sign-off" : "Accept: check what happened",
      effects: finalStep
        ? [
            { text: "The case keeper rules on the evidence it has been given.", certainty: "certain" },
            { text: "Its answer is recorded and is final once it settles.", certainty: "certain" },
            { text: "Whether it accepts the result is only known afterwards.", certainty: "only known afterwards" },
          ]
        : [
            { text: "The record keeper reads what was done and sends the evidence to the case keeper.", certainty: "certain" },
            { text: "The case keeper has not ruled yet.", certainty: "certain" },
          ],
      undo: finalStep ? "This cannot be undone. A later move can correct it, but the ruling stays in the record." : "The observation stays in the record, but it decides nothing by itself.",
      next: finalStep ? "The result shows as accepted or not accepted." : "You can then ask the case keeper to rule.",
    },
    reject: null,
    records: pins([]),
  };
  return {
    id: `settle:${move.intent_id}:${finalStep ? "rule" : "observe"}`,
    kind: "acceptance",
    title: finalStep ? "Accept this result as final?" : "Check what really happened?",
    facts,
    requested_at: move.at,
    preview: preview(body),
    held: null,
    blocked: null,
    reason_for_accept: true,
  };
}

export function buildDecide(input: DecideInput): DecideState {
  const notices: string[] = [];
  const cards: DecisionCardData[] = [];
  const moveOfApproval = new Map(input.moves.flatMap((m) => (m.approval_id ? [[m.approval_id, m] as const] : [])));
  if (input.inbox.state === "not_configured") {
    notices.push(
      (input.matters?.length ?? 0) > 0
        ? "Case-keeper approvals are not connected here, so case escalations are paused. Organization decisions waiting below can be answered directly."
        : "No approver is set up, so decisions that need an approver cannot be answered here.",
    );
  }
  else if (input.inbox.state === "unreachable") notices.push(plainWords(`The case keeper did not list the decisions waiting for you, so some may be missing. ${input.inbox.message}`));
  else {
    if (input.inbox.inbox.excluded > 0) notices.push(`${input.inbox.inbox.excluded} entries from the case keeper could not be read and are not shown.`);
    for (const item of input.inbox.inbox.waiting) cards.push(escalationCard(item, moveOfApproval.get(item.approval_id)));
  }
  if (input.caseApprovals.kind === "notice") notices.push(plainWords(input.caseApprovals.words));
  else if (input.caseApprovals.kind === "listed") {
    if (input.caseApprovals.unreadable) notices.push(`The case keeper could not read its list of approvals (${plainWords(input.caseApprovals.unreadable)}), so some may be missing.`);
    for (const row of input.caseApprovals.approvals) cards.push(caseTaskCard(row));
  }
  // An older move waits on a decision it cannot name: it is said here and never offered as a card.
  for (const move of input.moves) if (move.approval_identity?.state === "unverified") notices.push(`The move "${move.operation_ref}" waits for a decision, but this older record does not carry a verified request, so it cannot be approved from here.`);
  notices.push(...(input.extraNotices ?? []).map(plainWords));
  for (const step of input.humanSteps ?? []) cards.push(humanStepCard(step));
  for (const lesson of input.lessons ?? []) cards.push(lessonCard(lesson));
  for (const proposal of input.appProposals ?? []) cards.push(appProposalCard(proposal));
  for (const matter of input.matters ?? []) cards.push(organizationCard(matter));
  for (const move of input.moves) {
    const card = acceptanceCard(move);
    if (card) cards.push(card);
  }
  const withHolds = cards.map((card): DecisionCardData => {
    const hold = input.holds.get(card.id);
    return hold ? { ...card, held: { reason: hold.reason, at: hold.at } } : card;
  });
  // Oldest first (a card with no known time goes last of the waiting ones, the soonest to run out first), then the held cards.
  // By the time itself: as text, a time with a fraction of a second sorts before the same second without one.
  const due = (c: DecisionCardData): number => {
    const time = Date.parse(/Answer before (\S+)/.exec(c.facts.join("\n"))?.[1] ?? "");
    return Number.isNaN(time) ? Number.MAX_SAFE_INTEGER : time;
  };
  const age = (c: DecisionCardData): string => c.requested_at ?? "9999";
  const waiting = withHolds.filter((c) => c.held === null).sort((a, b) => (age(a) < age(b) ? -1 : age(a) > age(b) ? 1 : due(a) < due(b) ? -1 : due(a) > due(b) ? 1 : a.id < b.id ? -1 : 1));
  
  const held = withHolds.filter((c) => c.held !== null).sort((a, b) => (a.held!.at < b.held!.at ? -1 : 1));
  const decided = input.inbox.state === "listed" ? input.inbox.inbox.decided.map((item) => decidedLine(item.operation_name, item.requester, item)) : [];
  return { notices, cards: [...waiting, ...held], ...(decided.length > 0 ? { decided } : {}), ...(input.unasked ? { unasked: true } : {}) };
}

export const waitingCount = (decide: DecideState): number => decide.cards.filter((c) => c.held === null).length;
