/**
 * Where finished cases show effort that may not be needed, the smallest change that would save it, and a test of that
 * change on cases it was not drawn from. Nothing here reads a clock, a file or a model, and nothing here changes anything:
 * the same cases give the same findings, the same plan and the same verdict.
 *
 * Another party may propose the change instead; it is then only judged here, by the same criteria.
 *
 * The only change ever proposed is a condition on a person's review or decision, so that it is asked less often. No step
 * is removed, and no step stops needing a person when it happens. A fact a case does not record counts as "still asked".
 */
import type { Edit } from "./branch.ts";
import { sha256 } from "./clauses.ts";
import { holds, oneComparison, type Facts, type Institution, type Interaction } from "./manifest.ts";

/** As much of a finished case as is used here. A `WorkCase` is one. */
export interface CaseRecord {
  readonly caseId: string; readonly status: string; readonly facts: Facts;
  readonly steps: readonly { readonly interaction: string; readonly substrate: string; readonly status: string; readonly verdict: string | null }[];
}
export interface StandingSummary {
  readonly id: string; readonly title: string; readonly owner: string; readonly serves?: { readonly kind: string; readonly name: string } | undefined;
  readonly settled: number; readonly stopped: number; readonly tokens: number; readonly episodes: number;
  /** Cases that ran and found nothing to do, when the caller knows. */
  readonly nothing?: number | undefined;
}
export type FindingKind = "proposed" | "always-given" | "checked-twice" | "same-responsibility" | "nothing-settled" | "always-skipped" | "same-rule";
/** An observation, never a judgement: `count` of `of`, and the cases it rests on. */
export interface Finding { readonly kind: FindingKind; readonly about: string; readonly words: string; readonly cases: readonly string[]; readonly count: number; readonly of: number; readonly enough: boolean; readonly condition: string | null }
export interface Criteria { readonly missed_stops_at_most: number; readonly fewer_person_steps_at_least: number; readonly rules_kept: true; readonly held_out_at_least: number }
export interface TestPlan {
  readonly world_ref: string; readonly finding: Finding; readonly step: string; readonly edits: readonly Edit[]; readonly criteria: Criteria;
  readonly split: { readonly found: readonly string[]; readonly held_out: readonly string[] };
  readonly digest: string;
}
/** A change somebody else drew up: ask the person at `step` only when `when` holds. */
export interface Proposal { readonly step: string; readonly when: string; readonly proposed_by: string }
/** A change as an Expert writes it, on a line of its own: `Proposal: ask <step> only when <condition>`. The last one counts. */
export function proposalIn(output: string): Omit<Proposal, "proposed_by"> | null {
  const last = [...output.matchAll(/^[ \t*-]*proposal:[ \t]*ask[ \t]+([\w-]+)[ \t]+only when[ \t]+(.+?)[ \t*.]*$/gim)].at(-1);
  return last ? { step: last[1]!, when: last[2]! } : null;
}
export interface Tally { readonly cases: number; readonly person_steps: number; readonly still_asked: number; /** Cases the changed step stopped. */ readonly stops: number; readonly missed_stops: number; readonly fewer: number; readonly missed: readonly string[] }
export interface Evaluation { readonly plan_digest: string; readonly found: Tally; readonly held_out: Tally; readonly rules_broken: readonly string[] }
export type Verdict = "better" | "not better" | "cannot tell";
export interface Improvement { readonly findings: readonly Finding[]; readonly plan: TestPlan | null; readonly evaluation: Evaluation | null; readonly verdict: Verdict | null; readonly words: string; readonly limits: readonly string[] }

export class PlanRefused extends Error { override readonly name = "PlanRefused"; }
export const ENOUGH = 10;
export const CRITERIA: Criteria = { missed_stops_at_most: 0, fewer_person_steps_at_least: 0.2, rules_kept: true, held_out_at_least: 5 };

const spaced = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[-_]+/g, " ").trim();
const SAID: Readonly<Record<string, string>> = { "!=": "is not", "<=": "is at most", ">=": "is at least", "=": "is", "<": "is below", ">": "is above" };
const inPlain = (condition: string): string => condition.replace(/'/g, "").replace(/_/g, " ").replace(/[!<>]=|[=<>]/g, (op) => SAID[op]!);
const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const canonical = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => order(a, b))) : v));

/** Finished cases, one for each id, in an order that does not depend on how they arrived. */
const finished = (cases: readonly CaseRecord[]): readonly CaseRecord[] => [...new Map(cases.filter((c) => c.status === "done" || c.status === "stopped").map((c) => [c.caseId, c])).values()].sort((a, b) => order(a.caseId, b.caseId));
/** About three in five cases are used to find a change; the rest are held out to test it. Decided by the case id alone. */
export function splitCases(cases: readonly CaseRecord[]): TestPlan["split"] {
  const found: string[] = [], held_out: string[] = [];
  for (const c of finished(cases)) (Number.parseInt(sha256(c.caseId).replace(/^sha256:/, "").slice(0, 8), 16) / 0x100000000 < 0.6 ? found : held_out).push(c.caseId);
  return { found, held_out };
}

type Answer = "given" | "refused";
/** What a person answered at this step of this case; null when no person answered it. */
function answered(c: CaseRecord, step: string): Answer | null {
  const s = c.steps.find((x) => x.interaction === step);
  if (!s || s.substrate !== "person" || (s.status !== "done" && s.status !== "failed")) return null;
  return s.status === "failed" || s.verdict === "fails" ? "refused" : "given";
}
const judges = (i: Interaction): boolean => i.kind === "review" || i.kind === "decision";
/** A step that may be given a condition. Skipping a step also skips whatever checks it, so a checked step is left alone. */
const mayCondition = (institution: Institution, i: Interaction): boolean => judges(i) && i.when === null && !institution.interactions.some((o) => o.reviews === i.id);

interface Group { readonly group: string; readonly asked: string; readonly cases: readonly string[] }
const written = (value: string): string | null => (/^[^\s"'=<>!\\]+$/.test(value) ? value : /["'=<>!\\\p{Cc}]/u.test(value) || value.trim() !== value || value === "" || value.length > 100 ? null : `'${value}'`);
/** The largest group, named by one comparison on one fact, in which the step was never refused. */
function largestGroup(answers: readonly { readonly c: CaseRecord; readonly answer: Answer }[]): Group | null {
  const refused = answers.filter((a) => a.answer === "refused");
  // A step never refused anywhere gives no way to tell where it matters.
  if (refused.length === 0) return null;
  const facts = [...new Set(answers.flatMap((a) => Object.keys(a.c.facts)))].filter((f) => /^[A-Za-z]\w*$/.test(f)).sort(order);
  let best: Group | null = null;
  const consider = (group: string, asked: string): void => {
    if (!oneComparison(group) || !oneComparison(asked) || refused.some((a) => holds(group, a.c.facts) === true)) return;
    const cases = answers.filter((a) => holds(group, a.c.facts) === true).map((a) => a.c.caseId);
    if (cases.length > (best?.cases.length ?? 0)) best = { group, asked, cases };
  };
  for (const fact of facts) {
    const values = [...new Set(answers.flatMap((a) => (Object.hasOwn(a.c.facts, fact) ? [String(a.c.facts[fact]).trim()] : [])))].sort(order);
    for (const value of values) { const v = written(value); if (v !== null) consider(`${fact} = ${v}`, `${fact} != ${v}`); }
    const caught = refused.map((a) => a.c.facts[fact]).filter((v): v is number => typeof v === "number");
    if (caught.length === 0) continue;
    // The line is drawn at the last value a person let through, not at the first one they refused: what lies between the two
    // was never seen, so it is still asked.
    const given = answers.filter((a) => a.answer === "given").map((a) => a.c.facts[fact]).filter((v): v is number => typeof v === "number");
    const below = given.filter((v) => v < Math.min(...caught)), above = given.filter((v) => v > Math.max(...caught));
    if (below.length) { const last = String(Math.max(...below)); consider(`${fact} <= ${last}`, `${fact} > ${last}`); }
    if (above.length) { const last = String(Math.min(...above)); consider(`${fact} >= ${last}`, `${fact} < ${last}`); }
  }
  return best;
}

const told = (of: number): string => (of < ENOUGH ? " There are too few cases to tell." : "");
function alwaysGiven(institution: Institution, cases: readonly CaseRecord[]): readonly Finding[] {
  return institution.interactions.filter(judges).flatMap((i): Finding[] => {
    const answers = cases.flatMap((c) => { const answer = answered(c, i.id); return answer ? [{ c, answer }] : []; });
    if (answers.length === 0) return [];
    const who = spaced(i.performed_by ?? "a person"), what = spaced(i.id);
    if (answers.every((a) => a.answer === "given"))
      return [{ kind: "always-given", about: i.id, words: `${who} was asked for “${what}” in ${answers.length} cases and never refused.${told(answers.length)}`, cases: answers.map((a) => a.c.caseId), count: answers.length, of: answers.length, enough: answers.length >= ENOUGH, condition: null }];
    const group = largestGroup(answers);
    if (!group) return [];
    const n = group.cases.length;
    return [{ kind: "always-given", about: i.id, words: `Where ${inPlain(group.group)}, ${who} never refused “${what}”: ${n} of ${n} cases. Elsewhere it was sometimes refused.${told(n)}`, cases: group.cases, count: n, of: answers.length, enough: n >= ENOUGH, condition: group.asked }];
  });
}

/** What the finished cases and the standing responsibilities show. Observations only. */
export function findBurden(institution: Institution, cases: readonly CaseRecord[], standing: readonly StandingSummary[] = []): readonly Finding[] {
  const done = finished(cases), out: Finding[] = [...alwaysGiven(institution, done)];
  for (const i of institution.interactions) {
    const checks = institution.interactions.filter((o) => o.reviews === i.id);
    if (checks.length > 1) out.push({ kind: "checked-twice", about: i.id, words: `“${spaced(i.id)}” is checked by ${checks.map((o) => spaced(o.performed_by ?? "nobody")).join(" and ")}.`, cases: [], count: checks.length, of: checks.length, enough: true, condition: null });
    const had = done.filter((c) => c.steps.some((s) => s.interaction === i.id && (s.status === "skipped" || s.status === "done" || s.status === "failed")));
    if (had.length && had.every((c) => c.steps.find((s) => s.interaction === i.id)!.status === "skipped"))
      out.push({ kind: "always-skipped", about: i.id, words: `“${spaced(i.id)}” was skipped in all ${had.length} cases that reached it.${told(had.length)}`, cases: had.map((c) => c.caseId), count: had.length, of: had.length, enough: had.length >= ENOUGH, condition: null });
  }
  const pairs = new Map<string, string[]>();
  for (const p of institution.policies) if (p.separates) { const key = [...p.separates].sort(order).join("\u0001"); pairs.set(key, [...(pairs.get(key) ?? []), p.name]); }
  for (const [key, rules] of pairs) if (rules.length > 1) out.push({ kind: "same-rule", about: rules.join(", "), words: `${rules.length} rules keep ${key.split("\u0001").map(spaced).join(" and ")} apart.`, cases: [], count: rules.length, of: rules.length, enough: true, condition: null });
  const purposes = new Map<string, StandingSummary[]>();
  for (const s of standing) { const key = s.serves ? `${s.serves.kind}\u0001${s.serves.name.toLowerCase()}` : `title\u0001${s.title.trim().toLowerCase()}`; purposes.set(key, [...(purposes.get(key) ?? []), s]); }
  for (const same of purposes.values()) {
    const owners = [...new Set(same.map((s) => s.owner))];
    if (owners.length > 1) out.push({ kind: "same-responsibility", about: same.map((s) => s.id).join(", "), words: `The standing responsibilities ${same.map((s) => `“${s.title}”`).join(" and ")} serve the same purpose and are held by ${owners.join(" and ")}.`, cases: [], count: same.length, of: same.length, enough: true, condition: null });
  }
  for (const s of standing) {
    const ran = s.settled + s.stopped, empty = s.stopped + (s.nothing ?? 0);
    if (ran > 0 && empty >= ran) out.push({ kind: "nothing-settled", about: s.id, words: `All ${ran} cases of the standing responsibility “${s.title}” were stopped or found nothing, after ${s.tokens} tokens.${told(ran)}`, cases: [], count: ran, of: ran, enough: ran >= ENOUGH, condition: null });
  }
  return out;
}

const digestOf = ({ digest: _digest, ...plan }: TestPlan): string => sha256(canonical(plan));
/** The test, fixed before anything is measured. Only the cases in the finding part are looked at. */
export function planTest(institution: Institution, cases: readonly CaseRecord[]): TestPlan | null {
  const split = splitCases(cases), inFound = new Set(split.found);
  const best = alwaysGiven(institution, finished(cases).filter((c) => inFound.has(c.caseId)))
    .filter((f) => f.enough && f.condition !== null && institution.interactions.some((i) => i.id === f.about && mayCondition(institution, i)))
    .sort((a, b) => b.count - a.count || order(a.about, b.about))[0];
  if (!best) return null;
  const plan: TestPlan = { world_ref: institution.world_ref, finding: best, step: best.about, edits: [{ do: "set", step: best.about, field: "when", value: best.condition }], criteria: CRITERIA, split, digest: "" };
  return { ...plan, digest: digestOf(plan) };
}

/** The same test for a change proposed by another party. Nothing about the criteria or the split depends on the proposal. */
export function planProposal(institution: Institution, cases: readonly CaseRecord[], proposal: Proposal): TestPlan {
  const step = institution.interactions.find((i) => i.id === proposal.step);
  if (!step || !mayCondition(institution, step)) throw new PlanRefused("A condition can only be put on a review or decision that has none and that nothing checks.");
  if (!oneComparison(proposal.when)) throw new PlanRefused("The proposed condition must be one comparison on one fact.");
  const answers = finished(cases).flatMap((c) => (answered(c, step.id) ? [c.caseId] : []));
  const finding: Finding = { kind: "proposed", about: step.id, words: `${proposal.proposed_by} proposed it. A person answered this step in ${answers.length} cases.`, cases: [], count: 0, of: answers.length, enough: answers.length >= ENOUGH, condition: proposal.when };
  const plan: TestPlan = { world_ref: institution.world_ref, finding, step: step.id, edits: [{ do: "set", step: step.id, field: "when", value: proposal.when }], criteria: CRITERIA, split: splitCases(cases), digest: "" };
  return { ...plan, digest: digestOf(plan) };
}

/** Every past case again, with the candidate's condition: what would still have been asked, and which refusals missed. */
export function evaluate(plan: TestPlan, institution: Institution, cases: readonly CaseRecord[]): Evaluation {
  if (digestOf(plan) !== plan.digest) throw new PlanRefused("The test plan was changed after it was fixed.");
  if (plan.world_ref !== institution.world_ref) throw new PlanRefused("The test plan was fixed for another version of the organization.");
  const conditions = new Map<string, string>(), rules_broken: string[] = [];
  for (const edit of plan.edits) {
    const step = institution.interactions.find((i) => i.id === edit.step);
    if (edit.do === "set" && edit.field === "when" && edit.value !== null && step && mayCondition(institution, step)) conditions.set(edit.step, edit.value);
    else rules_broken.push(`The change to “${spaced(edit.step)}” is more than a condition on a check.`);
  }
  const byId = new Map(finished(cases).map((c) => [c.caseId, c]));
  const tally = (ids: readonly string[]): Tally => {
    let person_steps = 0, still_asked = 0, stops = 0, present = 0;
    const missed: string[] = [];
    for (const id of ids) {
      const c = byId.get(id);
      if (!c) continue;
      present++;
      for (const i of institution.interactions) {
        const answer = answered(c, i.id);
        if (!answer) continue;
        person_steps++;
        // Only a condition that is plainly false spares the person; a missing fact does not.
        const asked = holds(conditions.get(i.id) ?? null, c.facts) !== false;
        if (asked) still_asked++;
        if (i.id === plan.step && answer === "refused") stops++;
        if (!asked && answer === "refused") missed.push(c.caseId);
      }
    }
    return { cases: present, person_steps, still_asked, stops, missed_stops: missed.length, fewer: person_steps ? (person_steps - still_asked) / person_steps : 0, missed };
  };
  return { plan_digest: plan.digest, found: tally(plan.split.found), held_out: tally(plan.split.held_out), rules_broken };
}

/** Reads the fixed criteria and the held-out figures, never the change itself. */
export function verdictOf(plan: TestPlan, evaluation: Evaluation): Verdict {
  if (digestOf(plan) !== plan.digest || evaluation.plan_digest !== plan.digest) throw new PlanRefused("These results do not belong to the test that was fixed.");
  const { criteria } = plan, held = evaluation.held_out;
  // A change found here misses nothing in the cases it was drawn from; a proposed one has to show that too.
  if (evaluation.rules_broken.length || held.missed_stops + evaluation.found.missed_stops > criteria.missed_stops_at_most) return "not better";
  if (held.cases < criteria.held_out_at_least || held.stops === 0) return "cannot tell";
  return held.fewer >= criteria.fewer_person_steps_at_least ? "better" : "not better";
}

/** Find (or take another party's proposal), fix the test, then measure. */
export function improve(institution: Institution, cases: readonly CaseRecord[], standing: readonly StandingSummary[] = [], proposal?: Proposal): Improvement {
  const findings = findBurden(institution, cases, standing), plan = proposal ? planProposal(institution, cases, proposal) : planTest(institution, cases);
  if (!plan) {
    const n = finished(cases).length;
    return { findings, plan: null, evaluation: null, verdict: null, limits: [], words: n < ENOUGH ? `There are too few cases to tell: ${n} finished.` : "No change can be proposed from these cases." };
  }
  const evaluation = evaluate(plan, institution, cases), step = institution.interactions.find((i) => i.id === plan.step)!;
  const limits = [
    "This replays past answers. It does not show what would happen if nobody were asked.",
    "Only the last answer of each case is on record, so a refusal that was later redone is not seen.",
    "A case that does not record the fact is still asked.",
    ...(proposal ? [`The change was proposed by ${proposal.proposed_by}. The cases kept aside are chosen by case id, so whoever proposed it may have seen them.`] : []),
    ...(step.requires_person ? ["This step is marked as needing a person. That stays so whenever it happens, but it would happen less often."] : []),
  ];
  return { findings, plan, evaluation, verdict: verdictOf(plan, evaluation), limits, words: `${proposal ? `${proposal.proposed_by} proposed: ask` : "Ask"} “${spaced(plan.step)}” only when ${inPlain(plan.finding.condition!)}. ${plan.finding.words}` };
}
