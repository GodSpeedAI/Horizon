/**
 * The whole path with the real DomainForge: documents, questions, rulings, approval, records, alternatives, simulation.
 * It needs a DomainForge with the institution projection. Without one it is skipped and says so; it never passes instead.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSqliteStore } from "./support/organization-store.ts";
import { domainforgeCompiler, resolveDomainforgeBin } from "../src/adapters/domainforge-cli.ts";
import { changeOrganization, listOrganizations, readOrganization, type OrganizationPorts, type OrganizationView } from "../src/capabilities/organization.ts";
import { firstScenario, withAssumptions } from "../src/ui/desk/organization/scenario.ts";

setDefaultTimeout(30_000); // Every change starts the real compiler.
export const DOMAINFORGE = resolveDomainforgeBin();
export const HAS_PROJECTION = spawnSync(DOMAINFORGE, ["project", "--help"], { encoding: "utf8" }).stdout?.includes("institution") ?? false;
if (!HAS_PROJECTION) console.warn("[organization] NOT RUN: this DomainForge has no institution projection. Set HORIZON_DOMAINFORGE_BIN.");

const PLANT = join(import.meta.dir, "../examples/organizations/plant");
const documents = readdirSync(join(PLANT, "documents")).sort().map((f) => ({ id: f.replace(/\.md$/, ""), title: f, text: readFileSync(join(PLANT, "documents", f), "utf8") }));
const ANSWERS: Record<string, string> = { "contradiction:investigate-root-cause.role": "Process Engineer", "contradiction:execute-approved-disposition.limit": "Within 2 days", "nobody:verify-corrective-action": "Quality Inspector", "nobody:label-held-material": "It is not done here" };

const setup = (operator = "ana", root = mkdtempSync(join(tmpdir(), "org-"))) => {
  const confirmed: string[] = []; let allow = true, clock = 0;
  const store = createSqliteStore(join(root, "desk.sqlite"));
  const ports: OrganizationPorts = { store: store.store, who: { tenant: "plant", operator }, now: () => new Date(Date.UTC(2026, 11, 26) + 1000 * clock++), compiler: domainforgeCompiler(DOMAINFORGE), confirm: async (operation) => { confirmed.push(operation); return allow ? null : { message: "Waiting for you: confirm at your terminal." }; } };
  return { ports, confirmed, root, deny: () => { allow = false; }, close: () => { store.close(); }, clean: () => { store.close(); rmSync(root, { recursive: true, force: true }); } };
};
const create = (ports: OrganizationPorts) => changeOrganization(ports, { op: "create", title: "Millbrook", namespace: "millbrook-quality", origin: "existing", synthetic: true, documents });
const change = (ports: OrganizationPorts, o: OrganizationView, body: Record<string, unknown>) => changeOrganization(ports, { id: o.id, expected_rev: o.rev, ...body });
async function approved(ports: OrganizationPorts): Promise<OrganizationView> {
  let o = await create(ports);
  for (const [question, option] of Object.entries(ANSWERS)) o = await change(ports, o, { op: "rule", question, option });
  if (o.draft.compiled.state !== "compiled") throw new Error(JSON.stringify(o.draft.compiled));
  return change(ports, o, { op: "approve", world_ref: o.draft.compiled.institution.world_ref });
}

describe.skipIf(!HAS_PROJECTION)("an organization from documents to a tried alternative", () => {
  test("contradictions stop approval until a person settles them; approval waits for that person", async () => {
    const s = setup();
    try {
      let o = await create(s.ports);
      expect(o.draft.state).toBe("open");
      const world = (o.draft.compiled as { institution: { world_ref: string } }).institution.world_ref;
      await expect(change(s.ports, o, { op: "approve", world_ref: world })).rejects.toThrow(/Not yet: .*disagree/);
      await expect(change(s.ports, o, { op: "branch", title: "x", why: "", edits: [{ do: "remove", step: "close-case" }] })).rejects.toThrow(/Approve the organization first/);
      for (const [question, option] of Object.entries(ANSWERS)) o = await change(s.ports, o, { op: "rule", question, option });
      expect(o.draft.state).toBe("ready");
      const now = (o.draft.compiled as { institution: { world_ref: string } }).institution.world_ref;
      await expect(change(s.ports, o, { op: "approve", world_ref: world })).rejects.toThrow(/changed since you looked/);
      s.deny();
      await expect(change(s.ports, o, { op: "approve", world_ref: now })).rejects.toThrow(/Waiting for you/);
      expect((await readOrganization(s.ports, o.id)).approved).toBeNull();
    } finally { s.clean(); }
  });

  test("records show where practice departs, and never change the approved model", async () => {
    const s = setup();
    try {
      const before = await approved(s.ports), o = await change(s.ports, before, { op: "observe", system: "erp", text: readFileSync(join(PLANT, "events/2026-q3.csv"), "utf8") });
      const found = Object.fromEntries(o.observed!.findings.map((f) => [`${f.kind} ${f.about}`, f.cases]));
      // Planted when the history was made: a phone call nobody wrote down, two missing approvals, one person on both sides.
      expect(found["undocumented phone-the-customer"]).toHaveLength(8);
      expect(found["not-recorded approve-disposition"]).toEqual(["NCR-1006", "NCR-1018"]);
      expect(found["both-sides QualityEngineer and QualityInspector"]).toEqual(expect.arrayContaining(["NCR-1007", "NCR-1015"]));
      expect(found["other-role investigate-root-cause"]).toHaveLength(4);
      expect(found["unfinished case"]).toHaveLength(4);
      expect(o.observed!.without_meaning).toBe(8);
      expect(o.approved).toEqual(before.approved);
    } finally { s.clean(); }
  });

  test("an alternative is compared on the same cases, adopted by a person, and kept apart from the version before", async () => {
    const s = setup();
    try {
      let o = await approved(s.ports);
      const first = o.approved!.institution.world_ref;
      o = await change(s.ports, o, { op: "branch", title: "Investigate at once", why: "Shorter", edits: [{ do: "after", step: "investigate-root-cause", after: ["inspect-reported-material"] }] });
      o = await change(s.ports, o, { op: "branch", title: "No approval", why: "", edits: [{ do: "remove", step: "approve-disposition" }] });
      const [parallel, unchecked] = o.branches;
      expect(parallel!.institution.world_ref).not.toBe(first);
      expect(parallel!.differences.map((d) => d.about)).toEqual(["investigate-root-cause"]);
      // Today low-risk decisions go unchecked; without the approval every decision does.
      expect(o.structure!.findings.find((f) => f.code === "UNCHECKED_DECISION")!.facts).toEqual({ risk: "anything else" });
      expect(unchecked!.structure.findings.find((f) => f.code === "UNCHECKED_DECISION")!.facts).toEqual({});
      const scenario = withAssumptions(firstScenario(o.approved!.institution, o.branches.map((b) => b.institution)));
      o = await change(s.ports, o, { op: "try", scenario, branches: o.branches.map((b) => b.id) });
      const [base, a, b] = o.trials[0]!.results;
      expect(base!.outcome.evidence_class).toBe("simulated");
      expect(a!.against_approved!.find((c) => c.measure === "resolution_minutes")!.verdict).toBe("better");
      expect(b!.against_approved!.find((c) => c.measure === "wrong_released")!.verdict).toBe("worse");
      o = await change(s.ports, o, { op: "adopt", branch: parallel!.id, world_ref: parallel!.institution.world_ref });
      expect(o.approved!.version).toBe(2);
      expect(o.earlier.map((e) => e.world_ref)).toEqual([first]);
      expect(o.branches[0]!.stale).toBe(true);
      await expect(change(s.ports, o, { op: "adopt", branch: unchecked!.id, world_ref: unchecked!.institution.world_ref })).rejects.toThrow(/changed after this alternative was drawn/);
    } finally { s.clean(); }
  });

  test("someone else cannot see it, an old screen cannot overwrite it, and it survives a restart", async () => {
    const s = setup();
    try {
      const o = await create(s.ports), other = { ...s.ports, who: { tenant: "plant", operator: "ben" } };
      expect(await listOrganizations(other)).toEqual([]);
      await expect(readOrganization(other, o.id)).rejects.toThrow(/could not be found/);
      await expect(changeOrganization(other, { op: "drop", id: o.id, expected_rev: 1, branch: "x" })).rejects.toThrow(/could not be found/);
      const q = "contradiction:investigate-root-cause.role";
      await change(s.ports, o, { op: "rule", question: q, option: "Process Engineer" });
      await expect(change(s.ports, o, { op: "rule", question: q, option: "Quality Engineer" })).rejects.toThrow(/another screen/);
      s.close();
      const again = setup("ana", s.root);
      expect((await readOrganization(again.ports, o.id)).questions.find((x) => x.id === q)!.ruled!.option).toBe("Process Engineer");
      again.close();
    } finally { rmSync(s.root, { recursive: true, force: true }); }
  });

  test("an agent's reading counts only as far as its quotes are real", async () => {
    const s = setup();
    try {
      const o = await create(s.ports), one = (quote: string) => ({ units: [], roles: [{ name: "Line Operator", unit: null, cites: [] }], rules: [], measures: [], steps: [{ id: "report-it", role: "Line Operator", does: "report it", result: "Report", kind: "intake", after: [], reviews: null, when: null, requires_person: false, within_minutes: null, evidence: null, assumed: null, cites: [{ clause: "SOP-QA-07#2.1", quote }] }] });
      await expect(change(s.ports, o, { op: "reading", reader: "agent", reading: one("The operator may do as he likes") })).rejects.toThrow(/None of the quotes/);
      await expect(change(s.ports, o, { op: "reading", reader: "agent", reading: { ...one("x"), policy: "evil" } })).rejects.toThrow(/could not be read/);
      const good = await change(s.ports, o, { op: "reading", reader: "agent", reading: one("The Line Operator shall report nonconforming material") });
      expect((good.draft.compiled as unknown as { institution: { interactions: { basis: string }[] } }).institution.interactions[0]!.basis).toBe("declared");
    } finally { s.clean(); }
  });
});

test("without DomainForge nothing is called checked", async () => {
  const s = setup();
  try {
    const o = await create({ ...s.ports, compiler: domainforgeCompiler("/nonexistent/domainforge") });
    expect(o.draft).toMatchObject({ state: "open", compiled: { state: "unavailable" } });
    await expect(changeOrganization({ ...s.ports, compiler: domainforgeCompiler("/nonexistent/domainforge") }, { op: "approve", id: o.id, expected_rev: o.rev, world_ref: "x" })).rejects.toThrow(/not installed/);
  } finally { s.clean(); }
});

test("VER-1-12: resolveDomainforgeBin honors HORIZON_DOMAINFORGE_BIN, then DOMAINFORGE_BIN, then PATH", async () => {
  expect(resolveDomainforgeBin({ HORIZON_DOMAINFORGE_BIN: "/custom/hz-df", DOMAINFORGE_BIN: "/custom/df" })).toBe("/custom/hz-df");
  expect(resolveDomainforgeBin({ HORIZON_DOMAINFORGE_BIN: "   ", DOMAINFORGE_BIN: "/custom/df" })).toBe("/custom/df");
  expect(resolveDomainforgeBin({ DOMAINFORGE_BIN: "/custom/df" })).toBe("/custom/df");
  expect(resolveDomainforgeBin({ DOMAINFORGE_BIN: "./domainforge" })).toMatch(/\/domainforge$/);
  expect(resolveDomainforgeBin({ DOMAINFORGE_BIN: "./domainforge" })).not.toBe("./domainforge");
  expect(resolveDomainforgeBin({})).toBe("domainforge");

  const prevHz = process.env.HORIZON_DOMAINFORGE_BIN;
  const prevDf = process.env.DOMAINFORGE_BIN;
  try {
    delete process.env.HORIZON_DOMAINFORGE_BIN;
    process.env.DOMAINFORGE_BIN = "/nonexistent/domainforge-ver112";
    expect(await domainforgeCompiler().compile("", "x")).toMatchObject({ state: "unavailable", message: expect.stringContaining("0.25.0") });
  } finally {
    if (prevHz === undefined) delete process.env.HORIZON_DOMAINFORGE_BIN; else process.env.HORIZON_DOMAINFORGE_BIN = prevHz;
    if (prevDf === undefined) delete process.env.DOMAINFORGE_BIN; else process.env.DOMAINFORGE_BIN = prevDf;
  }
});

test("a DomainForge that takes too long to read the model is unavailable, not a refusal", async () => {
  const dir = mkdtempSync(join(tmpdir(), "org-slow-")), slow = join(dir, "domainforge");
  try {
    writeFileSync(slow, "#!/bin/sh\n[ \"$1\" = validate ] && exit 0\nexec sleep 5\n"); chmodSync(slow, 0o755);
    expect(await domainforgeCompiler(slow, 300).compile("", "x")).toMatchObject({ state: "unavailable", message: expect.stringContaining("too long") });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

describe.skipIf(!HAS_PROJECTION)("a condition nobody could read", () => {
  test("reaches the person as a question the desk can show", async () => {
    const s = setup();
    try {
      const o = await changeOrganization(s.ports, { op: "create", title: "T", namespace: "t", origin: "designed", synthetic: true, documents: [{ id: "P", title: "P", text: "1.1 If the risk exceeds tolerance, the Clerk shall close the case." }] });
      expect(o.questions.find((q) => q.kind === "condition")!.blocks).toBe(true);
      expect(o.draft.compiled.state).toBe("compiled");
    } finally { s.clean(); }
  });
});
