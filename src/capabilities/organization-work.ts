/**
 * An approved organization at work. Workbench holds the working institution: its Experts, Teams, people and cases. This
 * desk hands over the approved model and shows what comes back. It sends nothing but an approved model, and reaches only
 * institutions made from a version of the same organization.
 */
import type { Json } from "@godspeedai/cognate-events";
import { z } from "zod";
import { MODEL_FILE } from "../adapters/domainforge-cli.ts";
import { guarded, workshopFailure, type Access } from "../adapters/workshop.ts";
import type { Institution } from "../domain/organization/manifest.ts";
import { LOG, approvedInstitution, changeOrganization, readOrganization, summaries, type OrganizationPorts } from "./organization.ts";
import { proposalIn, type Proposal } from "../domain/organization/improve.ts";
import { NoteRefused } from "./notes.ts";

const WAIT_MS = 20_000;
/** The desk's own views ask this often, so they do not wait long. */
const ATTENTION_WAIT_MS = 5_000;
export interface RoleHolder { readonly role: string; readonly substrate: "person" | "expert" | "program" | "institution" | "unassigned"; readonly participant: string; readonly actorId?: string; readonly instructions: string; readonly reason: string }
export interface WorkStep { readonly interaction: string; readonly role: string; readonly participant: string; readonly substrate: string; readonly status: "pending" | "waiting" | "working" | "done" | "skipped" | "failed"; readonly startedAt: string | null; readonly endedAt: string | null; readonly assignmentId: string | null; readonly output: string; readonly verdict: "holds" | "fails" | null; readonly tokens: number | null; readonly note: string; readonly answers: readonly string[]; /** The version a person is shown, which their answer names. */ readonly digest?: string | null; readonly standing?: Standing }
export interface WorkCase { readonly caseId: string; readonly revision: number; readonly status: "running" | "waiting" | "stopped" | "done"; readonly reason: string; readonly facts: Readonly<Record<string, string | number | boolean>>; readonly text: string; readonly openedAt: string; readonly ready: boolean; readonly steps: readonly WorkStep[]; readonly standing?: Standing }
export interface WorkingInstitution {
  readonly institution: { readonly institutionId: string; readonly title: string; readonly status: "proposed" | "active" | "retired"; readonly worldRef: string; /** Workbench read the model itself. */ readonly modelRead?: boolean; readonly revision: number; readonly digest: string; readonly revisions: readonly { readonly revision: number; readonly at: string; readonly by: string; readonly bindings: readonly RoleHolder[] }[] };
  readonly plan: { readonly blockers: readonly string[]; readonly canActivate: boolean };
  readonly cases: readonly WorkCase[];
}
export interface WorkView {
  readonly connected: boolean; readonly words: string; readonly institutions: readonly (WorkingInstitution & { readonly current: boolean; /** The approved model it was made from. */ readonly model: Institution | null })[];
  /** The person's other running teams, which can hold a role. */
  readonly teams?: readonly Team[];
  /** Standing responsibilities of these working copies. Null when Workbench could not list them. */
  readonly duties?: readonly Duty[] | null;
  readonly resources?: readonly Resource[];
  readonly folders?: readonly { readonly id: string; readonly name: string }[];
}
export interface Team { readonly id: string; readonly title: string; readonly standing: Standing }

// The shapes below are Workbench's (src/institutions/mandates.ts there). They are copied, not imported.
export interface Choice { readonly id: string; readonly label: string; readonly then: string }
export interface AttentionItem {
  readonly id: string; readonly kind: "step" | "stopped" | "paused" | "resource" | "change" | "conflict" | "authority" | "ended"; readonly at: string; readonly title: string; readonly asks: string; readonly because: string;
  readonly institutionId: string; readonly institution: string; readonly worldRef: string; readonly mandateId: string | null; readonly caseId: string | null; readonly step: string | null;
  /** The role that is asked, and what is known about the case. */
  readonly role?: string | null; readonly facts?: Readonly<Record<string, string | number | boolean>>;
  readonly choices: readonly Choice[]; readonly recommend: { readonly choice: string; readonly because: string } | null;
  readonly evidence: readonly { readonly step: string; readonly by: string; readonly verdict: "holds" | "fails" | null; readonly output: string; readonly assignmentId: string | null }[]; readonly digest: string;
  // A Workbench from before these were added leaves them out. Then the desk says nothing about them, and never makes one up.
  /** Who may answer. */ readonly who?: { readonly institution: string; readonly holder: string }; readonly stake?: string; readonly ifNothing?: string; readonly since?: string;
  /** Mandatory epistemic standing; legacy items without one default to "inferred" in readAttention (never "observed"). */ readonly standing: Standing;
  /** Others just like it, which one answer settles. */ readonly count?: number; /** The change it is about. Looked up by this desk. */ readonly proposal?: Change; /** Raw change payload returned directly by Workbench `institution.attention`. */ readonly proposed?: { readonly kind?: string | null }; /** The responsibilities that clash, the one that is asked about first. Looked up by this desk. */ readonly between?: readonly { readonly id: string; readonly title: string }[]; readonly alike?: readonly { readonly id: string; readonly caseId: string | null; readonly title: string; readonly digest: string }[];
}
export type Standing = "declared" | "observed" | "inferred" | "hypothetical";
/** How Workbench says a fact is known. One it does not say is only worked out here from what it sent: never taken as seen. */
export const served = (raw: unknown): Standing => (raw === "declared" || raw === "observed" || raw === "inferred" || raw === "hypothetical" ? raw : "inferred");
/**
 * Only what happened can be settled. A case that is tried out or worked out never comes in as settled, nor is it counted, so
 * nothing that shows a duty can call it that.
 */
export const asHappened = (d: Duty): Duty => {
  const real = (e: Duty["episodes"][number]) => { const known = served(e.standing ?? d.standing); return known === "observed" || known === "declared"; };
  const supposed = d.episodes.filter((e) => !real(e)), count = (status: string) => supposed.filter((e) => e.status === status).length, none = d.standing === "hypothetical";
  return !supposed.length && !none ? d : { ...d, settled: none ? 0 : Math.max(0, d.settled - count("settled")), stopped: none ? 0 : Math.max(0, d.stopped - count("stopped")), episodes: d.episodes.map((e) => (real(e) ? e : { ...e, standing: served(e.standing ?? d.standing), status: "supposed" as const })) };
};
type Said = { readonly value: unknown; readonly because: string };
/** What a team asks to be changed about how the work is set up. */
export interface Change {
  readonly id: string; readonly kind: "duty.new" | "duty.revise" | "duty.reassign" | "duty.retire" | "team.form" | "team.dissolve" | "routine.change" | "resource.change" | "capability.need";
  readonly by: { readonly institution: string; readonly case?: string | null; readonly step?: string | null; readonly holder: string }; readonly target?: { readonly id: string; readonly title: string } | null; readonly terms?: Partial<Terms> | null; readonly reason: string;
  /** The five things looked up before a person is asked. */ readonly answers?: Partial<Readonly<Record<"coveredBy" | "teamsAble" | "temporaryEnough" | "standingCheaper" | "needsAuthority", Said>>> | null;
  readonly standing?: Standing; /** How the burden it was raised for is known. */ readonly burdenStanding?: Standing;
  readonly digest?: string; readonly status: "proposed" | "refused" | "waiting" | "approved" | "declined" | "applied" | "withdrawn";
}
export type Watch =
  | { readonly kind: "calendar"; readonly recurrence: { readonly kind: "once"; readonly at: string } | { readonly kind: "daily"; readonly time: string; readonly timezone: string } | { readonly kind: "weekly"; readonly time: string; readonly timezone: string; readonly weekdays: readonly number[] } }
  | { readonly kind: "event"; readonly source: string; readonly type: string; readonly when: string | null }
  | { readonly kind: "repository"; readonly everyMinutes: number };
export interface Terms {
  readonly title: string; readonly direction: string; readonly serves: { readonly kind: "policy" | "measure" | "step"; readonly name: string }; readonly owner: string;
  readonly watches: readonly Watch[]; readonly doneWhen: readonly string[]; readonly facts: Readonly<Record<string, string | number | boolean>>; readonly workspaceId: string; readonly startNow: boolean;
  readonly limits: { readonly open: number; readonly perDay: number; readonly tokens: number; /** How much its cases may pay in all. */ readonly payment?: number }; readonly failuresBeforePause: number;
  readonly claims: readonly { readonly resource: string; readonly amount: number }[]; readonly priority: number; readonly expiresAt: string;
  /** What it does to things others count on, what it counts on itself, and when it needs or blocks something. */
  readonly effects?: readonly { readonly subject: string; readonly change: "raise" | "lower" | "keep" | "set"; readonly value?: string | number | boolean }[]; readonly relies?: readonly { readonly subject: string; readonly expects: string }[]; readonly windows?: readonly { readonly subject: string; readonly from: string; readonly to: string; readonly use: "needs" | "blocks" }[];
  /** When a person is asked before a case goes on, when all of it is over, what evidence is required, and what the team may do to itself without asking. */
  readonly intervene?: string | null; readonly endWhen?: string | null; readonly evidence?: string | null; readonly allows?: readonly string[];
}
export interface Duty {
  readonly mandateId: string; readonly institutionId: string; readonly institution: string; readonly worldRef: string; readonly terms: Terms; readonly by: string; readonly at: string;
  readonly status: "proposed" | "active" | "paused" | "ended"; readonly state: "proposed" | "paused" | "ended" | "working" | "held" | "dormant";
  readonly paused: { readonly why: string; readonly words: string; readonly at: string } | null;
  readonly wait: { readonly kind: "unset" | "too-little" | "contested" | "behind"; readonly resource: string; readonly amount: number } | null;
  readonly next: string | null; readonly expiresAt: string; readonly used: number; readonly allowed: number; readonly settled: number; readonly stopped: number; readonly waiting: number;
  readonly episodes: readonly { readonly caseId: string; readonly why: string; readonly at: string; readonly status: "open" | "settled" | "stopped" | "supposed"; readonly standing?: Standing }[];
  readonly standing?: Standing;
  readonly overlaps: readonly { readonly mandateId: string; readonly title: string; readonly institution: string; readonly same: string }[]; readonly digest: string | null;
}
export interface Resource { readonly resource: string; readonly amount: number; readonly why: string; readonly used: number }

const text = z.string().trim().min(1), ref = text.max(100), role = text.max(80);
const holder = { substrate: z.enum(["person", "expert", "program", "institution", "unassigned"]), participant: z.string().trim().max(100), actorId: z.string().trim().max(100).optional(), instructions: z.string().trim().max(4000), reason: z.string().trim().max(500) };
const facts = z.record(z.string().regex(/^\w{1,60}$/), z.union([z.string().max(300), z.number().finite(), z.boolean()]));
const at = { id: ref }, inst = { ...at, institution: ref };
const whole = (min: number, max: number) => z.number().int().min(min).max(max);
const resourceName = z.string().trim().regex(/^[A-Za-z0-9][\w.:/-]{0,119}$/);
const timed = { time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), timezone: ref };
const watch = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("calendar"), recurrence: z.discriminatedUnion("kind", [z.object({ kind: z.literal("daily"), ...timed }).strict(), z.object({ kind: z.literal("weekly"), ...timed, weekdays: z.array(whole(0, 6)).min(1).max(7) }).strict()]) }).strict(),
  z.object({ kind: z.literal("repository"), everyMinutes: whole(1, 10_080) }).strict(),
  z.object({ kind: z.literal("event"), source: resourceName, type: resourceName, when: z.string().trim().max(200).nullable() }).strict(),
]);
const terms = z.object({
  title: text.max(100), direction: text.max(2000), serves: z.object({ kind: z.enum(["policy", "measure", "step"]), name: text.max(200) }).strict(), owner: role,
  watches: z.array(watch).min(1).max(8), done_when: z.array(text.max(500)).min(1).max(12),
  limits: z.object({ open: whole(1, 5), perDay: whole(1, 200), tokens: whole(1000, 1_000_000_000), payment: z.number().min(0).max(1_000_000_000).optional() }).strict(),
  claims: z.array(z.object({ resource: resourceName, amount: whole(1, 1_000_000) }).strict()).max(8),
  priority: whole(0, 9), ends: ref, workspace: ref, start_now: z.boolean(),
  /** Required by Workbench mandates (#323); omitted fields fall back to existing `like` values or Workbench defaults. */
  intervene: z.string().trim().min(1).max(200).optional(),
  endWhen: z.string().trim().min(1).max(200).optional(),
  evidence: z.string().trim().min(1).max(200).optional(),
  /** Whether its Experts may read the teams, the duties and their own earlier cases. Left out: as it was. */ may_look: z.boolean().optional(),
}).strict();
export const WorkInput = z.discriminatedUnion("op", [
  z.object({ op: z.literal("propose"), ...at, bindings: z.array(z.object({ role, ...holder }).strict()).min(1).max(80) }).strict(),
  z.object({ op: z.literal("activate"), ...inst, digest: ref }).strict(),
  z.object({ op: z.literal("rebind"), ...inst, expected_revision: z.number().int().min(1), binding: z.object({ role, ...holder }).strict() }).strict(),
  z.object({ op: z.literal("duty"), ...inst, terms, /** The one this changes: what the desk does not ask about is kept from it. */ like: ref.optional() }).strict(),
  z.object({ op: z.literal("start_duty"), ...inst, duty: ref, digest: ref, alongside: z.boolean() }).strict(),
  z.object({ op: z.literal("replace_duty"), ...inst, duty: ref, digest: ref, replaces: ref }).strict(),
  z.object({ op: z.literal("manage_duty"), ...inst, duty: ref, action: z.enum(["pause", "resume", "end"]) }).strict(),
  z.object({ op: z.literal("resource"), ...inst, resource: resourceName, amount: whole(0, 1_000_000), why: text.max(300) }).strict(),
  z.object({ op: z.literal("improve"), ...inst, expected_rev: whole(0, 1_000_000_000), /** A finished case of one of the person's teams in which an Expert proposed the change to test. */ from: z.object({ institution: ref, case: ref }).strict().optional() }).strict(),
  z.object({ op: z.literal("open"), ...inst, text: text.max(8000), facts, done_when: z.array(text.max(500)).max(12) }).strict(),
  z.object({ op: z.literal("decide"), ...inst, case: ref, step: ref, decision: z.enum(["do", "skip", "holds", "fails", "done", "refused"]), note: z.string().trim().max(4000), digest: ref }).strict(),
  z.object({ op: z.literal("advance"), ...inst, case: ref, facts }).strict(), z.object({ op: z.literal("retire"), ...inst }).strict(), z.object({ op: z.literal("records"), ...inst, expected_rev: z.number().int().min(0), /** What another system recorded about the same cases. */ also: z.array(z.object(LOG).strict()).max(4).optional() }).strict(),
]);

/**
 * What the institution itself answered when it refused, which it words for the person asking. Any other failure comes from the
 * connection, whose text could hold a key, so that one is worded here and never copied.
 */
export function refusalIn(error: unknown): string | null {
  const envelope = /^(?:\[[a-z_]+\]\s*)?invocation of (?:institution|mandate|resource|cell|change|conflict|organization)\.\w+ failed: (\{.*\})\s*$/s.exec(error instanceof Error ? error.message : "")?.[1];
  try {
    const said = envelope === undefined ? null : (JSON.parse(envelope) as { kind?: unknown; message?: unknown });
    return said?.kind === "failed" && typeof said.message === "string" ? said.message.slice(0, 400) : null;
  } catch {
    return null;
  }
}
export async function call<T>(access: Access, capability: string, input: Record<string, unknown>, write: boolean, wait = WAIT_MS): Promise<T> {
  if (access.kind !== "ready") throw new NoteRefused(access.words);
  try {
    return (await guarded(access.client.invoke(capability, input as unknown as Json), wait)) as T;
  } catch (error) {
    const said = refusalIn(error), failure = workshopFailure(error, { write });
    if (said !== null) throw new NoteRefused(`${said.replace(/\.$/, "")}. Nothing was changed.`);
    console.warn(`[organization] ${capability} did not answer (${failure.kind})`);
    throw new NoteRefused(failure.kind === "ok" ? "Workbench did not answer." : failure.words);
  }
}

/** A duty of a made-up example: whatever Workbench did for it, nothing of it happened. */
export const madeUp = (d: Duty): Duty => asHappened({ ...d, standing: "hypothetical", episodes: d.episodes.map((e) => ({ ...e, standing: "hypothetical" })) });
/** What Workbench lists of standing responsibilities. The only reader of it, so that nothing supposed is shown as settled anywhere. */
export async function dutiesIn(access: Access, wait = WAIT_MS): Promise<{ readonly mandates: readonly Duty[]; readonly resources: readonly Resource[] }> {
  const listed = await call<{ readonly mandates: readonly Duty[]; readonly resources: readonly Resource[] }>(access, "mandate.list", {}, false, wait);
  return Array.isArray(listed.mandates) ? { ...listed, mandates: listed.mandates.map((d) => (Array.isArray(d?.episodes) ? asHappened(d) : d)) } : listed;
}
type Listed = { readonly institutionId: string; readonly title: string; readonly worldRef: string; readonly status?: string; readonly standing?: unknown };

/** The approved models of every organization of this person. */
const approvedWorlds = async (ports: OrganizationPorts): Promise<ReadonlySet<string>> => new Set((await summaries(ports)).flatMap((o) => o.worlds));

export interface Attention { readonly items: readonly AttentionItem[]; readonly notices: readonly string[]; /** Why Workbench could not be asked, when it could not. */ readonly unasked: string | null }
const NONE: Attention = { items: [], notices: [], unasked: null };

/**
 * A clash belongs to more than one team, so Workbench names no single one on it. Without looking up whose it is, this desk
 * would take it for somebody else's and not show it. When Workbench cannot be asked, that fails; it is never read as nobody's.
 */
async function placed(items: readonly AttentionItem[], access: Access): Promise<readonly AttentionItem[]> {
  const clash = (i: AttentionItem): boolean => i.mandateId !== null && (i.kind === "conflict" || (i.kind === "resource" && i.choices.some((c) => c.id === "first")));
  if (!items.some(clash)) return items;
  const listed = await dutiesIn(access, ATTENTION_WAIT_MS), all: readonly Duty[] = listed.mandates;
  if (!Array.isArray(listed.mandates)) throw new NoteRefused("Workbench did not answer in a form this desk can read.");
  return items.map((i) => {
    const d = clash(i) ? all.find((x) => x.mandateId === i.mandateId) : undefined;
    if (!d) return i;
    const running = all.filter((x) => x.mandateId !== d.mandateId && (x.status === "active" || x.status === "paused"));
    // The other side is known by the choice that names it, or by what both need. When two could be meant, none is.
    const others = running.filter((x) => (i.kind === "conflict" ? i.choices.some((c) => c.label === `${x.terms.title} first`) : d.wait !== null && x.terms.claims.some((c) => c.resource === d.wait!.resource)));
    return { ...i, ...(i.worldRef ? {} : { worldRef: d.worldRef, institutionId: d.institutionId, institution: d.institution }), between: [d, ...(others.length === 1 ? others : [])].map((x) => ({ id: x.mandateId, title: x.terms.title })) };
  });
}
/**
 * What the person's working organizations are waiting on them for. Only matters of institutions made from a model this
 * person approved are shown. It never fails quietly: when Workbench cannot be asked, that is said.
 */
const HUMAN_ATTENTION_KINDS: ReadonlySet<string> = new Set(["step", "stopped", "paused", "conflict", "change", "ended", "authority", "resource", "mandate"]);

/** Filter out any non-human or agent-to-agent message payloads from Needs You attention items (NERV-5). */
export function filterHumanAttentionItems(items: readonly AttentionItem[]): AttentionItem[] {
  return items.filter((item) => {
    const raw = item as unknown as Record<string, unknown>;
    if (raw.visibility === "addressed" || raw.kind === "agent_message" || raw.kind === "team_message") return false;
    return HUMAN_ATTENTION_KINDS.has(item.kind);
  });
}

export async function readAttention(ports: OrganizationPorts, access: () => Access): Promise<Attention> {
  const mine = await approvedWorlds(ports);
  if (mine.size === 0) return NONE;
  const unasked = (why: string): Attention => ({ items: [], notices: [`Your organization could not be asked, so something may be waiting for you. ${why}`], unasked: why });
  let items: readonly AttentionItem[];
  try {
    const workshop = access();
    // Never set up: nothing was ever put to work from here.
    if (workshop.kind !== "ready" && workshop.why === "not_set_up") return NONE;
    ({ items } = await call<{ readonly items: readonly AttentionItem[] }>(workshop, "institution.attention", {}, false, ATTENTION_WAIT_MS));
    if (!Array.isArray(items)) throw new NoteRefused("Workbench did not answer in a form this desk can read.");
    items = await placed(items, workshop);
    // A proposed change is shown whole, and only when it is the very version the matter is about.
    if (items.some((i) => i.kind === "change" && mine.has(i.worldRef))) {
      const { changes } = await call<{ readonly changes?: readonly Change[] }>(workshop, "change.list", {}, false, ATTENTION_WAIT_MS);
      if (!Array.isArray(changes)) throw new NoteRefused("Workbench did not answer in a form this desk can read.");
      items = items.map((i) => {
        const proposal = i.kind === "change" ? changes.find((c: Change) => i.id === c.id || i.id === `change:${c.id}`) : undefined;
        return proposal && proposal.digest === i.digest ? { ...i, proposal } : i;
      });
    }
  } catch (error) {
    return unasked(error instanceof NoteRefused ? error.message : "Workbench did not answer.");
  }
  const humanItems = filterHumanAttentionItems(items).map((i): AttentionItem => ({
    ...i,
    standing: i.standing === "declared" || i.standing === "observed" || i.standing === "inferred" || i.standing === "hypothetical" ? i.standing : "inferred",
  }));
  const shown = humanItems.filter((i) => mine.has(i.worldRef)), other = humanItems.length - shown.length;
  return { items: shown, unasked: null, notices: other === 0 ? [] : [`Workbench has ${other} more ${other === 1 ? "matter" : "matters"} from work this desk did not set up. Answer ${other === 1 ? "it" : "them"} there.`] };
}

/** A person's answer to one matter, carrying the version of it they were shown. Looked up again, so only their own can be answered. */
export async function answerMatter(ports: OrganizationPorts, access: Access, answer: { readonly item: string; readonly choice: string; readonly digest: string; readonly note: string | null }): Promise<void> {
  const mine = await approvedWorlds(ports);
  const { items } = await call<{ readonly items: readonly AttentionItem[] }>(access, "institution.attention", {}, false);
  const [now] = await placed(items.filter((i) => i.id === answer.item), access);
  if (!now || !mine.has(now.worldRef)) throw new MatterChanged("That has been settled already, or is not yours to answer here. Nothing was done.");
  if (now.digest !== answer.digest) throw new MatterChanged("This has changed since it was shown to you. Nothing was done.");
  try {
    await call(access, "institution.answer", { item: answer.item, choice: answer.choice, expectedDigest: answer.digest, ...(answer.note ? { note: answer.note } : {}) }, true);
  } catch (error) {
    if (error instanceof NoteRefused && /has changed since|settled already/.test(error.message)) throw new MatterChanged(error.message);
    throw error;
  }
}
/** What was shown is no longer how it is. */
export class MatterChanged extends NoteRefused {}

/** The proposal an Expert made in a finished case. Its words and its author come from Workbench's record, never from the page. */
async function proposedIn(ports: OrganizationPorts, access: Access, from: { readonly institution: string; readonly case: string }): Promise<Proposal> {
  const read = await call<WorkingInstitution>(access, "institution.read", { institutionId: from.institution }, false);
  if (!(await approvedWorlds(ports)).has(read.institution.worldRef)) throw new NoteRefused("That is not one of your teams. Nothing was changed.");
  const done = read.cases.find((c) => c.caseId === from.case && c.status === "done");
  const found = done?.steps.filter((s) => s.substrate === "expert" && s.status === "done").flatMap((s) => { const p = proposalIn(s.output); return p ? [{ ...p, proposed_by: s.participant }] : []; }).at(-1);
  if (!found) throw new NoteRefused("That finished case proposed no change. Nothing was changed.");
  return found;
}

export async function readWork(ports: OrganizationPorts, access: Access, organization: string): Promise<WorkView> {
  const { versions, synthetic } = await approvedInstitution(ports, organization);
  if (access.kind !== "ready") return { connected: false, words: access.words, institutions: [] };
  const { institutions } = await call<{ readonly institutions: readonly Listed[] }>(access, "institution.list", {}, false);
  const made = (worldRef: string): Institution | null => versions.find((v) => v.world_ref === worldRef) ?? null;
  const mine = institutions.filter((i) => made(i.worldRef) !== null);
  const all = await Promise.all(mine.map(async (i) => ({ ...(await call<WorkingInstitution>(access, "institution.read", { institutionId: i.institutionId }, false)), current: i.worldRef === versions[0]!.world_ref, model: made(i.worldRef) })));
  const teams = await runningTeams(ports, access, institutions);
  const given = mine.length === 0 ? {} : await standing(access, new Set(mine.map((i) => i.institutionId)));
  // Workbench also returns the whole model; the desk has that already.
  return { connected: true, words: "", teams, ...given, ...(synthetic && given.duties ? { duties: given.duties.map(madeUp) } : {}), institutions: all.map(({ institution, plan, cases, current, model }) => ({ institution, plan, cases, current, model })).toReversed() };
}

/** Who can hold a role as a team: the person's own running teams, and those on other machines that let them ask. */
export async function runningTeams(ports: OrganizationPorts, access: Access & { readonly kind: "ready" }, listed?: readonly Listed[]): Promise<readonly Team[]> {
  const worlds = await approvedWorlds(ports), all = listed ?? (await call<{ readonly institutions: readonly Listed[] }>(access, "institution.list", {}, false)).institutions;
  const here = all.filter((i) => i.status === "active" && worlds.has(i.worldRef)).map((i) => ({ id: i.institutionId, title: i.title, standing: served(i.standing) }));
  try {
    const { weMayAsk } = await call<{ readonly weMayAsk: readonly { readonly participant: string; readonly institution: string; readonly name: string; readonly status: string; readonly standing?: unknown }[] }>(access, "cell.list", {}, false, ATTENTION_WAIT_MS);
    return [...here, ...weMayAsk.filter((h) => h.status === "active").map((h) => ({ id: h.participant, title: `${h.institution}, at ${h.name}`, standing: served(h.standing) }))];
  } catch { return here; } // Their own teams can still be chosen.
}

/** The standing responsibilities of these working copies, what they share, and the folders work can be done in. */
async function standing(access: Access & { readonly kind: "ready" }, mine: ReadonlySet<string>): Promise<Pick<WorkView, "duties" | "resources" | "folders">> {
  let listed: { readonly mandates: readonly Duty[]; readonly resources: readonly Resource[] };
  try {
    listed = await dutiesIn(access);
    if (!Array.isArray(listed.mandates) || !Array.isArray(listed.resources)) return { duties: null };
  } catch { return { duties: null }; }
  return { duties: listed.mandates.filter((m) => mine.has(m.institutionId)), resources: listed.resources, folders: await folders(access) };
}
export async function folders(access: Access & { readonly kind: "ready" }): Promise<readonly { id: string; name: string }[]> {
  try {
    const rows = (await guarded(access.client.readRows?.("workspaces") ?? Promise.resolve([]), WAIT_MS)) as readonly { readonly key: string; readonly value?: { readonly title?: unknown; readonly root?: unknown } | null }[];
    return rows.flatMap(({ key, value }) => (key.startsWith("record/") ? [{ id: key.slice("record/".length), name: String(value?.title ?? value?.root ?? key.slice("record/".length)) }] : []));
  } catch { return []; }
}

const UNREAD = "Workbench did not read the model of this organization itself, so the two may not mean the same. Update Workbench, then propose the team again. It is not at work.";

export async function changeWork(ports: OrganizationPorts, access: Access, input: unknown): Promise<Record<string, unknown>> {
  const asked = WorkInput.safeParse(input);
  if (!asked.success) throw new NoteRefused(`That could not be read (${asked.error.issues[0]?.path.join(".") || "request"}). Nothing was changed.`);
  const body = asked.data, approved = await approvedInstitution(ports, body.id);
  // A role held by another team names one of the person's own running teams, never an id the page made up.
  const normalizeHolder = <T extends { readonly substrate: RoleHolder["substrate"]; readonly actorId?: string | undefined }>(h: T): Omit<T, "actorId"> & { readonly actorId?: string } => {
    const actorId = h.actorId?.trim() ?? "";
    if (actorId !== "" && h.substrate !== "person") throw new NoteRefused("Only a person role may name a sign-in actor id. Nothing was changed.");
    const { actorId: _drop, ...rest } = h;
    return h.substrate === "person" && actorId !== "" ? { ...rest, actorId } : rest;
  };
  const holders = body.op === "propose" ? body.bindings.map(normalizeHolder) : body.op === "rebind" ? [normalizeHolder(body.binding)] : [];
  if (holders.some((h) => h.substrate === "institution")) {
    const { teams = [] } = await readWork(ports, access, body.id);
    if (holders.some((h) => h.substrate === "institution" && ((body.op === "rebind" && h.participant === body.institution) || !teams.some((t) => t.id === h.participant)))) throw new NoteRefused(access.kind === "ready" ? "Choose another of your running teams. Nothing was changed." : access.words);
  }
  if (body.op === "propose") {
    // The model goes along, and Workbench works out for itself which one it is. It refuses a manifest that names another.
    const made = (await call(access, "institution.propose", { title: approved.title, manifest: approved.institution, model: { file: MODEL_FILE, text: approved.sea }, bindings: holders }, true)) as { readonly worldRef?: unknown; readonly modelRead?: unknown } | undefined;
    if (made?.modelRead !== true || made.worldRef !== approved.institution.world_ref) throw new NoteRefused(UNREAD);
    return { work: await readWork(ports, access, body.id) };
  }
  // An institution made from another organization is not this desk's to touch, whatever name is sent.
  const work = await readWork(ports, access, body.id), now = work.institutions.find((i) => i.institution.institutionId === body.institution);
  if (!now) throw new NoteRefused(access.kind === "ready" ? "This organization has no such working copy in Workbench." : access.words);
  const which = { institutionId: body.institution };
  // What is asked of the person is said with the names they know, never the ids the request carries.
  const title = `"${now.institution.title}"`;
  const short = (words = ""): string => (words.length > 120 ? `${words.slice(0, 117)}...` : words);
  const caseName = (id: string): string => `"${short(now.cases.find((c) => c.caseId === id)?.text ?? id)}"`;
  const withFacts = (given: Readonly<Record<string, unknown>>): string => { const said = Object.entries(given).map(([k, v]) => `${k}: ${String(v)}`).join(", "); return said === "" ? "" : `, with ${said}`; };
  const holderName = (h: { readonly substrate: string; readonly participant: string }): string => (h.substrate === "institution" ? `the team "${work.teams?.find((t) => t.id === h.participant)?.title ?? h.participant}"` : h.participant || "nobody");
  const asks = (): string => {
    switch (body.op) {
      case "decide": return `Answer "${body.decision}" for the step "${body.step.replace(/-/g, " ")}" of ${caseName(body.case)} in ${title}${body.note ? `, with the note "${body.note}"` : ""}`;
      case "open": return `Open new work in ${title}: "${short(body.text)}"${withFacts(body.facts)}${body.done_when.length ? `, done when: ${body.done_when.join("; ")}` : ""}`;
      case "advance": return `Move ${caseName(body.case)} on in ${title}${withFacts(body.facts)}`;
      case "rebind": return `Give the role "${holders[0]!.role}" in ${title} to ${holderName(holders[0]!)}${holders[0]!.instructions ? `, told: "${short(holders[0]!.instructions)}"` : ""}`;
      case "manage_duty": return `Let the standing responsibility "${work.duties?.find((d) => d.mandateId === body.duty)?.terms.title ?? body.duty}" of ${title} go on`;
      default: return `Change the work of ${title}`;
    }
  };
  // A person's own decision on a step, new work for the agents, and anything that lets them act: each is proved the person's first.
  // Pausing, ending and retiring only stop things, and proposing only drafts.
  if (body.op === "decide" || body.op === "open" || body.op === "advance" || body.op === "rebind" || (body.op === "manage_duty" && body.action === "resume")) {
    const wait = await ports.confirm(`horizon.organization.${body.op}`, { organization: body.id, institution: body.institution, request: JSON.stringify(body) }, asks());
    if (wait) throw new NoteRefused(wait.message);
  }
  const ownDuty = (id: string): Duty => {
    const duty = work.duties?.find((d) => d.mandateId === id && d.institutionId === body.institution);
    if (!duty) throw new NoteRefused("This working copy has no such standing responsibility. Nothing was changed.");
    return duty;
  };
  switch (body.op) {
    case "duty": {
      const t = body.terms, ends = Date.parse(t.ends);
      if (!Number.isFinite(ends)) throw new NoteRefused("Say when this ends. Nothing was changed.");
      // A change must not quietly lose what this desk has no field for, least of all when a person has to be asked.
      const like = body.like ? ownDuty(body.like).terms : null, kept = like ? Object.fromEntries((["effects", "relies", "windows", "intervene", "endWhen", "evidence", "allows"] as const).flatMap((k) => (like[k] === undefined || like[k] === null ? [] : [[k, like[k]]]))) : {};
      const LOOK = "organization.overview", before = Array.isArray(kept.allows) ? (kept.allows as string[]) : [], allows = t.may_look === undefined ? before : [...before.filter((a) => a !== LOOK), ...(t.may_look ? [LOOK] : [])];
      await call(access, "mandate.propose", {
        ...which,
        ...kept,
        ...(allows.length || before.length ? { allows } : {}),
        title: t.title,
        direction: t.direction,
        serves: t.serves,
        owner: t.owner,
        watches: t.watches,
        doneWhen: t.done_when,
        facts: like?.facts ?? {},
        workspaceId: t.workspace,
        startNow: t.start_now,
        limits: { ...t.limits, payment: t.limits.payment ?? like?.limits.payment ?? 0 },
        intervene: t.intervene ?? like?.intervene ?? "risk = high",
        endWhen: t.endWhen ?? like?.endWhen ?? "settled >= 1000",
        evidence: t.evidence ?? like?.evidence ?? "evidence_recorded = true",
        failuresBeforePause: like?.failuresBeforePause ?? 2,
        claims: t.claims,
        priority: t.priority,
        expiresAt: new Date(ends).toISOString(),
      }, true);
      break;
    }
    case "start_duty": {
      const mine = ownDuty(body.duty);
      const wait = await ports.confirm("horizon.organization.duty", { organization: body.id, institution: body.institution, duty: body.duty, digest: body.digest, alongside: String(body.alongside) },
        `Start the standing responsibility "${mine.terms.title}" of ${title}: "${short(mine.terms.direction)}"${body.alongside ? ", alongside another that looks after the same" : ""}`);
      if (wait) throw new NoteRefused(wait.message);
      await call(access, "mandate.activate", { mandateId: body.duty, expectedDigest: body.digest, ...(body.alongside ? { alongside: true } : {}) }, true);
      break;
    }
    case "replace_duty": {
      // A changed responsibility is a new one that a person approves, and the old one ends once the new one runs. The old one
      // rests in between, so both never act on the same thing; when the new one cannot start, the old one goes on as it was.
      const old = ownDuty(body.replaces), next = ownDuty(body.duty);
      if (old.status !== "active" && old.status !== "paused") throw new NoteRefused("The one this would replace is no longer running, so start the new one by itself. Nothing was changed.");
      if (next.status !== "proposed") throw new NoteRefused("That change was started already. Nothing was changed.");
      const other = next.overlaps.find((o) => o.mandateId !== old.mandateId);
      if (other) throw new NoteRefused(`${other.institution} looks after the same (${other.title}). Settle that first. Nothing was changed.`);
      // Checked before the old one is touched. Workbench gives a running one no version to check.
      if (next.digest !== body.digest) throw new NoteRefused("The new one has changed since it was shown to you. Look again. Nothing was changed.");
      const wait = await ports.confirm("horizon.organization.duty", { organization: body.id, institution: body.institution, duty: body.duty, digest: body.digest, replaces: body.replaces },
        `Replace the standing responsibility "${old.terms.title}" with "${next.terms.title}" in ${title}: "${short(next.terms.direction)}"`);
      if (wait) throw new NoteRefused(wait.message);
      if (old.status === "active") await call(access, "mandate.manage", { mandateId: body.replaces, action: "pause" }, true);
      try {
        await call(access, "mandate.activate", { mandateId: body.duty, expectedDigest: body.digest, alongside: true }, true);
      } catch (error) {
        const back = old.status === "active" ? await call(access, "mandate.manage", { mandateId: body.replaces, action: "resume" }, true).then(() => true, () => false) : true;
        throw new NoteRefused(`${error instanceof NoteRefused ? error.message.replace(/ Nothing was changed\.$/, "") : "The new one did not start."} ${back ? "The old one goes on as it was." : "The old one is paused: let it go on yourself."}`);
      }
      await call(access, "mandate.manage", { mandateId: body.replaces, action: "end" }, true).catch(() => { throw new NoteRefused("The new one runs. The old one is paused, but it could not be ended: end it yourself."); });
      break;
    }
    case "manage_duty": {
      ownDuty(body.duty);
      await call(access, "mandate.manage", { mandateId: body.duty, action: body.action }, true);
      break;
    }
    case "resource": {
      // Allowing more lets more run on its own, so it waits for the person like starting does.
      const allowed = work.resources?.find((r) => r.resource === body.resource)?.amount ?? 0;
      if (body.amount > allowed) {
        const wait = await ports.confirm("horizon.organization.resource", { organization: body.id, resource: body.resource, amount: String(body.amount) }, `Allow ${body.amount} of "${body.resource}" instead of ${allowed} for the organization "${approved.title}"`);
        if (wait) throw new NoteRefused(wait.message);
      }
      await call(access, "resource.set", { resource: body.resource, amount: body.amount, why: body.why }, true);
      break;
    }
    case "activate": {
      if (!now.current) throw new NoteRefused("The organization was changed after this was set up. Set it up again from the version you approved last.");
      if (now.institution.modelRead !== true) throw new NoteRefused(UNREAD);
      const held = (now.institution.revisions?.at(-1)?.bindings ?? []).map((h) => `${h.role}: ${holderName(h)}`).join(", ");
      const wait = await ports.confirm("horizon.organization.activate", { organization: body.id, institution: body.institution, holders: body.digest }, `Start ${title} at work${held ? `, with ${held}` : ""}`);
      if (wait) throw new NoteRefused(wait.message);
      await call(access, "institution.activate", { ...which, expectedDigest: body.digest }, true);
      break;
    }
    case "rebind": await call(access, "institution.rebind", { ...which, role: holders[0]!.role, expectedRevision: body.expected_revision, binding: holders[0]! }, true); break;
    case "open": await call(access, "institution.open_case", { ...which, text: body.text, facts: body.facts, ...(body.done_when.length ? { doneWhen: body.done_when } : {}) }, true); break;
    case "decide": await call(access, "institution.decide", { ...which, caseId: body.case, interaction: body.step, decision: body.decision, ...(body.note ? { note: body.note } : {}), expectedDigest: body.digest }, true); break;
    case "advance": await call(access, "institution.advance", { ...which, caseId: body.case, facts: body.facts }, true); break;
    case "retire": await call(access, "institution.retire", which, true); break;
    case "improve": {
      // The cases come from Workbench, never from the page, so nobody can improve the organization on made-up work.
      const cases = now.cases.map((c) => ({ caseId: c.caseId, status: c.status, facts: c.facts, steps: c.steps.map((s) => ({ interaction: s.interaction, substrate: s.substrate, status: s.status, verdict: s.verdict })) }));
      const standing = (work.duties ?? []).filter((d) => d.institutionId === body.institution).map((d) => ({ id: d.mandateId, title: d.terms.title, owner: d.terms.owner, serves: d.terms.serves, settled: d.settled, stopped: d.stopped, tokens: d.used, episodes: d.episodes.length }));
      return { organization: await changeOrganization(ports, { op: "improve", id: body.id, expected_rev: body.expected_rev, cases, standing, ...(body.from ? { proposal: await proposedIn(ports, access, body.from) } : {}) }) };
    }
    case "records": {
      const records = recordsOf(now);
      if (records === "") throw new NoteRefused("No step has been done yet, so there is nothing to set beside the model.");
      return { organization: await changeOrganization(ports, { op: "observe", id: body.id, expected_rev: body.expected_rev, system: "workbench", text: records, ...(body.also ? { also: body.also } : {}) }) };
    }
  }
  return { work: await readWork(ports, access, body.id), organization: await readOrganization(ports, body.id) };
}

/** What the working institution did, one JSON object on each line, as an export from any other system may be. */
export function recordsOf(work: WorkingInstitution): string {
  return work.cases.flatMap((c) => c.steps.filter((s) => (s.status === "done" || s.status === "failed") && s.endedAt).map((s) => {
    const id = `${c.caseId}/${s.interaction}`, evidence = s.assignmentId ?? (s.output ? id : null);
    return JSON.stringify({ record_id: id, case_id: c.caseId, operation: s.interaction, actor: s.participant, role: s.role, at: s.endedAt, outcome: s.verdict === "fails" || s.status === "failed" ? "failed" : "done", ...(evidence ? { evidence } : {}), ...Object.fromEntries(Object.entries(c.facts).map(([name, value]) => [`fact.${name}`, value])) });
  })).join("\n");
}
