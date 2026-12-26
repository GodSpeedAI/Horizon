/**
 * An approved organization at work. Workbench holds the working institution: its Experts, Teams, people and cases. This
 * desk hands over the approved model and shows what comes back. It sends nothing but an approved model, and reaches only
 * institutions made from a version of the same organization.
 */
import type { Json } from "@godspeedai/cognate-events";
import { z } from "zod";
import { guarded, workshopFailure, type Access } from "../adapters/workshop.ts";
import type { Institution } from "../domain/organization/manifest.ts";
import { LOG, approvedInstitution, changeOrganization, readOrganization, type OrganizationPorts } from "./organization.ts";
import { NoteRefused } from "./notes.ts";

const WAIT_MS = 20_000;
export interface RoleHolder { readonly role: string; readonly substrate: "person" | "expert" | "program" | "unassigned"; readonly participant: string; readonly instructions: string; readonly reason: string }
export interface WorkStep { readonly interaction: string; readonly role: string; readonly participant: string; readonly substrate: string; readonly status: "pending" | "waiting" | "working" | "done" | "skipped" | "failed"; readonly startedAt: string | null; readonly endedAt: string | null; readonly assignmentId: string | null; readonly output: string; readonly verdict: "holds" | "fails" | null; readonly tokens: number | null; readonly note: string; readonly answers: readonly string[] }
export interface WorkCase { readonly caseId: string; readonly revision: number; readonly status: "running" | "waiting" | "stopped" | "done"; readonly reason: string; readonly facts: Readonly<Record<string, string | number | boolean>>; readonly text: string; readonly openedAt: string; readonly ready: boolean; readonly steps: readonly WorkStep[] }
export interface WorkingInstitution {
  readonly institution: { readonly institutionId: string; readonly title: string; readonly status: "proposed" | "active" | "retired"; readonly worldRef: string; readonly revision: number; readonly digest: string; readonly revisions: readonly { readonly revision: number; readonly at: string; readonly by: string; readonly bindings: readonly RoleHolder[] }[] };
  readonly plan: { readonly blockers: readonly string[]; readonly canActivate: boolean };
  readonly cases: readonly WorkCase[];
}
export interface WorkView { readonly connected: boolean; readonly words: string; readonly institutions: readonly (WorkingInstitution & { readonly current: boolean; /** The approved model it was made from. */ readonly model: Institution | null })[] }

const text = z.string().trim().min(1), ref = text.max(100), role = text.max(80);
const holder = { substrate: z.enum(["person", "expert", "program", "unassigned"]), participant: z.string().trim().max(100), instructions: z.string().trim().max(4000), reason: z.string().trim().max(500) };
const facts = z.record(z.string().regex(/^\w{1,60}$/), z.union([z.string().max(300), z.number().finite(), z.boolean()]));
const at = { id: ref }, inst = { ...at, institution: ref };
export const WorkInput = z.discriminatedUnion("op", [
  z.object({ op: z.literal("propose"), ...at, bindings: z.array(z.object({ role, ...holder }).strict()).min(1).max(80) }).strict(),
  z.object({ op: z.literal("activate"), ...inst, digest: ref }).strict(),
  z.object({ op: z.literal("rebind"), ...inst, expected_revision: z.number().int().min(1), binding: z.object({ role, ...holder }).strict() }).strict(),
  z.object({ op: z.literal("open"), ...inst, text: text.max(8000), facts, done_when: z.array(text.max(500)).max(12) }).strict(),
  z.object({ op: z.literal("decide"), ...inst, case: ref, step: ref, decision: z.enum(["do", "skip", "holds", "fails", "done", "refused"]), note: z.string().trim().max(4000) }).strict(),
  z.object({ op: z.literal("advance"), ...inst, case: ref, facts }).strict(), z.object({ op: z.literal("retire"), ...inst }).strict(), z.object({ op: z.literal("records"), ...inst, expected_rev: z.number().int().min(0), /** What another system recorded about the same cases. */ also: z.array(z.object(LOG).strict()).max(4).optional() }).strict(),
]);

/**
 * What the institution itself answered when it refused, which it words for the person asking. Any other failure comes from the
 * connection, whose text could hold a key, so that one is worded here and never copied.
 */
export function refusalIn(error: unknown): string | null {
  const envelope = /^(?:\[[a-z_]+\]\s*)?invocation of institution\.\w+ failed: (\{.*\})\s*$/s.exec(error instanceof Error ? error.message : "")?.[1];
  try {
    const said = envelope === undefined ? null : (JSON.parse(envelope) as { kind?: unknown; message?: unknown });
    return said?.kind === "failed" && typeof said.message === "string" ? said.message.slice(0, 400) : null;
  } catch {
    return null;
  }
}
async function call<T>(access: Access, capability: string, input: Record<string, unknown>, write: boolean): Promise<T> {
  if (access.kind !== "ready") throw new NoteRefused(access.words);
  try {
    return (await guarded(access.client.invoke(capability, input as unknown as Json), WAIT_MS)) as T;
  } catch (error) {
    const said = refusalIn(error), failure = workshopFailure(error, { write });
    if (said !== null) throw new NoteRefused(`${said.replace(/\.$/, "")}. Nothing was changed.`);
    console.warn(`[organization] ${capability} did not answer (${failure.kind})`);
    throw new NoteRefused(failure.kind === "ok" ? "Workbench did not answer." : failure.words);
  }
}

export async function readWork(ports: OrganizationPorts, access: Access, organization: string): Promise<WorkView> {
  const { versions } = await approvedInstitution(ports, organization);
  if (access.kind !== "ready") return { connected: false, words: access.words, institutions: [] };
  const { institutions } = await call<{ readonly institutions: readonly { readonly institutionId: string; readonly worldRef: string }[] }>(access, "institution.list", {}, false);
  const made = (worldRef: string): Institution | null => versions.find((v) => v.world_ref === worldRef) ?? null;
  const mine = institutions.filter((i) => made(i.worldRef) !== null);
  const all = await Promise.all(mine.map(async (i) => ({ ...(await call<WorkingInstitution>(access, "institution.read", { institutionId: i.institutionId }, false)), current: i.worldRef === versions[0]!.world_ref, model: made(i.worldRef) })));
  // Workbench also returns the whole model; the desk has that already.
  return { connected: true, words: "", institutions: all.map(({ institution, plan, cases, current, model }) => ({ institution, plan, cases, current, model })).toReversed() };
}

export async function changeWork(ports: OrganizationPorts, access: Access, input: unknown): Promise<Record<string, unknown>> {
  const asked = WorkInput.safeParse(input);
  if (!asked.success) throw new NoteRefused(`That could not be read (${asked.error.issues[0]?.path.join(".") || "request"}). Nothing was changed.`);
  const body = asked.data, approved = await approvedInstitution(ports, body.id);
  if (body.op === "propose") {
    await call(access, "institution.propose", { title: approved.title, manifest: approved.institution, bindings: body.bindings }, true);
    return { work: await readWork(ports, access, body.id) };
  }
  // An institution made from another organization is not this desk's to touch, whatever name is sent.
  const now = (await readWork(ports, access, body.id)).institutions.find((i) => i.institution.institutionId === body.institution);
  if (!now) throw new NoteRefused(access.kind === "ready" ? "This organization has no such working copy in Workbench." : access.words);
  const which = { institutionId: body.institution };
  switch (body.op) {
    case "activate": {
      if (!now.current) throw new NoteRefused("The organization was changed after this was set up. Set it up again from the version you approved last.");
      const wait = await ports.confirm("horizon.organization.activate", { organization: body.id, institution: body.institution, holders: body.digest });
      if (wait) throw new NoteRefused(wait.message);
      await call(access, "institution.activate", { ...which, expectedDigest: body.digest }, true);
      break;
    }
    case "rebind": await call(access, "institution.rebind", { ...which, role: body.binding.role, expectedRevision: body.expected_revision, binding: body.binding }, true); break;
    case "open": await call(access, "institution.open_case", { ...which, text: body.text, facts: body.facts, ...(body.done_when.length ? { doneWhen: body.done_when } : {}) }, true); break;
    case "decide": await call(access, "institution.decide", { ...which, caseId: body.case, interaction: body.step, decision: body.decision, ...(body.note ? { note: body.note } : {}) }, true); break;
    case "advance": await call(access, "institution.advance", { ...which, caseId: body.case, facts: body.facts }, true); break;
    case "retire": await call(access, "institution.retire", which, true); break;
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
