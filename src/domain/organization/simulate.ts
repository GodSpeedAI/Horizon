/**
 * A discrete-event simulation of an organization's own steps: cases arrive, wait for whoever holds the role, are worked
 * on, checked, sent back and closed. It says what follows from the numbers it is given and nothing more: every number
 * that was not measured is an assumption and stays in the result under that name.
 *
 * Draws are keyed by run, case, step and try, not taken from one stream. Two arrangements therefore meet the same cases
 * with the same luck, and the difference between them comes from the arrangement.
 */
import { holds, type Facts, type Institution, type Interaction } from "./manifest.ts";

export interface Assumption { readonly what: string; readonly value: string; readonly basis: "assumed" | "measured"; readonly source: string }
export interface StepNumbers {
  /** Working minutes: least, usual, most. */
  readonly minutes: readonly [number, number, number];
  /** How often the work comes out wrong, 0 to 1. */
  readonly wrong?: number;
  /** For a check: how often it notices wrong work, 0 to 1. */
  readonly notices?: number;
}
export interface Scenario {
  readonly id: string;
  readonly title: string;
  readonly seed: number;
  readonly runs: number;
  /** Working minutes simulated; cases still open at the end are counted as open. */
  readonly minutes: number;
  readonly arrivals: { readonly kind: "random"; readonly every_minutes: number } | { readonly kind: "history"; readonly cases: readonly { readonly at: number; readonly facts: Facts }[] };
  /** How likely each value of a fact is. */
  readonly facts: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly steps: Readonly<Record<string, StepNumbers>>;
  readonly people: Readonly<Record<string, number>>;
  readonly surge?: { readonly from: number; readonly to: number; readonly times: number };
  readonly away?: readonly { readonly role: string; readonly from: number; readonly to: number }[];
  readonly assumptions: readonly Assumption[];
}
export interface RunOutcome {
  readonly arrived: number; readonly finished: number; readonly open: number;
  readonly resolution_minutes: number; readonly resolution_p90: number; readonly waiting_minutes: number;
  readonly handoffs: number; readonly rework: number; readonly work_minutes: number;
  /** Finished cases whose result was still wrong, as a share of finished cases. */
  readonly wrong_released: number;
  readonly late_steps: number; readonly escalated: number;
  readonly busy: Readonly<Record<string, number>>;
}
export interface Spread { readonly mean: number; readonly low: number; readonly high: number }
export type Measure = Exclude<keyof RunOutcome, "busy">;
export const MEASURES: Readonly<Record<Measure, { readonly label: string; readonly better: "lower" | "higher" | "neither"; readonly unit: "minutes" | "count" | "share" }>> = {
  resolution_minutes: { label: "Time to resolve", better: "lower", unit: "minutes" }, resolution_p90: { label: "Slowest tenth takes at least", better: "lower", unit: "minutes" },
  waiting_minutes: { label: "Time spent waiting", better: "lower", unit: "minutes" }, wrong_released: { label: "Closed with a wrong decision", better: "lower", unit: "share" },
  handoffs: { label: "Hand-offs for each case", better: "lower", unit: "count" }, escalated: { label: "Cases that needed an extra step", better: "neither", unit: "share" },
  rework: { label: "Times work was sent back", better: "neither", unit: "count" }, work_minutes: { label: "Working time for each case", better: "lower", unit: "minutes" },
  late_steps: { label: "Steps over their time limit", better: "lower", unit: "count" }, finished: { label: "Cases finished", better: "higher", unit: "count" },
  open: { label: "Cases still open", better: "lower", unit: "count" }, arrived: { label: "Cases that arrived", better: "neither", unit: "count" },
};
export interface SimulationResult {
  readonly evidence_class: "simulated";
  readonly scenario_id: string; readonly world_ref: string;
  readonly measures: Readonly<Record<Measure, Spread>>;
  readonly busy: Readonly<Record<string, number>>;
  readonly runs: readonly RunOutcome[];
  readonly assumptions: readonly Assumption[];
}
export class ScenarioRefused extends Error { override readonly name = "ScenarioRefused"; }

/** A number in [0, 1) that depends only on its key (FNV-1a, then a finishing mix). */
export function draw(...key: readonly (string | number)[]): number {
  let h = 0x811c9dc5;
  for (const c of key.join("\u0001")) h = Math.imul(h ^ c.codePointAt(0)!, 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 0x100000000;
}
const triangular = ([a, b, c]: readonly [number, number, number], u: number): number => (c <= a ? a : u < (b - a) / (c - a) ? a + Math.sqrt(u * (c - a) * (b - a)) : c - Math.sqrt((1 - u) * (c - a) * (c - b)));
const MAX_RETURNS = 5, MAX_EVENTS = 400_000, MAX_CASES = 100_000, TOO_LARGE = "This scenario is too large. Use fewer cases or a shorter time.";
/** When the next case comes: `quiet` minutes of ordinary traffic after `at`, used up faster for as long as a surge lasts. */
function arrivalAfter(surge: Scenario["surge"], at: number, quiet: number): number {
  if (!surge || at >= surge.to) return at + quiet;
  if (at < surge.from) {
    if (at + quiet <= surge.from) return at + quiet;
    quiet -= surge.from - at;
    at = surge.from;
  }
  const inside = (surge.to - at) * surge.times;
  return quiet <= inside ? at + quiet / surge.times : surge.to + quiet - inside;
}

interface Case { readonly n: number; readonly at: number; readonly facts: Facts; readonly done: Set<string>; readonly tries: Map<string, number>; readonly ready: Map<string, number>; wrong: Set<string>; lastRole: string | null; handoffs: number; rework: number; work: number; waited: number; late: number; closed: number | null }
interface Job { readonly case: Case; readonly step: Interaction; readonly since: number }

export function check(institution: Institution, s: Scenario): void {
  const need = (ok: boolean, words: string): void => { if (!ok) throw new ScenarioRefused(words); };
  const blocked = institution.gaps.filter((g) => g.blocks);
  need(blocked.length === 0, `This organization cannot be simulated yet: ${blocked.map((g) => g.meaning).join(" ")}`);
  need(s.runs >= 1 && s.runs <= 200 && s.minutes > 0 && s.minutes <= 5_256_000, "Choose 1 to 200 runs and at most ten years.");
  need(s.arrivals.kind === "history" || s.arrivals.every_minutes > 0, "Cases need a time between them.");
  for (const [fact, values] of Object.entries(s.facts)) need(Math.abs(Object.values(values).reduce((a, b) => a + b, 0) - 1) < 1e-6, `The chances for ${fact} do not add up to 1.`);
  for (const i of institution.interactions) {
    const n = s.steps[i.id];
    need(n !== undefined, `Nobody said how long ${i.id} takes.`);
    need(n!.minutes[0] >= 0 && n!.minutes[0] <= n!.minutes[1] && n!.minutes[1] <= n!.minutes[2], `The minutes for ${i.id} are not in order.`);
    need([n!.wrong ?? 0, n!.notices ?? 0].every((p) => p >= 0 && p <= 1), `The chances for ${i.id} must lie between 0 and 1.`);
    need((s.people[i.performed_by!] ?? 0) >= 1, `Nobody holds the role ${i.performed_by}, so ${i.id} would never be done.`);
    if (i.when && s.arrivals.kind === "random") need(Object.keys(s.facts).some((f) => new RegExp(`^\\s*${f}\\b`).test(i.when!)), `${i.id} applies when ${i.when}, but no chance is given for that.`);
  }
}

function once(institution: Institution, s: Scenario, run: number): RunOutcome {
  const steps = institution.interactions, seed = `${s.seed}/${run}`, queue: { at: number; order: number; go: () => void }[] = [];
  let order = 0, now = 0, events = 0;
  // A binary heap: time first, then the order things were planned in, so equal times never depend on the engine.
  const less = (a: number, b: number): boolean => queue[a]!.at - queue[b]!.at < 0 || (queue[a]!.at === queue[b]!.at && queue[a]!.order < queue[b]!.order);
  const swap = (a: number, b: number): void => { [queue[a], queue[b]] = [queue[b]!, queue[a]!]; };
  const plan = (at: number, go: () => void): void => { queue.push({ at, order: order++, go }); for (let i = queue.length - 1; i > 0 && less(i, (i - 1) >> 1); i = (i - 1) >> 1) swap(i, (i - 1) >> 1); };
  const next = () => { const top = queue[0]!, end = queue.pop()!; if (queue.length) { queue[0] = end; for (let i = 0; ; ) { let m = i; for (const c of [2 * i + 1, 2 * i + 2]) if (c < queue.length && less(c, m)) m = c; if (m === i) break; swap(i, m); i = m; } } return top; };

  // How often a step of a case was taken back, so work begun before that cannot finish it.
  const taken = new Map<Case, Map<string, number>>(), round = (c: Case, id: string): number => taken.get(c)?.get(id) ?? 0;
  const waiting = new Map<string, Job[]>(), free = new Map(Object.entries(s.people)), busy = new Map<string, number>(), cases: Case[] = [];
  const away = (role: string): number | null => s.away?.find((a) => a.role === role && a.from <= now && now < a.to)?.to ?? null;
  const applies = (c: Case, i: Interaction): boolean => holds(i.when, c.facts) !== false; // unknown is not a reason to skip
  const serve = (role: string): void => {
    if (away(role) !== null) return;
    while (waiting.get(role)?.length && free.get(role)! > 0) {
      const job = waiting.get(role)!.shift()!, c = job.case, i = job.step, n = s.steps[i.id]!, attempt = (c.tries.get(i.id) ?? 0) + 1;
      c.tries.set(i.id, attempt);
      free.set(role, free.get(role)! - 1);
      const takes = triangular(n.minutes, draw(seed, c.n, i.id, attempt, "minutes"));
      c.waited += now - job.since; c.work += takes;
      if (c.lastRole !== null && c.lastRole !== role) c.handoffs++;
      c.lastRole = role;
      busy.set(role, (busy.get(role) ?? 0) + Math.min(takes, Math.max(0, s.minutes - now)));
      const begun = round(c, i.id);
      plan(now + takes, () => { free.set(role, free.get(role)! + 1); if (round(c, i.id) === begun) finish(c, i, attempt, job.since); serve(role); });
    }
  };
  const start = (c: Case): void => {
    for (let moved = true; moved; ) {
      moved = false;
      for (const i of steps) {
        if (c.done.has(i.id) || c.ready.has(i.id) || !i.after.every((a) => c.done.has(a))) continue;
        if (!applies(c, i)) { c.done.add(i.id); moved = true; continue; }
        c.ready.set(i.id, now);
        const line = waiting.get(i.performed_by!) ?? [];
        line.push({ case: c, step: i, since: now });
        waiting.set(i.performed_by!, line);
        serve(i.performed_by!);
      }
    }
    if (c.closed === null && steps.every((i) => c.done.has(i.id))) c.closed = now;
  };
  const finish = (c: Case, i: Interaction, attempt: number, since: number): void => {
    const n = s.steps[i.id]!;
    if (i.within_minutes !== null && now - since > i.within_minutes) c.late++;
    c.ready.delete(i.id);
    if (i.reviews !== null) {
      if (c.wrong.has(i.reviews) && attempt <= MAX_RETURNS && draw(seed, c.n, i.id, attempt, "notices") < (n.notices ?? 0)) {
        // Sent back: the reviewed step and everything that built on it is done again.
        c.rework++;
        const again = new Set([i.reviews, i.id]);
        for (let grew = true; grew; ) { grew = false; for (const o of steps) if (!again.has(o.id) && o.after.some((a) => again.has(a))) { again.add(o.id); grew = true; } }
        const marks = taken.get(c) ?? new Map<string, number>();
        taken.set(c, marks);
        for (const id of again) { c.done.delete(id); c.ready.delete(id); marks.set(id, round(c, id) + 1); }
        for (const [role, line] of waiting) waiting.set(role, line.filter((job) => job.case !== c || !again.has(job.step.id)));
        return start(c);
      }
    } else if (draw(seed, c.n, i.id, attempt, "wrong") < (n.wrong ?? 0)) c.wrong.add(i.id);
    else c.wrong.delete(i.id);
    c.done.add(i.id);
    start(c);
  };
  const arrive = (n: number, facts: Facts): void => { const c: Case = { n, at: now, facts, done: new Set(), tries: new Map(), ready: new Map(), wrong: new Set(), lastRole: null, handoffs: 0, rework: 0, work: 0, waited: 0, late: 0, closed: null }; cases.push(c); start(c); };
  const factsOf = (n: number): Facts => Object.fromEntries(Object.entries(s.facts).map(([fact, values]) => { let u = draw(seed, n, "fact", fact); const all = Object.entries(values); return [fact, (all.find(([, p]) => (u -= p) < 0) ?? all.at(-1)!)[0]]; }));
  if (s.arrivals.kind === "history") s.arrivals.cases.forEach((c, n) => c.at < s.minutes && plan(c.at, () => arrive(n, c.facts)));
  else {
    const every = s.arrivals.every_minutes;
    for (let n = 0, at = 0; ; n++) {
      at = arrivalAfter(s.surge, at, -Math.log(1 - draw(seed, n, "arrival")) * every);
      if (at >= s.minutes) break;
      if (n >= MAX_CASES) throw new ScenarioRefused(TOO_LARGE);
      plan(at, () => arrive(n, factsOf(n)));
    }
  }
  for (const a of s.away ?? []) plan(a.to, () => serve(a.role));
  while (queue.length && queue[0]!.at <= s.minutes) { if (++events > MAX_EVENTS) throw new ScenarioRefused(TOO_LARGE); const e = next(); now = e.at; e.go(); }

  const closed = cases.filter((c) => c.closed !== null), mean = (f: (c: Case) => number): number => (closed.length ? closed.reduce((a, c) => a + f(c), 0) / closed.length : Number.NaN);
  const times = closed.map((c) => c.closed! - c.at).sort((a, b) => a - b), conditional = steps.filter((i) => i.when !== null);
  return {
    arrived: cases.length, finished: closed.length, open: cases.length - closed.length,
    resolution_minutes: mean((c) => c.closed! - c.at), resolution_p90: times[Math.floor(times.length * 0.9)] ?? Number.NaN, waiting_minutes: mean((c) => c.waited),
    handoffs: mean((c) => c.handoffs), rework: mean((c) => c.rework), work_minutes: mean((c) => c.work), wrong_released: mean((c) => (c.wrong.size > 0 ? 1 : 0)), late_steps: mean((c) => c.late),
    escalated: mean((c) => (conditional.some((i) => (c.tries.get(i.id) ?? 0) > 0) ? 1 : 0)),
    busy: Object.fromEntries(Object.entries(s.people).map(([role, count]) => [role, (busy.get(role) ?? 0) / (count * s.minutes)])),
  };
}

// Two-sided 90% limits of Student's t for 1 to 30 degrees of freedom.
const T90 = [6.314, 2.92, 2.353, 2.132, 2.015, 1.943, 1.895, 1.86, 1.833, 1.812, 1.796, 1.782, 1.771, 1.761, 1.753, 1.746, 1.74, 1.734, 1.729, 1.725, 1.721, 1.717, 1.714, 1.711, 1.708, 1.706, 1.703, 1.701, 1.699, 1.697];
export function spread(values: readonly number[]): Spread {
  const xs = values.filter(Number.isFinite), n = xs.length, mean = xs.reduce((a, b) => a + b, 0) / n;
  if (n < 2) return { mean, low: Number.NEGATIVE_INFINITY, high: Number.POSITIVE_INFINITY };
  const half = (T90[n - 2] ?? 1.645) * Math.sqrt(xs.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1) / n);
  return { mean, low: mean - half, high: mean + half };
}
export function simulate(institution: Institution, scenario: Scenario): SimulationResult {
  check(institution, scenario);
  const runs = Array.from({ length: scenario.runs }, (_, r) => once(institution, scenario, r));
  const roles = Object.keys(scenario.people);
  return {
    evidence_class: "simulated", scenario_id: scenario.id, world_ref: institution.world_ref, runs, assumptions: scenario.assumptions,
    measures: Object.fromEntries((Object.keys(MEASURES) as Measure[]).map((m) => [m, spread(runs.map((r) => r[m]))])) as Record<Measure, Spread>,
    busy: Object.fromEntries(roles.map((role) => [role, runs.reduce((a, r) => a + r.busy[role]!, 0) / runs.length])),
  };
}
export interface Compared { readonly measure: Measure; readonly before: Spread; readonly after: Spread; readonly change: Spread; readonly verdict: "better" | "worse" | "no clear difference" | "different" }
/** Run by run, because both arrangements met the same cases. No difference is claimed when the range includes zero. */
export function compare(before: SimulationResult, after: SimulationResult): readonly Compared[] {
  if (before.scenario_id !== after.scenario_id || before.runs.length !== after.runs.length) throw new ScenarioRefused("Two arrangements can only be compared under the same scenario.");
  return (Object.keys(MEASURES) as Measure[]).map((measure) => {
    const change = spread(before.runs.map((r, n) => after.runs[n]![measure] - r[measure])), better = MEASURES[measure].better;
    // A difference of less than one part in a hundred is nothing anybody would act on, however sure the runs are of it.
    const clear = (change.low > 0 || change.high < 0) && Math.abs(change.mean) >= 0.01 * Math.abs(before.measures[measure].mean);
    return { measure, before: before.measures[measure], after: after.measures[measure], change, verdict: !clear ? "no clear difference" : better === "neither" ? "different" : change.mean < 0 === (better === "lower") ? "better" : "worse" };
  });
}
