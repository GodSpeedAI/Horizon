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
import { MatterChanged, answerMatter, changeWork, readAttention, readWork, recordsOf, refusalIn, runningTeams, type AttentionItem, type WorkingInstitution } from "../src/capabilities/organization-work.ts";
import { changeTogether } from "../src/capabilities/organization-direction.ts";
import { type CellsView } from "../src/capabilities/organization-cells.ts";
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
  const client = { invoke: async (capability: string, input: unknown) => { const a = { capability, input: input as Record<string, unknown> }; asked.push(a); const said = await answer(a);
    // Workbench names the model it was given and read, unless a test has it say something else.
    return capability === "institution.propose" ? { worldRef: (a.input.manifest as Institution).world_ref, modelRead: a.input.model !== undefined, ...(said as object) } : said; } };
  return { asked, access: { kind: "ready", client } as unknown as Access };
}
const wrote = (asked: readonly Asked[]) => asked.map((a) => a.capability).filter((c) => c !== "institution.list" && c !== "institution.read" && c !== "mandate.list" && c !== "cell.list");
const working = (institutionId: string, worldRef: string) => ({
  institution: { institutionId, title: "Institute", status: "active", worldRef, modelRead: true, revision: 1, digest: "d1", revisions: [] }, plan: { blockers: [], canActivate: true }, manifest: { large: true },
  cases: [{ caseId: "case-1", revision: 1, status: "done", reason: "", facts: { question: "a, \"b\"" }, text: "t", openedAt: "2026-12-26T10:00:00Z", ready: false, steps: [
    { interaction: "draft-finding", role: "Analyst", participant: "Ada", substrate: "expert", status: "done", startedAt: null, endedAt: "2026-12-26T10:05:00Z", assignmentId: "as-1", output: "o", verdict: null, tokens: 5, note: "", answers: [] },
    { interaction: "review-finding", role: "Skeptic", participant: "Bo", substrate: "expert", status: "done", startedAt: null, endedAt: "2026-12-26T10:09:00Z", assignmentId: "as-2", output: "o", verdict: "holds", tokens: 5, note: "", answers: [] },
    { interaction: "publish-finding", role: "Director", participant: "Cy", substrate: "person", status: "waiting", startedAt: null, endedAt: null, assignmentId: null, output: "", verdict: null, tokens: null, note: "", answers: [] }] }],
});

async function setup() {
  const root = mkdtempSync(join(tmpdir(), "org-work-")), db = createSqliteStore(join(root, "desk.sqlite")), confirmed: { operation: string; params: Record<string, string> }[] = [], words: string[] = [];
  let allow = true, clock = 0;
  const ports: OrganizationPorts = { store: db.store, who: { tenant: "t", operator: "ana" }, now: () => new Date(Date.UTC(2026, 11, 26) + 1000 * clock++), compiler: { compile: async (sea, name) => ({ state: "compiled", ...compiled(sea, name) }) }, confirm: async (operation, params, what) => { words.push(what); confirmed.push({ operation, params }); return allow ? null : { message: "Waiting for you: confirm at your terminal." }; } };
  const make = async (title: string, namespace: string) => {
    const o = await changeOrganization(ports, { op: "create", title, namespace, origin: "designed", synthetic: true, documents: [{ id: "CHARTER", title: "CHARTER.md", text: CHARTER }] });
    if (o.draft.compiled.state !== "compiled") throw new Error("the stand-in always compiles");
    return changeOrganization(ports, { op: "approve", id: o.id, expected_rev: o.rev, world_ref: o.draft.compiled.institution.world_ref });
  };
  return { ports, make, confirmed, words, deny: () => { allow = false; }, clean: () => { db.close(); rmSync(root, { recursive: true, force: true }); } };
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
      // TWIN-1: the very text that was approved goes along, and DomainForge reads it as the model the manifest names.
      expect(w.asked[0]!.input.model).toEqual({ file: "organization.sea", text: o.approved!.sea });
      for (const said of [{ worldRef: theirs }, { modelRead: false }, { modelRead: undefined }]) // the last is a Workbench that does not know about models
        await expect(changeWork(s.ports, workbench((a) => (a.capability === "institution.propose" ? said : {})).access, { op: "propose", id: o.id, bindings: [holder("Analyst", "Ada")] })).rejects.toThrow("did not read the model");
      expect(said.work.institutions.map((i) => i.institution.institutionId)).toEqual(["i-1"]);
      expect(w.asked.filter((a) => a.capability === "institution.read").map((a) => a.input.institutionId)).toEqual(["i-1"]);
      for (const body of [{ op: "retire" }, { op: "activate", digest: "d1" }, { op: "open", text: "x", facts: {}, done_when: [] }, { op: "decide", case: "c", step: "draft-finding", decision: "done", note: "", digest: "d1" }])
        await expect(changeWork(s.ports, w.access, { id: o.id, institution: "i-2", ...body })).rejects.toThrow(/no such working copy/);
      expect(wrote(w.asked)).toEqual(["institution.propose"]);
    } finally { s.clean(); }
  });

  test("TWIN-1: a team whose model Workbench did not read is not started", async () => {
    const s = await setup();
    try {
      const o = await s.make("Institute", "institute"), mine = o.approved!.institution.world_ref, team = working("i-1", mine);
      const w = workbench((a) => (a.capability === "institution.list" ? { institutions: [{ institutionId: "i-1", worldRef: mine }] } : a.capability === "institution.read" ? { ...team, institution: { ...team.institution, modelRead: undefined } } : {}));
      await expect(changeWork(s.ports, w.access, { op: "activate", id: o.id, institution: "i-1", digest: "d1" })).rejects.toThrow("did not read the model");
      expect(wrote(w.asked)).toEqual([]);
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

const matter = (worldRef: string, more: Partial<AttentionItem> = {}): AttentionItem => ({
  id: "step:case-1:publish-finding", kind: "step", at: "2026-12-26T10:10:00Z", title: "Publish it", asks: "publish-finding", because: "Cy holds Director", institutionId: "i-1", institution: "Institute", worldRef, mandateId: null, caseId: "case-1", step: "publish-finding",
  choices: [{ id: "done", label: "Done", then: "The case goes on" }, { id: "refused", label: "Not done", then: "The case stops here" }], standing: "observed", recommend: null, evidence: [], digest: "sha256:m1", ...more,
});

describe("what a working organization waits on a person for", () => {
  test("only matters of approved organizations are shown, and an unanswerable Workbench is said", async () => {
    const s = await setup();
    try {
      const silent = workbench(() => ({ items: [] }));
      expect(await readAttention(s.ports, () => silent.access)).toEqual({ items: [], notices: [], unasked: null });
      expect(silent.asked).toEqual([]);
      const o = await s.make("Institute", "institute"), mine = o.approved!.institution.world_ref;
      const w = workbench(() => ({ items: [matter(mine), matter("world:other", { id: "step:x", institutionId: "i-9" })] }));
      const seen = await readAttention(s.ports, () => w.access);
      expect(seen.items.map((i) => i.id)).toEqual(["step:case-1:publish-finding"]);
      expect(seen.notices).toEqual(["Workbench has 1 more matter from work this desk did not set up. Answer it there."]);
      const down = await readAttention(s.ports, () => workbench(() => { throw new Error("connect ECONNREFUSED ?token=SECRET"); }).access);
      expect(down.unasked).not.toBeNull();
      expect(down.notices[0]).toContain("could not be asked");
      expect(down.notices.join()).not.toContain("SECRET");
      const expired = await readAttention(s.ports, () => ({ kind: "not_connected", why: "expired", words: "The key ran out." }));
      expect(expired.notices[0]).toContain("The key ran out.");
      expect((await readAttention(s.ports, () => ({ kind: "not_connected", why: "not_set_up", words: "no" }))).notices).toEqual([]);
    } finally { s.clean(); }
  });

  test("HUM-3: an answer carries what was shown; a changed matter, a foreign one and a refusal send or change nothing", async () => {
    const s = await setup();
    try {
      const o = await s.make("Institute", "institute"), mine = o.approved!.institution.world_ref;
      const items = [matter(mine), matter("world:other", { id: "step:x" })];
      const w = workbench((a) => (a.capability === "institution.attention" ? { items } : {}));
      const answer = { item: items[0]!.id, choice: "done", digest: "sha256:m1", note: null };
      await answerMatter(s.ports, w.access, answer);
      expect(w.asked.at(-1)).toEqual({ capability: "institution.answer", input: { item: items[0]!.id, choice: "done", expectedDigest: "sha256:m1" } });
      const before = w.asked.filter((a) => a.capability === "institution.answer").length;
      await expect(answerMatter(s.ports, w.access, { ...answer, digest: "sha256:old" })).rejects.toBeInstanceOf(MatterChanged);
      await expect(answerMatter(s.ports, w.access, { ...answer, item: "step:x" })).rejects.toThrow(/not yours to answer here/);
      expect(w.asked.filter((a) => a.capability === "institution.answer")).toHaveLength(before);
      const refusing = workbench((a) => { if (a.capability === "institution.attention") return { items }; throw new Error('invocation of institution.answer failed: {"kind":"failed","message":"This has changed since it was shown to you. Look again; nothing was changed"}'); });
      await expect(answerMatter(s.ports, refusing.access, answer)).rejects.toBeInstanceOf(MatterChanged);
    } finally { s.clean(); }
  });
});

describe("standing responsibilities", () => {
  const duty = (mandateId: string, institutionId: string) => ({ mandateId, institutionId, status: "proposed", state: "proposed", terms: { claims: [] }, episodes: [], overlaps: [], digest: "sha256:t" });
  async function working_() {
    const s = await setup(), o = await s.make("Institute", "institute"), mine = o.approved!.institution.world_ref;
    const w = workbench((a) => (a.capability === "institution.list" ? { institutions: [{ institutionId: "i-1", worldRef: mine, title: "Institute", status: "active" }, { institutionId: "i-2", worldRef: "world:other", title: "Theirs", status: "active" }] } : a.capability === "institution.read" ? working("i-1", mine) : a.capability === "mandate.list" ? { mandates: [duty("m-1", "i-1"), duty("m-9", "i-2")], resources: [{ resource: "reviewers", amount: 2, why: "Two people", used: 1 }] } : {}));
    return { s, o, w };
  }
  const terms = { title: "Watch", direction: "Look at new findings", serves: { kind: "step" as const, name: "draft-finding" }, owner: "Analyst", watches: [{ kind: "repository" as const, everyMinutes: 30 }], done_when: ["A finding is written"], limits: { open: 1, perDay: 5, tokens: 200000 }, claims: [], priority: 0, ends: "2027-03-01T23:59:00Z", workspace: "ws-1", start_now: false };

  test("only this organization's are listed, and proposing sends Workbench's own terms", async () => {
    const { s, o, w } = await working_();
    try {
      const view = await readWork(s.ports, w.access, o.id);
      expect(view.duties!.map((d) => d.mandateId)).toEqual(["m-1"]);
      expect(view.teams).toEqual([{ id: "i-1", title: "Institute", standing: "inferred" }]);
      await changeWork(s.ports, w.access, { op: "duty", id: o.id, institution: "i-1", terms });
      expect(w.asked.find((a) => a.capability === "mandate.propose")!.input).toEqual({
        institutionId: "i-1",
        title: "Watch",
        direction: "Look at new findings",
        serves: terms.serves,
        owner: "Analyst",
        watches: terms.watches,
        doneWhen: terms.done_when,
        facts: {},
        workspaceId: "ws-1",
        startNow: false,
        limits: { ...terms.limits, payment: 0 },
        intervene: "risk = high",
        endWhen: "settled >= 1000",
        evidence: "evidence_recorded = true",
        failuresBeforePause: 2,
        claims: [],
        priority: 0,
        expiresAt: "2027-03-01T23:59:00.000Z",
      });
    } finally { s.clean(); }
  });

  test("proposing forwards explicit payment, intervene, endWhen, and evidence rules and preserves them on edit", async () => {
    const { s, o, w } = await working_();
    try {
      await changeWork(s.ports, w.access, {
        op: "duty",
        id: o.id,
        institution: "i-1",
        terms: { ...terms, limits: { ...terms.limits, payment: 50 }, intervene: "cost > 10", endWhen: "settled >= 5", evidence: "digest_verified = true" },
      });
      const first = w.asked.find((a) => a.capability === "mandate.propose")!.input as Record<string, unknown>;
      expect(first.limits).toEqual({ ...terms.limits, payment: 50 });
      expect(first.intervene).toBe("cost > 10");
      expect(first.endWhen).toBe("settled >= 5");
      expect(first.evidence).toBe("digest_verified = true");
    } finally { s.clean(); }
  });

  test("a person may let its Experts look at earlier cases, and take that back", async () => {
    const { s, o, w } = await working_();
    try {
      for (const may_look of [true, false]) await changeWork(s.ports, w.access, { op: "duty", id: o.id, institution: "i-1", terms: { ...terms, may_look } });
      expect(w.asked.filter((a) => a.capability === "mandate.propose").map((a) => (a.input as { allows?: string[] }).allows)).toEqual([["organization.overview"], undefined]);
    } finally { s.clean(); }
  });

  test("starting and allowing more wait for the person; what is not this copy's is refused", async () => {
    const { s, o, w } = await working_();
    try {
      const writes = () => w.asked.map((a) => a.capability).filter((c) => /^(mandate\.(propose|activate|manage)|resource\.set|institution\.(rebind|propose))$/.test(c));
      for (const body of [{ op: "start_duty", duty: "m-9", digest: "sha256:t", alongside: false }, { op: "manage_duty", duty: "m-9", action: "end" }])
        await expect(changeWork(s.ports, w.access, { id: o.id, institution: "i-1", ...body })).rejects.toThrow(/no such standing responsibility/);
      await expect(changeWork(s.ports, w.access, { op: "manage_duty", id: o.id, institution: "i-2", duty: "m-9", action: "end" })).rejects.toThrow(/no such working copy/);
      await expect(changeWork(s.ports, w.access, { op: "rebind", id: o.id, institution: "i-1", expected_revision: 1, binding: { role: "Analyst", substrate: "institution", participant: "i-2", instructions: "", reason: "" } })).rejects.toThrow(/running teams/);
      s.deny();
      await expect(changeWork(s.ports, w.access, { op: "start_duty", id: o.id, institution: "i-1", duty: "m-1", digest: "sha256:t", alongside: false })).rejects.toThrow(/Waiting for you/);
      expect(s.confirmed.at(-1)).toEqual({ operation: "horizon.organization.duty", params: { organization: o.id, institution: "i-1", duty: "m-1", digest: "sha256:t", alongside: "false" } });
      await expect(changeWork(s.ports, w.access, { op: "resource", id: o.id, institution: "i-1", resource: "reviewers", amount: 3, why: "More" })).rejects.toThrow(/Waiting for you/);
      expect(writes()).toEqual([]);
      await changeWork(s.ports, w.access, { op: "resource", id: o.id, institution: "i-1", resource: "reviewers", amount: 1, why: "Fewer" });
      expect(writes()).toEqual(["resource.set"]);
    } finally { s.clean(); }
  });
});

describe("teams on other machines, and all teams at once", () => {
  const host = { participant: "cell:cell_b", cellId: "cell_b", name: "The plant", institution: "Supplier", url: "https://plant.example", expiresAt: "2027-01-01T00:00:00Z", status: "active" };
  const bench = (worlds: readonly string[], hosts: readonly object[] = [host]) => workbench((a) => {
    if (a.capability === "institution.list") return { institutions: worlds.map((worldRef, n) => ({ institutionId: `i-${n + 1}`, title: "Institute", worldRef, status: "active" })) };
    if (a.capability === "institution.read") return working("i-1", worlds[0]!);
    if (a.capability === "mandate.list") return { mandates: [], resources: [] };
    if (a.capability === "cell.list") return { mayAskUs: [], weMayAsk: hosts };
    return a.capability === "cell.invite" ? { id: "g-1", code: "the-code" } : {};
  });
  // TWIN-3: what Workbench says about how each fact is known is served on, and what it does not say is never taken as seen.
  test("how each team, permission and host is known is carried through, again after a decision; unsaid is worked out, never seen", async () => {
    const s = await setup();
    try {
      const o = await s.make("Institute", "institute"), world = o.approved!.institution.world_ref;
      const guest = { id: "g-1", name: "The shop", cellId: "c", institutionId: "i-1", limits: { open: 1, perDay: 5 }, expiresAt: host.expiresAt, status: "active", openedToday: 0 };
      const said = (tags: boolean) => workbench((a) => {
        if (a.capability === "institution.list") return { institutions: [{ institutionId: "i-1", title: "Institute", worldRef: world, status: "active", ...(tags ? { standing: "declared" } : {}) }] };
        if (a.capability === "cell.list") return { mayAskUs: [{ ...guest, ...(tags ? { standing: "declared", openedStanding: "observed" } : {}) }], weMayAsk: [{ ...host, ...(tags ? { standing: "inferred" } : {}) }] };
        return {};
      });
      for (const tags of [true, false, true]) {
        const w = said(tags), { cells } = (await changeTogether(s.ports, w.access, { op: "withdraw", cell: "g-1" })) as { cells: CellsView };
        expect(cells.teams.map((t) => t.standing)).toEqual([tags ? "declared" : "inferred"]);
        expect(cells.guests.map((g) => [g.standing, g.openedStanding])).toEqual([tags ? ["declared", "observed"] : ["inferred", "inferred"]]);
        expect(cells.hosts.map((h) => h.standing)).toEqual(["inferred"]);
        expect((await runningTeams(s.ports, w.access as never)).map((t) => t.standing)).toEqual(tags ? ["declared", "inferred"] : ["inferred", "inferred"]);
      }
    } finally { s.clean(); }
  });
  const invite = { op: "invite", team: "i-1", name: "The shop", url: "https://here.example", folder: "w-1", open: 1, per_day: 5, days: 30 };
  test("an invitation is for one's own running team and waits for the code; without it nothing is sent", async () => {
    const s = await setup();
    try {
      const o = await s.make("Institute", "institute"), w = bench([o.approved!.institution.world_ref, "world:else@sha256:0"]);
      await expect(changeTogether(s.ports, w.access, { ...invite, team: "i-2" })).rejects.toThrow("Choose one of your running teams");
      const got = (await changeTogether(s.ports, w.access, invite)) as { code: string; cells: CellsView };
      expect(s.words.at(-1)).toMatch(/^Invite "The shop" .*to send work to your team "Institute"/);
      expect(s.words.at(-1)).not.toContain("i-1");
      expect(got.code).toBe("the-code");
      expect(got.cells.teams).toEqual([{ id: "i-1", title: "Institute", standing: "inferred" }]);
      expect(s.confirmed.at(-1)).toMatchObject({ operation: "horizon.organization.invite", params: { institution: "i-1", name: "The shop", open: "1", per_day: "5" } });
      expect(w.asked.find((a) => a.capability === "cell.invite")!.input).toMatchObject({ institutionId: "i-1", workspaceId: "w-1", limits: { open: 1, perDay: 5 } });
      s.deny();
      const before = w.asked.filter((a) => a.capability === "cell.invite").length;
      await expect(changeTogether(s.ports, w.access, invite)).rejects.toThrow("confirm at your terminal");
      expect(w.asked.filter((a) => a.capability === "cell.invite").length).toBe(before);
    } finally { s.clean(); }
  });
  test("a team on another machine can hold a role while it lets us ask, and not after", async () => {
    const s = await setup();
    try {
      const o = await s.make("Institute", "institute"), world = o.approved!.institution.world_ref, bindings = [{ ...holder("Analyst", "cell:cell_b"), substrate: "institution" }];
      await changeWork(s.ports, bench([world]).access, { op: "propose", id: o.id, bindings });
      for (const hosts of [[], [{ ...host, status: "withdrawn" }]]) {
        const w = bench([world], hosts);
        await expect(changeWork(s.ports, w.access, { op: "propose", id: o.id, bindings })).rejects.toThrow("Choose another of your running teams");
        expect(wrote(w.asked)).toEqual([]);
      }
    } finally { s.clean(); }
  });
  test("a simpler way is looked for in the cases Workbench has, not in any the page sends", async () => {
    const s = await setup();
    try {
      const o = await s.make("Institute", "institute"), w = bench([o.approved!.institution.world_ref]);
      await expect(changeWork(s.ports, w.access, { op: "improve", id: o.id, institution: "i-1", expected_rev: o.rev, cases: [] })).rejects.toThrow("could not be read");
      const got = (await changeWork(s.ports, w.access, { op: "improve", id: o.id, institution: "i-1", expected_rev: o.rev })) as { organization: OrganizationView };
      expect(got.organization.improvements?.at(-1)).toMatchObject({ plan: null, branch: null });
    } finally { s.clean(); }
  });
  test("person bindings forward optional actorId on propose and rebind, omit blanks, and refuse actorId on non-person roles", async () => {
    const s = await setup();
    try {
      const o = await s.make("Institute", "institute"), world = o.approved!.institution.world_ref;
      const w = bench([world]);
      await changeWork(s.ports, w.access, {
        op: "propose",
        id: o.id,
        bindings: [
          { role: "Analyst", substrate: "person", participant: "Sam", actorId: "operator", instructions: "", reason: "" },
          { role: "Skeptic", substrate: "person", participant: "Alex", actorId: "   ", instructions: "", reason: "" },
        ],
      });
      const proposed = w.asked.find((a) => a.capability === "institution.propose")!.input.bindings as Record<string, unknown>[];
      expect(proposed[0]).toMatchObject({ role: "Analyst", substrate: "person", participant: "Sam", actorId: "operator" });
      expect("actorId" in proposed[1]!).toBe(false);

      await changeWork(s.ports, w.access, {
        op: "rebind",
        id: o.id,
        institution: "i-1",
        expected_revision: 1,
        binding: { role: "Analyst", substrate: "person", participant: "Sam", actorId: "operator", instructions: "", reason: "Bind actor" },
      });
      const rebound = w.asked.find((a) => a.capability === "institution.rebind")!.input.binding as Record<string, unknown>;
      expect(rebound).toMatchObject({ role: "Analyst", substrate: "person", participant: "Sam", actorId: "operator" });

      for (const substrate of ["expert", "program", "institution"] as const) {
        const bad = bench([world]);
        await expect(changeWork(s.ports, bad.access, {
          op: "propose",
          id: o.id,
          bindings: [{ role: "Analyst", substrate, participant: substrate === "institution" ? "cell:cell_b" : "x", actorId: "operator", instructions: "", reason: "" }],
        })).rejects.toThrow("Only a person role");
        expect(wrote(bad.asked)).toEqual([]);
      }
    } finally { s.clean(); }
  });
});

describe("what a person is asked to confirm", () => {
  const plain = (words: readonly string[]) => {
    for (const w of words) {
      expect(w).not.toContain('{"');
      expect(w).not.toContain("horizon.organization");
      expect(w).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/);
      expect(w).not.toMatch(/sha256:[0-9a-f]{20}/);
    }
  };

  test("says the action and the names of what it changes: approving, adopting, and putting to work", async () => {
    const s = await setup();
    try {
      let o = await s.make("Institute", "institute");
      expect(s.words.at(-1)).toMatch(/^Approve version 1 of the organization "Institute"/);
      o = await changeOrganization(s.ports, { op: "branch", id: o.id, expected_rev: o.rev, title: "Person drafts", why: "", edits: [{ do: "after", step: "publish-finding", after: ["draft-finding"] }] });
      o = await changeOrganization(s.ports, { op: "adopt", id: o.id, expected_rev: o.rev, branch: o.branches[0]!.id, world_ref: o.branches[0]!.institution.world_ref });
      expect(s.words.at(-1)).toMatch(/^Adopt "Person drafts" as version 2 of the organization "Institute"/);
      const mine = o.approved!.institution.world_ref;
      const duty = { mandateId: "m-1", institutionId: "i-1", status: "proposed", state: "proposed", terms: { title: "Watch findings", direction: "Look at new findings", claims: [] }, episodes: [], overlaps: [], digest: "sha256:t" };
      const w = workbench((a) => (a.capability === "institution.list" ? { institutions: [{ institutionId: "i-1", worldRef: mine, title: "Institute", status: "active" }] } : a.capability === "institution.read" ? working("i-1", mine) : a.capability === "mandate.list" ? { mandates: [duty], resources: [{ resource: "reviewers", amount: 2, why: "Two people", used: 1 }] } : {}));
      const at = { id: o.id, institution: "i-1" };
      const ask = async (body: Record<string, unknown>) => { await changeWork(s.ports, w.access, { ...at, ...body }); return s.words.at(-1)!; };
      expect(await ask({ op: "activate", digest: "d1" })).toMatch(/^Start "Institute" at work/);
      expect(await ask({ op: "resource", resource: "reviewers", amount: 5, why: "busier" })).toMatch(/^Allow 5 of "reviewers" instead of 2 for the organization "Institute"/);
      expect(await ask({ op: "start_duty", duty: "m-1", digest: "sha256:t", alongside: false })).toMatch(/^Start the standing responsibility "Watch findings" of "Institute"/);
      expect(await ask({ op: "manage_duty", duty: "m-1", action: "resume" })).toMatch(/^Let the standing responsibility "Watch findings" of "Institute" go on/);
      expect(await ask({ op: "open", text: "Why is the sky blue?", facts: { risk: "low" }, done_when: ["An answer is written"] })).toMatch(/^Open new work in "Institute": "Why is the sky blue\?".*risk: low.*An answer is written/);
      expect(await ask({ op: "decide", case: "case-1", step: "publish-finding", decision: "done", note: "Read it", digest: "d1" })).toMatch(/^Answer "done" for the step "publish finding" of "t" in "Institute".*Read it/);
      expect(await ask({ op: "advance", case: "case-1", facts: { risk: "high" } })).toMatch(/^Move "t" on in "Institute".*risk: high/);
      expect(await ask({ op: "rebind", expected_revision: 1, binding: holder("Analyst", "Bea") })).toMatch(/^Give the role "Analyst" in "Institute" to Bea/);
      plain(s.words);
    } finally { s.clean(); }
  });
});

// JRN-F: what another team's Expert proposed in a finished case reaches the fixed test, read from Workbench and not from the page.
describe("a proposal made by an Expert is the change that is judged", () => {
  test("it is taken from the named case with its author; a case without one, or another person's team, is refused", async () => {
    const s = await setup();
    try {
      const o = await s.make("Institute", "institute"), other = await s.make("Plant", "plant"), mine = o.approved!.institution.world_ref, theirs = other.approved!.institution.world_ref;
      const said = (output: string) => { const w = working("i-2", theirs); return { ...w, cases: w.cases.map((c) => ({ ...c, steps: c.steps.map((x) => (x.interaction === "draft-finding" ? { ...x, participant: "Iris", output } : x)) })) }; };
      let output = "The review is never refused for small items.\nProposal: ask review-finding only when size > 5", world = theirs;
      const w = workbench((a) => (a.capability === "institution.list" ? { institutions: [{ institutionId: "i-1", worldRef: mine }, { institutionId: "i-2", worldRef: world }] }
        : a.capability === "institution.read" ? (a.input.institutionId === "i-1" ? working("i-1", mine) : { ...said(output), institution: { ...said(output).institution, worldRef: world } }) : { mandates: [], resources: [], items: [] }));
      const improve = (rev: number) => changeWork(s.ports, w.access, { op: "improve", id: o.id, institution: "i-1", expected_rev: rev, from: { institution: "i-2", case: "case-1" } });
      const judged = (await improve(o.rev)) as { organization: OrganizationView };
      expect(judged.organization.improvements![0]!.words).toContain("Iris proposed: ask");
      expect(judged.organization.branches[0]!.edits).toEqual([{ do: "set", step: "review-finding", field: "when", value: "size > 5" }]);
      // One past case is no evidence either way.
      expect(judged.organization.improvements![0]!.verdict).toBe("cannot tell");
      output = "Nothing to change.";
      await expect(improve(judged.organization.rev)).rejects.toThrow(/proposed no change/);
      world = "world:stranger@sha256:1";
      await expect(improve(judged.organization.rev)).rejects.toThrow(/not one of your teams/);
      await expect(changeWork(s.ports, w.access, { op: "improve", id: o.id, institution: "i-1", expected_rev: judged.organization.rev, proposal: { step: "review-finding", when: "size > 5", proposed_by: "Ada" } })).rejects.toThrow(/could not be read/);
    } finally { s.clean(); }
  });
});
