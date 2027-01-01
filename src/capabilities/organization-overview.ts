/**
 * Every team of a person at once: what each looks after, how it is and what it waits for, and how they hang together. Read
 * only. With thousands of teams it stays one question to Workbench for each kind of thing, never one for each team.
 */
import { z } from "zod";
import type { Access } from "../adapters/workshop.ts";
import { whatIf, type IfAnswer } from "./organization-what-if.ts";
import { NoteRefused } from "./notes.ts";
import { summaries, type OrganizationPorts, type OrganizationSummary } from "./organization.ts";
import { call, readAttention, served, type AttentionItem, type Change, type Duty, type Resource, type Standing, type WorkingInstitution } from "./organization-work.ts";

/** TWIN-3: Simulated or inferred organizational facts may never be promoted to observed or settled. */
export function assertNotPromotedToObserved(standing: Standing, target: "observed" | "settled"): void {
  if (standing === "hypothetical" || standing === "inferred" || standing === "unknown") {
    throw new Error(`Cannot promote ${standing} organizational fact to ${target}.`);
  }
}

const VALID_STANDINGS: ReadonlySet<Standing> = new Set(["declared", "observed", "inferred", "hypothetical"]);
/** A change as served, each of its facts with how it is known. */
const told = (c: Change): Change => ({ ...c, standing: served(c.standing), burdenStanding: served(c.burdenStanding) });
export function sourceStanding(raw: unknown, fallback: "declared" | "observed"): Standing {
  return typeof raw === "string" && VALID_STANDINGS.has(raw as Standing) ? (raw as Standing) : fallback;
}

export type TeamState = "waiting" | "working" | "held" | "paused" | "asleep" | "idle" | "ready" | "draft" | "unknown";
export interface DutyGlance {
  readonly id: string; readonly title: string; readonly standing: Standing; readonly status: Duty["status"]; readonly state: Duty["state"]; readonly paused: string | null; readonly pausedWhy: string | null; readonly wait: Duty["wait"]; readonly next: string | null;
  readonly settled: number; readonly stopped: number; readonly needs: number; readonly ends: string; readonly last: { readonly case: string; readonly at: string; readonly status: "open" | "settled" | "stopped"; readonly standing: Standing } | null;
}
export interface TeamGlance {
  /** The organization on this desk, and its running working copy in Workbench. */ readonly id: string; readonly institution: string | null; /** Every working copy that runs, the one that stands for it among them. */ readonly institutions: readonly string[]; readonly title: string; readonly about: string; readonly synthetic: boolean;
  readonly standing: Standing; readonly state: TeamState; /** Matters of it that wait for this person. */ readonly needs: number; readonly duties: readonly DutyGlance[]; /** Cases ever opened. */ readonly cases: number;
}
/** One team depends on another, or both need the same thing. */
export interface Tie { readonly kind: "waits-for" | "shares" | "counts-on"; readonly standing: Standing; readonly from: string; readonly duty: string; readonly dutyTitle: string; readonly to: string; readonly toDuty: string | null; readonly what: string; readonly tight: boolean }
export interface OverviewView {
  readonly connected: boolean; readonly words: string; readonly teams: readonly TeamGlance[]; readonly ties: readonly Tie[]; readonly tiesInAll: number;
  readonly clashes: readonly { readonly item: string; readonly title: string; readonly because: string; readonly standing: Standing; readonly institution: string }[];
  /** Changes teams asked for, newest first. Null when this Workbench does not list them. */ readonly changes: readonly Change[] | null;
}

const TIES = 200, LOOK_INTO = 20;
const glance = (d: Duty, needs: number, synthetic = false): DutyGlance => {
  const last = d.episodes.toSorted((a, b) => b.at.localeCompare(a.at))[0];
  const lastStanding: Standing | null = last ? (synthetic ? "hypothetical" : sourceStanding(last.standing ?? d.standing, "observed")) : null;
  const dutyStanding: Standing = synthetic || d.standing === "hypothetical"
    ? "hypothetical"
    : d.standing === "inferred"
      ? "inferred"
      : last && lastStanding
        ? lastStanding
        : sourceStanding(d.standing, "declared");
  return { id: d.mandateId, title: d.terms.title, standing: dutyStanding, status: d.status, state: d.state, paused: d.paused?.words ?? null, pausedWhy: d.paused?.why ?? null, wait: d.wait, next: d.next, settled: d.settled, stopped: d.stopped, needs, ends: d.expiresAt, last: last && lastStanding ? { case: last.caseId, at: last.at, status: last.status, standing: lastStanding } : null };
};
type Row = { readonly institutionId: string; readonly title: string; readonly worldRef: string; readonly status?: string; readonly cases?: number; readonly standing?: Standing };

export function tiesOf(duties: readonly Duty[], resources: readonly Resource[]): readonly Tie[] {
  const live = duties.filter((d) => d.status === "active" || d.status === "paused"), out: Tie[] = [];
  const known = new Set(live.map((d) => d.institutionId)), users = new Map<string, Duty[]>(), makers = new Map<string, Duty[]>();
  const put = (into: Map<string, Duty[]>, key: string, d: Duty): void => { const had = into.get(key); if (had) had.push(d); else into.set(key, [d]); };
  for (const d of live) { for (const c of d.terms.claims) put(users, c.resource, d); for (const e of d.terms.effects ?? []) put(makers, e.subject, d); }
  const tie = (kind: Tie["kind"], d: Duty, to: string, toDuty: string | null, what: string, tight: boolean): void => void out.push({ kind, standing: "declared", from: d.institutionId, duty: d.mandateId, dutyTitle: d.terms.title, to, toDuty, what, tight });
  for (const d of live) {
    for (const w of d.terms.watches) if (w.kind === "event" && w.source.startsWith("institution:")) { const to = w.source.slice("institution:".length); if (to !== d.institutionId) tie("waits-for", d, to, null, w.type, false); }
    for (const r of d.terms.relies ?? []) for (const m of makers.get(r.subject) ?? []) if (m.mandateId !== d.mandateId) tie("counts-on", d, m.institutionId, m.mandateId, `${r.subject} ${r.expects}`, false);
  }
  // A resource many use makes one line for each of its users, not one for each pair.
  for (const [resource, by] of users) {
    if (by.length < 2) continue;
    const there = resources.find((r) => r.resource === resource)?.amount ?? 0, asked = by.reduce((n, d) => n + d.terms.claims.find((c) => c.resource === resource)!.amount, 0);
    for (const [n, d] of by.entries()) if (n > 0) tie("shares", d, by[0]!.institutionId, by[0]!.mandateId, resource, asked > there);
  }
  return out.filter((t) => known.has(t.to) || t.kind === "waits-for").sort((a, b) => Number(b.tight) - Number(a.tight));
}

const RANK: readonly TeamState[] = ["waiting", "held", "paused", "working", "asleep", "idle", "ready", "draft", "unknown"];
export async function readOverview(ports: OrganizationPorts, access: Access): Promise<OverviewView> {
  const mine = await summaries(ports), empty = { ties: [], tiesInAll: 0, clashes: [], changes: null };
  const bare = (o: OrganizationSummary, state: TeamState): TeamGlance => ({ id: o.id, institution: null, institutions: [], title: o.title, about: o.about, synthetic: o.synthetic, standing: "declared", state, needs: 0, duties: [], cases: 0 });
  const lost = (words: string): OverviewView => ({ connected: false, words, teams: mine.map((o) => bare(o, o.approved ? "unknown" : "draft")), ...empty });
  if (!mine.some((o) => o.approved)) return { connected: access.kind === "ready", words: access.kind === "ready" ? "" : access.words, teams: mine.map((o) => bare(o, "draft")), ...empty };
  if (access.kind !== "ready") return lost(access.words);
  let rows: readonly Row[], duties: readonly Duty[], resources: readonly Resource[], items: readonly AttentionItem[], changes: readonly Change[] | null;
  try {
    const [listed, standing, attention, asked] = await Promise.all([
      call<{ institutions: readonly Row[] }>(access, "institution.list", {}, false), call<{ mandates: readonly Duty[]; resources: readonly Resource[] }>(access, "mandate.list", {}, false),
      readAttention(ports, () => access), call<{ changes: readonly Change[] }>(access, "change.list", {}, false),
    ]);
    if (attention.unasked) return lost(attention.unasked);
    if (![listed?.institutions, standing?.mandates, standing?.resources, asked?.changes].every(Array.isArray)) return lost("Workbench did not answer in a form this desk can read.");
    [rows, duties, resources, items, changes] = [listed.institutions, standing.mandates, standing.resources, attention.items, asked.changes.map(told)];
  } catch (error) { return lost(error instanceof NoteRefused ? error.message : "Workbench did not answer."); }
  const owner = new Map(mine.flatMap((o) => o.worlds.map((w) => [w, o.id] as const))), active = new Map<string, Row[]>();
  // One organization can have an older working copy still running beside the newer one. The newest that runs stands for it.
  for (const r of rows) { const id = owner.get(r.worldRef); if (id && r.status === "active") active.set(id, [...(active.get(id) ?? []), r]); }
  const by = <T extends { institutionId: string }>(all: readonly T[]): Map<string, T[]> => { const m = new Map<string, T[]>(); for (const x of all) { const had = m.get(x.institutionId); if (had) had.push(x); else m.set(x.institutionId, [x]); } return m; };
  const dutiesOf = by(duties), needsOf = by(items), quiet: { at: number; institution: string }[] = [];
  const teams = mine.map((o, at): TeamGlance => {
    const copies = active.get(o.id), row = copies?.at(-1);
    if (!copies || !row) return bare(o, o.approved ? "ready" : "draft");
    const own = copies.flatMap((c) => dutiesOf.get(c.institutionId) ?? []), needs = copies.flatMap((c) => needsOf.get(c.institutionId) ?? []), cases = copies.reduce((n, c) => n + (c.cases ?? 0), 0), live = own.filter((d) => d.status === "active" || d.status === "paused");
    const has = (s: Duty["state"]): boolean => live.some((d) => d.state === s);
    const state: TeamState = needs.length ? "waiting" : has("working") ? "working" : has("held") ? "held" : has("paused") ? "paused" : live.length ? "asleep" : "idle";
    if (state === "idle") for (const c of copies) if ((c.cases ?? 0) > 0) quiet.push({ at, institution: c.institutionId });
    const teamStanding: Standing = o.synthetic || copies.some((c) => c.standing === "hypothetical")
      ? "hypothetical"
      : copies.some((c) => c.standing === "inferred")
        ? "inferred"
        : copies.some((c) => served(c.standing) === "unknown")
          ? "unknown"
          : copies.some((c) => c.standing === "declared")
          ? "declared"
          : "observed";
    return { id: o.id, institution: row.institutionId, institutions: copies.map((c) => c.institutionId), title: o.title, about: o.about, synthetic: o.synthetic, standing: teamStanding, state, needs: needs.length, cases,
      duties: own.filter((d) => d.status !== "ended").map((d) => glance(d, needs.filter((i) => i.mandateId === d.mandateId).length, o.synthetic)) };
  });
  // A case a person gave by hand is not in any list, so teams that could have one running are looked at. Only so many are
  // looked at; the others are not called idle, because nobody checked.
  for (const { at } of quiet.slice(LOOK_INTO)) teams[at] = { ...teams[at]!, state: "unknown" };
  try {
    await Promise.all(quiet.slice(0, LOOK_INTO).map(async ({ at, institution }) => {
      const read = await call<WorkingInstitution>(access, "institution.read", { institutionId: institution }, false);
      if (!Array.isArray(read?.cases)) throw new NoteRefused("Workbench did not answer in a form this desk can read.");
      if (read.cases.some((c) => c.status === "running")) teams[at] = { ...teams[at]!, state: "working" };
    }));
  } catch (error) { return lost(error instanceof NoteRefused ? error.message : "Workbench did not answer."); }
  const here = new Set(teams.flatMap((t) => t.institutions)), ties = tiesOf(duties.filter((d) => here.has(d.institutionId)), resources);
  return {
    connected: true, words: "", teams: teams.map((t, n) => [t, n] as const).sort(([a, x], [b, y]) => RANK.indexOf(a.state) - RANK.indexOf(b.state) || x - y).map(([t]) => t), ties: ties.slice(0, TIES), tiesInAll: ties.length, changes,
    clashes: items.filter((i) => i.kind === "conflict").map((i) => ({ item: i.id, title: i.title, because: i.because, standing: i.standing ?? "inferred", institution: i.institutionId })),
  };
}

const ref = z.string().trim().min(1).max(100);
const Ask = z.object({ op: z.literal("what_if"), duty: ref, change: z.discriminatedUnion("kind", [z.object({ kind: z.literal("pause") }).strict(), z.object({ kind: z.literal("end") }).strict(), z.object({ kind: z.literal("daily"), perDay: z.number().int().min(1).max(200) }).strict(), z.object({ kind: z.literal("first"), over: ref }).strict()]) }).strict();
/** Nothing here writes: it reads how things are now and works out the rest. */
export async function askWhatIf(ports: OrganizationPorts, access: Access, input: unknown): Promise<{ readonly if: IfAnswer }> {
  const asked = Ask.safeParse(input);
  if (!asked.success) throw new NoteRefused("Choose what you want to try.");
  const worlds = new Set((await summaries(ports)).flatMap((o) => o.worlds)), { mandates, resources } = await call<{ mandates: readonly Duty[]; resources: readonly Resource[] }>(access, "mandate.list", {}, false);
  const mine = mandates.filter((d) => worlds.has(d.worldRef)), d = mine.find((x) => x.mandateId === asked.data.duty && (x.status === "active" || x.status === "paused"));
  const found = d ? whatIf(d, asked.data.change, mine, resources) : null;
  if (!found) throw new NoteRefused("There is no such standing responsibility at work here.");
  return { if: found };
}

export interface DecisionMade { readonly institution: string; readonly case: string; readonly step: string; readonly team: string; readonly about: string; readonly said: string; readonly by: string; readonly at: string; readonly note: string; readonly standing: Standing; readonly facts: Readonly<Record<string, string | number | boolean>> }
const SAID: Readonly<Record<string, string>> = { holds: "It holds up", fails: "It does not hold up", done: "Done", failed: "Would not do it", skipped: "It did not apply" };
/** The latest answers people gave, with what they knew then. Taken from the cases themselves, so it is never retold. */
export async function decisionsMade(ports: OrganizationPorts, access: Access): Promise<{ readonly decisions: readonly DecisionMade[]; readonly looked: number; readonly teams: number }> {
  const byWorld = new Map((await summaries(ports)).flatMap((o) => o.worlds.map((w) => [w, o] as const)));
  const [{ institutions }, { mandates }] = await Promise.all([call<{ institutions: readonly Row[] }>(access, "institution.list", {}, false), call<{ mandates: readonly Duty[] }>(access, "mandate.list", {}, false)]);
  const latest = new Map<string, string>();
  for (const d of mandates) for (const e of d.episodes) if (e.at > (latest.get(d.institutionId) ?? "")) latest.set(d.institutionId, e.at);
  const mine = institutions.filter((i) => byWorld.has(i.worldRef) && (i.cases ?? 1) > 0), look = mine.toSorted((a, b) => (latest.get(b.institutionId) ?? "").localeCompare(latest.get(a.institutionId) ?? "")).slice(0, LOOK_INTO);
  const read = await Promise.all(look.map((i) => call<WorkingInstitution>(access, "institution.read", { institutionId: i.institutionId }, false).then((r) => {
    if (!Array.isArray(r?.cases)) throw new NoteRefused("Workbench did not answer in a form this desk can read.");
    return { i, r };
  })));
  const decisions = read.flatMap((x) => x.r.cases.flatMap((c) => c.steps.filter((s) => s.substrate === "person" && s.endedAt).map((s): DecisionMade => {
    const synthetic = byWorld.get(x.i.worldRef)?.synthetic === true;
    const raw = synthetic || s.standing === "hypothetical" || c.standing === "hypothetical" || x.i.standing === "hypothetical"
      ? "hypothetical"
      : s.standing === "inferred" || c.standing === "inferred" || x.i.standing === "inferred"
        ? "inferred"
        : sourceStanding(s.standing ?? c.standing ?? x.i.standing, "observed");
    return { institution: x.i.institutionId, case: c.caseId, step: s.interaction, team: x.i.title, about: c.text, said: SAID[s.verdict ?? s.status] ?? s.status, by: s.participant, at: s.endedAt!, note: s.note, standing: raw, facts: c.facts };
  })));
  return { decisions: decisions.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 12), looked: look.length, teams: mine.length };
}
