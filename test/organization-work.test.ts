/** An approved organization at work in Workbench: what this desk hands over, what it reaches, and what it refuses. */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSqliteStore } from "./support/organization-store.ts";
import type { Access } from "../src/adapters/workshop.ts";
import { changeOrganization, type OrganizationPorts, type OrganizationView } from "../src/capabilities/organization.ts";
import { readEvents } from "../src/domain/organization/observe.ts";
import { changeWork, readWork, recordsOf, refusalIn, type WorkingInstitution } from "../src/capabilities/organization-work.ts";
import type { EventMap, Institution, Interaction } from "../src/domain/organization/manifest.ts";

const CHARTER = readFileSync(join(import.meta.dir, "../examples/organizations/research/documents/CHARTER.md"), "utf8");
const step = (id: string, performed_by: string, more: Partial<Interaction> = {}): Interaction => ({ id, semantic_ref: `r::${id}`, declaration_key: `concept:${id}`, resource: id, from: "A", to: "A", performed_by, kind: "work", after: [], reviews: null, when: null, requires_person: false, within_minutes: null, evidence: null, basis: "declared", source: [], ...more });
/** A stand-in for DomainForge: the same steps every time, and a world identity that follows the text, as the real one does. */
const compiled = (sea: string, namespace: string): { institution: Institution; event_map: EventMap } => {
  const world_ref = `world:${namespace}@sha256:${createHash("sha256").update(sea).digest("hex")}`;
  const roles = ["Analyst", "Skeptic"].map((name) => ({ name, semantic_ref: `r::${name}`, units: [], performs: [], reviews: [], independent_of: [], may_be: [] }));
  return {
    institution: { schema_version: "domainforge-institution/v1", status: "proposed", namespace, world_ref, units: [], roles, interactions: [step("draft-finding", "Analyst"), step("review-finding", "Skeptic", { kind: "review", reviews: "draft-finding", after: ["draft-finding"] })], policies: [], measures: [], gaps: [] },
    event_map: { schema_version: "domainforge-event-map/v1", namespace, world_ref, operations: [], concepts: [] },
  };
};

type Asked = { capability: string; input: Record<string, unknown> };
function workbench(answer: (a: Asked) => unknown): { access: Access; asked: Asked[] } {
  const asked: Asked[] = [];
  const client = { invoke: async (capability: string, input: unknown) => { const a = { capability, input: input as Record<string, unknown> }; asked.push(a); return answer(a); } };
  return { asked, access: { kind: "ready", client } as unknown as Access };
}
const wrote = (asked: readonly Asked[]) => asked.map((a) => a.capability).filter((c) => c !== "institution.list" && c !== "institution.read");
const working = (institutionId: string, worldRef: string) => ({
  institution: { institutionId, title: "Institute", status: "active", worldRef, revision: 1, digest: "d1", revisions: [] }, plan: { blockers: [], canActivate: true }, manifest: { large: true },
  cases: [{ caseId: "case-1", revision: 1, status: "done", reason: "", facts: { question: "a, \"b\"" }, text: "t", openedAt: "2026-12-26T10:00:00Z", ready: false, steps: [
    { interaction: "draft-finding", role: "Analyst", participant: "Ada", substrate: "expert", status: "done", startedAt: null, endedAt: "2026-12-26T10:05:00Z", assignmentId: "as-1", output: "o", verdict: null, tokens: 5, note: "", answers: [] },
    { interaction: "review-finding", role: "Skeptic", participant: "Bo", substrate: "expert", status: "done", startedAt: null, endedAt: "2026-12-26T10:09:00Z", assignmentId: "as-2", output: "o", verdict: "holds", tokens: 5, note: "", answers: [] },
    { interaction: "publish-finding", role: "Director", participant: "Cy", substrate: "person", status: "waiting", startedAt: null, endedAt: null, assignmentId: null, output: "", verdict: null, tokens: null, note: "", answers: [] }] }],
});

async function setup() {
  const root = mkdtempSync(join(tmpdir(), "org-work-")), db = createSqliteStore(join(root, "desk.sqlite")), confirmed: { operation: string; params: Record<string, string> }[] = [];
  let allow = true, clock = 0;
  const ports: OrganizationPorts = { store: db.store, who: { tenant: "t", operator: "ana" }, now: () => new Date(Date.UTC(2026, 11, 26) + 1000 * clock++), compiler: { compile: async (sea, name) => ({ state: "compiled", ...compiled(sea, name) }) }, confirm: async (operation, params) => { confirmed.push({ operation, params }); return allow ? null : { message: "Waiting for you: confirm at your terminal." }; } };
  const make = async (title: string, namespace: string) => {
    const o = await changeOrganization(ports, { op: "create", title, namespace, origin: "designed", synthetic: true, documents: [{ id: "CHARTER", title: "CHARTER.md", text: CHARTER }] });
    if (o.draft.compiled.state !== "compiled") throw new Error("the stand-in always compiles");
    return changeOrganization(ports, { op: "approve", id: o.id, expected_rev: o.rev, world_ref: o.draft.compiled.institution.world_ref });
  };
  return { ports, make, confirmed, deny: () => { allow = false; }, clean: () => { db.close(); rmSync(root, { recursive: true, force: true }); } };
}
const holder = (role: string, participant: string) => ({ role, substrate: "expert", participant, instructions: "", reason: "" });

describe("an approved organization at work", () => {
  test("only the approved model is handed over, and only institutions of this organization are shown", async () => {
    const s = await setup();
    try {
      const o = await s.make("Institute", "institute"), other = await s.make("Plant", "plant"), mine = o.approved!.institution.world_ref, theirs = other.approved!.institution.world_ref;
      const w = workbench((a) => (a.capability === "institution.list" ? { institutions: [{ institutionId: "i-1", worldRef: mine }, { institutionId: "i-2", worldRef: theirs }] } : a.capability === "institution.read" ? working("i-1", mine) : {}));
      const said = (await changeWork(s.ports, w.access, { op: "propose", id: o.id, bindings: [holder("Analyst", "Ada")] })) as { work: Awaited<ReturnType<typeof readWork>> };
      expect((w.asked[0]!.input.manifest as Institution).world_ref).toBe(mine);
      expect(said.work.institutions.map((i) => i.institution.institutionId)).toEqual(["i-1"]);
      expect(w.asked.filter((a) => a.capability === "institution.read").map((a) => a.input.institutionId)).toEqual(["i-1"]);
      for (const body of [{ op: "retire" }, { op: "activate", digest: "d1" }, { op: "open", text: "x", facts: {}, done_when: [] }, { op: "decide", case: "c", step: "draft-finding", decision: "done", note: "" }])
        await expect(changeWork(s.ports, w.access, { id: o.id, institution: "i-2", ...body })).rejects.toThrow(/no such working copy/);
      expect(wrote(w.asked)).toEqual(["institution.propose"]);
    } finally { s.clean(); }
  });

  test("starting waits for the person, and names exactly the holders they saw", async () => {
    const s = await setup();
    try {
      const o = await s.make("Institute", "institute"), mine = o.approved!.institution.world_ref;
      const w = workbench((a) => (a.capability === "institution.list" ? { institutions: [{ institutionId: "i-1", worldRef: mine }] } : a.capability === "institution.read" ? working("i-1", mine) : {}));
      s.deny();
      await expect(changeWork(s.ports, w.access, { op: "activate", id: o.id, institution: "i-1", digest: "d1" })).rejects.toThrow(/Waiting for you/);
      expect(s.confirmed.at(-1)).toEqual({ operation: "horizon.organization.activate", params: { organization: o.id, institution: "i-1", holders: "d1" } });
      expect(wrote(w.asked)).toEqual([]);
    } finally { s.clean(); }
  });

  test("a working copy of an earlier version can be seen but not started", async () => {
    const s = await setup();
    try {
      let o = await s.make("Institute", "institute");
      const first = o.approved!.institution.world_ref;
      o = await changeOrganization(s.ports, { op: "branch", id: o.id, expected_rev: o.rev, title: "Person drafts", why: "", edits: [{ do: "after", step: "publish-finding", after: ["draft-finding"] }] });
      o = await changeOrganization(s.ports, { op: "adopt", id: o.id, expected_rev: o.rev, branch: o.branches[0]!.id, world_ref: o.branches[0]!.institution.world_ref });
      expect(o.approved!.institution.world_ref).not.toBe(first);
      const w = workbench((a) => (a.capability === "institution.list" ? { institutions: [{ institutionId: "i-1", worldRef: first }] } : a.capability === "institution.read" ? working("i-1", first) : {}));
      expect((await readWork(s.ports, w.access, o.id)).institutions[0]!.current).toBe(false);
      await expect(changeWork(s.ports, w.access, { op: "activate", id: o.id, institution: "i-1", digest: "d1" })).rejects.toThrow(/changed after this was set up/);
      expect(wrote(w.asked)).toEqual([]);
    } finally { s.clean(); }
  });

  test("each version is kept whole, and a working copy shows the model it was made from", async () => {
    const s = await setup();
    try {
      let o = await s.make("Institute", "institute");
      const first = o.approved!;
      o = await changeOrganization(s.ports, { op: "branch", id: o.id, expected_rev: o.rev, title: "Person drafts", why: "", edits: [{ do: "after", step: "publish-finding", after: ["draft-finding"] }] });
      o = await changeOrganization(s.ports, { op: "adopt", id: o.id, expected_rev: o.rev, branch: o.branches[0]!.id, world_ref: o.branches[0]!.institution.world_ref });
      expect(o.earlier[0]).toEqual({ ...first, world_ref: first.institution.world_ref });
      const w = workbench((a) => (a.capability === "institution.list" ? { institutions: [{ institutionId: "i-1", worldRef: first.institution.world_ref }] } : working("i-1", first.institution.world_ref)));
      expect((await readWork(s.ports, w.access, o.id)).institutions[0]!.model).toEqual(first.institution);
    } finally { s.clean(); }
  });

  test("records keep steps the model no longer has, and facts of several lines", () => {
    const work = working("i-1", "w") as unknown as WorkingInstitution, done = work.cases[0]!.steps[0]!;
    const text = recordsOf({ ...work, cases: [{ ...work.cases[0]!, facts: { note: "high\npriority" }, steps: [{ ...done, interaction: "retired-step" }] }] });
    const read = readEvents(text, "workbench");
    expect(read.refused).toEqual([]);
    expect(read.events.map((e) => e.operation)).toEqual(["retired-step"]);
    expect(read.facts.get("case-1")).toEqual({ note: "high\npriority" });
  });

  test("what was done comes back as records beside the model, and only what was done", async () => {
    const s = await setup();
    try {
      const o = await s.make("Institute", "institute"), mine = o.approved!.institution.world_ref;
      const w = workbench((a) => (a.capability === "institution.list" ? { institutions: [{ institutionId: "i-1", worldRef: mine }] } : working("i-1", mine)));
      const said = (await changeWork(s.ports, w.access, { op: "records", id: o.id, institution: "i-1", expected_rev: o.rev })) as { organization: OrganizationView };
      expect(said.organization.approved).toEqual(o.approved);
      const seen = said.organization.observed!;
      expect([seen.systems, seen.events, seen.cases]).toEqual([["workbench"], 2, 1]);
      expect(seen.steps.filter((x) => x.seen > 0).map((x) => x.id)).toEqual(["draft-finding", "review-finding"]);
    } finally { s.clean(); }
  });

  test("a refusal is shown in Workbench's words; any other failure is never copied", async () => {
    const s = await setup();
    try {
      const o = await s.make("Institute", "institute"), ask = (message: string) => changeWork(s.ports, workbench(() => { throw new Error(message); }).access, { op: "propose", id: o.id, bindings: [holder("Analyst", "Ada")] });
      await expect(ask('invocation of institution.propose failed: {"kind":"failed","message":"Ada cannot both do draft-finding and review it","name":"Error"}')).rejects.toThrow("Ada cannot both do draft-finding and review it. Nothing was changed.");
      const quiet = await ask("connect http://127.0.0.1/?token=SECRET failed").then(() => "", (e: Error) => e.message);
      expect(quiet).not.toBe(""); expect(quiet).not.toContain("SECRET");
      expect(refusalIn(new Error('invocation of institution.propose failed: {"kind":"denied","message":"SECRET"}'))).toBeNull();
      const off = { kind: "not_connected", why: "missing", words: "Workbench is not connected." } as unknown as Access;
      expect(await readWork(s.ports, off, o.id)).toEqual({ connected: false, words: "Workbench is not connected.", institutions: [] });
      await expect(changeWork(s.ports, off, { op: "retire", id: o.id, institution: "i-1" })).rejects.toThrow("Workbench is not connected.");
    } finally { s.clean(); }
  });

  test("nothing is put to work before a person approved it", async () => {
    const s = await setup();
    try {
      const o = await changeOrganization(s.ports, { op: "create", title: "Draft", namespace: "draft", origin: "designed", synthetic: true, documents: [{ id: "CHARTER", title: "CHARTER.md", text: CHARTER }] }), w = workbench(() => ({}));
      await expect(changeWork(s.ports, w.access, { op: "propose", id: o.id, bindings: [holder("Analyst", "Ada")] })).rejects.toThrow(/Approve the organization first/);
      expect(w.asked).toEqual([]);
    } finally { s.clean(); }
  });
});
