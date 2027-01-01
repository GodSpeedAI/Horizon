import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changeOrganization, type OrganizationPorts } from "../src/capabilities/organization.ts";
import { evaluate, findBurden, improve, planTest, PlanRefused, splitCases, verdictOf, type CaseRecord } from "../src/domain/organization/improve.ts";
import type { Institution, Interaction } from "../src/domain/organization/manifest.ts";
import { createSqliteStore } from "./support/organization-store.ts";

const step = (id: string, role: string, more: Partial<Interaction> = {}): Interaction => ({ id, semantic_ref: `t::${id}`, declaration_key: "concept:x", resource: id, from: "U", to: "U", performed_by: role, kind: "work", after: [], reviews: null, when: null, requires_person: false, within_minutes: null, evidence: null, basis: "declared", source: ["D#1"], ...more });
const organization = (approval: Partial<Interaction> = {}, more: Partial<Institution> = {}): Institution => ({ schema_version: "domainforge-institution/v1", status: "proposed", namespace: "t", world_ref: "world:t@sha256:1", units: [], roles: [], policies: [], measures: [], gaps: [],
  interactions: [step("draft-offer", "Clerk"), step("approve-offer", "SalesDirector", { kind: "review", reviews: "draft-offer", after: ["draft-offer"], ...approval })], ...more });

/** Even cases are low risk and always approved; odd ones are high risk and every third of those is refused. */
const made = (n: number, refused = (i: number) => i % 2 === 1 && i % 3 === 0): CaseRecord => ({
  caseId: `case-${n}`, status: refused(n) ? "stopped" : "done", facts: { risk: n % 2 ? "high" : "low" },
  steps: [{ interaction: "draft-offer", substrate: "expert", status: "done", verdict: null }, { interaction: "approve-offer", substrate: "person", status: refused(n) ? "failed" : "done", verdict: refused(n) ? "fails" : "holds" }],
});
const history = Array.from({ length: 60 }, (_, n) => made(n));
const withLowRefusal = (): readonly CaseRecord[] => {
  const held = new Set(splitCases(history).held_out), target = history.find((c) => c.facts.risk === "low" && held.has(c.caseId))!;
  return history.map((c) => (c === target ? made(Number(c.caseId.slice(5)), () => true) : c));
};

describe("finding needless effort and testing a change fairly", () => {
  test("approval always given at low risk gives a better candidate that misses no refusal", () => {
    const i = improve(organization(), history);
    expect(i.plan!.edits).toEqual([{ do: "set", step: "approve-offer", field: "when", value: "risk != low" }]);
    expect(i.verdict).toBe("better");
    expect(i.evaluation!.held_out.stops).toBeGreaterThan(0);
    expect(i.evaluation!.held_out.missed_stops).toBe(0);
    expect(i.evaluation!.found.missed_stops).toBe(0);
    expect(i.evaluation!.held_out.fewer).toBeGreaterThanOrEqual(0.2);
    expect(i.plan!.finding.cases.every((id) => i.plan!.split.found.includes(id))).toBe(true);
    expect(i.words).toContain("risk is not low");
  });
  test("one low-risk refusal among the cases kept aside makes it not better", () => {
    const i = improve(organization(), withLowRefusal());
    expect(i.plan!.edits).toEqual(improve(organization(), history).plan!.edits);
    expect(i.evaluation!.held_out.missed_stops).toBe(1);
    expect(i.verdict).toBe("not better");
  });
  test("few cases are never called wasteful", () => {
    const i = improve(organization(), history.slice(0, 8));
    expect(i.plan).toBeNull();
    expect(i.verdict).toBeNull();
    expect(i.words).toContain("too few cases to tell");
    expect(findBurden(organization(), history.slice(0, 8)).every((f) => !f.enough && f.words.includes("too few cases"))).toBe(true);
  });
  test("cannot tell when no refusal is among the cases kept aside", () => {
    const found = new Set(splitCases(history).found);
    const calm = history.map((c, n) => (found.has(c.caseId) ? c : made(n, () => false)));
    expect(improve(organization(), calm).verdict).toBe("cannot tell");
  });
  test("a changed plan or another plan's figures are refused", () => {
    const o = organization(), plan = planTest(o, history)!, figures = evaluate(plan, o, history);
    const looser = { ...plan, criteria: { ...plan.criteria, missed_stops_at_most: 5 } };
    expect(() => verdictOf(looser, figures)).toThrow(PlanRefused);
    expect(() => evaluate(looser, o, history)).toThrow(PlanRefused);
    expect(() => verdictOf(plan, { ...figures, plan_digest: "sha256:other" })).toThrow(PlanRefused);
  });
  test("a step that needs a person is only ever given a condition, never dropped; a settlement is left alone", () => {
    const i = improve(organization({ requires_person: true }), history);
    expect(i.plan!.edits.every((e) => e.do === "set" && e.field === "when")).toBe(true);
    expect(i.limits.join(" ")).toContain("needing a person");
    expect(improve(organization({ kind: "settlement", reviews: null }), history).plan).toBeNull();
    expect(improve(organization({ when: "risk = high" }), history).plan).toBeNull();
  });
  test("a missing fact counts as still asked", () => {
    const o = organization(), plan = planTest(o, history)!;
    const blank = history.map((c) => ({ ...c, facts: {} }));
    expect(evaluate(plan, o, blank).held_out.fewer).toBe(0);
  });
  test("other observations: skipped steps, rules that say the same, and standing responsibilities", () => {
    const o = organization({}, { policies: ["a", "b"].map((name) => ({ name, rationale: null, tags: [], separates: ["Clerk", "SalesDirector"] as const })) });
    const skipped = history.map((c) => ({ ...c, steps: [{ ...c.steps[0]!, status: "skipped" }, c.steps[1]!] }));
    const standing = ["Ana", "Ben"].map((owner, n) => ({ id: `m${n}`, title: "Watch offers", owner, settled: 0, stopped: 12, tokens: 900, episodes: 12 }));
    expect(new Set(findBurden(o, skipped, standing).map((f) => f.kind))).toEqual(new Set(["always-given", "always-skipped", "same-rule", "same-responsibility", "nothing-settled"]));
  });
  test("the same cases in any order give the same result", () => {
    expect(improve(organization(), history.toReversed())).toEqual(improve(organization(), history));
  });
});

describe("drawing and adopting what was found", () => {
  test("improve draws an alternative; adopting one that is not shown better needs saying so", async () => {
    const root = mkdtempSync(join(tmpdir(), "org-improve-")), db = createSqliteStore(join(root, "desk.sqlite")), confirmed: string[] = [];
    let compiles = 0;
    const ports: OrganizationPorts = { store: db.store, who: { tenant: "t", operator: "ana" }, now: () => new Date(Date.UTC(2026, 11, 26)), confirm: async (operation) => { confirmed.push(operation); return null; },
      compiler: { compile: async (sea, namespace) => { const n = ++compiles; return { state: "compiled" as const, institution: organization(sea.includes("risk != low") ? { when: "risk != low" } : {}, { namespace, world_ref: `world:t@sha256:${sea.includes("risk != low") ? 2 : 1}` }), event_map: { schema_version: "domainforge-event-map/v1" as const, namespace, world_ref: `w${n}`, operations: [], concepts: [] } }; } } };
    try {
      let o = await changeOrganization(ports, { op: "create", title: "T", namespace: "t", origin: "designed", synthetic: true, documents: [{ id: "P", title: "P", text: "1.1 The Clerk shall draft the offer." }] });
      o = await changeOrganization(ports, { op: "approve", id: o.id, expected_rev: o.rev, world_ref: (o.draft.compiled as { institution: Institution }).institution.world_ref });
      // The stand-in compiler is paired with a source that has the step to be conditioned.
      const row = (await db.store.getRecord("horizon-organizations", JSON.stringify(["t", "ana", o.id])))!;
      const value = row.value as unknown as { organization: { approved: { sea: string } } };
      value.organization.approved.sea = 'role "SalesDirector"\nflow "Offer"\n    @interaction "approve-offer"\n    from "U" to "U"\n    quantity 1\n';
      await db.store.commit({ appends: [], records: [{ collection: "horizon-organizations", id: JSON.stringify(["t", "ana", o.id]), expectedVersion: row.version, value: value as never }] });
      const offered = { op: "improve", id: o.id, expected_rev: o.rev, cases: history, proposal: { step: "draft-offer", when: "risk = high", proposed_by: "Iris" } };
      await expect(changeOrganization(ports, offered)).rejects.toThrow(/review or decision/);
      const judged = await changeOrganization(ports, { ...offered, proposal: { ...offered.proposal, step: "approve-offer" } });
      expect(judged.improvements![0]!.words).toContain("Iris proposed");
      expect(judged.branches[0]!.edits).toEqual([{ do: "set", step: "approve-offer", field: "when", value: "risk = high" }]);
      // A proposal only draws an alternative: what is approved stays until a person adopts it.
      expect(judged.approved!.version).toBe(1);
      expect(confirmed).toEqual(["horizon.organization.approve"]);
      o = await changeOrganization(ports, { op: "drop", id: o.id, expected_rev: judged.rev, branch: judged.branches[0]!.id });
      o = await changeOrganization(ports, { op: "improve", id: o.id, expected_rev: o.rev, cases: withLowRefusal() });
      expect(o.improvements![0]!.verdict).toBe("not better");
      expect(o.branches).toHaveLength(1);
      expect(o.branches[0]!.why).toContain("cases");
      const adopt = { op: "adopt", id: o.id, expected_rev: o.rev, branch: o.branches[0]!.id, world_ref: o.branches[0]!.institution.world_ref };
      await expect(changeOrganization(ports, adopt)).rejects.toThrow(/did not show it is better/);
      expect(confirmed).toEqual(["horizon.organization.approve"]);
      o = await changeOrganization(ports, { ...adopt, anyway: true });
      expect(confirmed).toEqual(["horizon.organization.approve", "horizon.organization.adopt"]);
      expect(o.approved!.version).toBe(2);
      await expect(changeOrganization(ports, { op: "improve", id: o.id, expected_rev: o.rev, cases: Array.from({ length: 5001 }, (_, n) => made(n)) })).rejects.toThrow(/could not be read/);
    } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
  });
});

test("a reading nobody has seen yet still goes to a person", () => {
  // Let through up to 60, refused from 95: nothing between was ever judged.
  const read = (n: number): CaseRecord => { const amount = n % 4 === 3 ? 95 + (n % 5) : 20 + n, refused = amount >= 95; return { caseId: `case-${n}`, status: refused ? "stopped" : "done", facts: { amount }, steps: [{ interaction: "approve-offer", substrate: "person", status: refused ? "failed" : "done", verdict: refused ? "fails" : "holds" }] }; };
  const found = improve(organization(), Array.from({ length: 40 }, (_, n) => read(n))), line = /^amount > (\d+)$/.exec(found.plan?.finding.condition ?? "");
  expect(found.verdict).toBe("better");
  expect(Number(line?.[1])).toBeLessThanOrEqual(59);
});

// JRN-F: the change measured is the one another party proposed, against criteria fixed before it was proposed.
describe("another party's proposed change is judged by the same fixed criteria", () => {
  const proposal = { step: "approve-offer", when: "risk = high", proposed_by: "Iris" };

  test("the proposer's condition is the one measured", () => {
    const i = improve(organization(), history, [], proposal);
    expect(i.plan!.edits).toEqual([{ do: "set", step: "approve-offer", field: "when", value: "risk = high" }]);
    expect(i.plan!.criteria).toEqual({ missed_stops_at_most: 0, fewer_person_steps_at_least: 0.2, rules_kept: true, held_out_at_least: 5 });
    expect(i.verdict).toBe("better");
    expect(i.words).toContain("Iris proposed");
    expect(i.limits.join(" ")).toContain("may have seen");
  });
  test("a proposal that lets through a refusal among any recorded case is not better", () => {
    const found = new Set(splitCases(history).found);
    const target = history.find((c) => c.facts.risk === "low" && found.has(c.caseId))!;
    const seen = history.map((c) => (c === target ? made(Number(c.caseId.slice(5)), () => true) : c));
    const i = improve(organization(), seen, [], proposal);
    expect(i.evaluation!.held_out.missed_stops).toBe(0);
    expect(i.evaluation!.found.missed_stops).toBe(1);
    expect(i.verdict).toBe("not better");
  });
  test("a proposal that is more than one plain condition on an unguarded check is refused", () => {
    expect(() => improve(organization(), history, [], { ...proposal, step: "draft-offer" })).toThrow(PlanRefused);
    expect(() => improve(organization(), history, [], { ...proposal, step: "nothing" })).toThrow(PlanRefused);
    expect(() => improve(organization(), history, [], { ...proposal, when: "risk = high or risk = low" })).toThrow(PlanRefused);
  });
});
