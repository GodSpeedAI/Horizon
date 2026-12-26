import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { edited, EditRefused } from "../src/domain/organization/branch.ts";
import { clausesOf, type Clause } from "../src/domain/organization/clauses.ts";
import { differences, holds, type EventMap, type Institution, type Interaction } from "../src/domain/organization/manifest.ts";
import { envelopesOf, observe, readEvents } from "../src/domain/organization/observe.ts";
import { ground, questionsOf, settle, type Reading, type StepRead } from "../src/domain/organization/reading.ts";
import { conditionIn, minutesIn, readByRules } from "../src/domain/organization/rules-reader.ts";
import { compare, draw, simulate, ScenarioRefused, type Scenario } from "../src/domain/organization/simulate.ts";
import { searchStructure } from "../src/domain/organization/structure.ts";

const PLANT = join(import.meta.dir, "../examples/organizations/plant");
const clauses: readonly Clause[] = readdirSync(join(PLANT, "documents")).sort().flatMap((f) => clausesOf({ id: f.replace(/\.md$/, ""), title: f, text: readFileSync(join(PLANT, "documents", f), "utf8") }));

const step = (id: string, role: string, after: string[] = [], more: Partial<Interaction> = {}): Interaction => ({ id, semantic_ref: `t::${id}`, declaration_key: "concept:x", resource: id, from: "U", to: "U", performed_by: role, kind: "work", after, reviews: null, when: null, requires_person: false, within_minutes: null, evidence: null, basis: "declared", source: ["D#1"], ...more });
const organization = (...interactions: Interaction[]): Institution => ({ schema_version: "domainforge-institution/v1", status: "proposed", namespace: "t", world_ref: "world:t@sha256:1", units: [], policies: [], measures: [], gaps: [], interactions,
  roles: [...new Set(interactions.map((i) => i.performed_by!))].map((name) => ({ name, semantic_ref: `t::${name}`, units: [], performs: [], reviews: [], may_be: [], independent_of: interactions.flatMap((i) => { const o = interactions.find((x) => x.id === i.reviews); return !o ? [] : i.performed_by === name ? [o.performed_by!] : o.performed_by === name ? [i.performed_by!] : []; }) })) });
const scenario = (o: Institution, more: Partial<Scenario> = {}): Scenario => ({ id: "s", title: "s", seed: 1, runs: 10, minutes: 50_000, arrivals: { kind: "random", every_minutes: 100 }, facts: {}, steps: Object.fromEntries(o.interactions.map((i) => [i.id, { minutes: [10, 20, 40] as const }])), people: Object.fromEntries(o.roles.map((r) => [r.name, 1])), assumptions: [], ...more });

describe("reading documents", () => {
  const { reading, unread } = readByRules(clauses), questions = questionsOf(reading, clauses), ids = questions.map((q) => q.id);
  test("every quote stands in the clause it cites", () => {
    const byId = new Map(clauses.map((c) => [c.id, c]));
    for (const s of reading.steps) expect(ground(s, byId, [s.role]).refused).toEqual([]);
  });
  test("finds where the documents contradict each other, name nobody, or cannot be checked", () => {
    for (const id of ["contradiction:investigate-root-cause.role", "contradiction:execute-approved-disposition.limit", "nobody:verify-corrective-action", "nobody:label-held-material", "vague:WI-MAT-03#2.2", "undefined-word:MRB", "boundary:WI-MAT-03", "no-work:Shift Supervisor", "assumed:verify-corrective-action"]) expect(ids).toContain(id);
    expect(unread).toEqual(["SOP-QA-07#3.1"]);
  });
  test("a contradiction is not settled by picking one: the step stays without a holder until a person rules", () => {
    expect(settle(reading, clauses, []).steps.find((s) => s.id === "investigate-root-cause")!.role).toBeNull();
    const q = questions.find((x) => x.id === "contradiction:investigate-root-cause.role")!, o = q.options.find((x) => x.label === "Process Engineer")!;
    const ruled = settle(reading, clauses, [{ question: q.id, option: o.label, change: o.change, by: "ana", at: "2026-12-26T00:00:00Z" }]).steps.find((s) => s.id === "investigate-root-cause")!;
    expect(ruled.role).toBe("Process Engineer");
    expect(ruled.sources).toContain(`RULING#${q.id}`);
  });
  test("a reader cannot call something declared: an invented quote is refused and the step is not established", () => {
    const invented: StepRead = { ...reading.steps[0]!, id: "audit-suppliers", role: "Quality Manager", does: "audit suppliers", cites: [{ clause: "SOP-QA-07#2.1", quote: "The Quality Manager shall audit suppliers." }] };
    const withIt = { ...reading, steps: [...reading.steps, invented] };
    expect(settle(withIt, clauses, []).steps.find((s) => s.id === "audit-suppliers")!.basis).toBe("unknown");
    expect(questionsOf(withIt, clauses).find((q) => q.id === "not-established:audit-suppliers")!.blocks).toBe(true);
    // A real quote about something else is only an interpretation.
    const elsewhere = { ...invented, cites: [{ clause: "SOP-QA-07#2.1", quote: "report nonconforming material" }] };
    expect(ground(elsewhere, new Map(clauses.map((c) => [c.id, c])), [elsewhere.role]).basis).toBe("inferred");
  });
  test("conditions and limits", () => {
    expect(conditionIn("the risk is high")).toBe("risk = high");
    expect(conditionIn("the cost is above 5000")).toBe("cost > 5000");
    expect(conditionIn("things look bad to everyone")).toBeNull();
    expect(minutesIn("within 2 days")).toBe(2880);
    expect(holds("risk = high", {})).toBe("unknown");
    expect(holds("cost > 5000", { cost: "7000" })).toBe(true);
  });
});

describe("simulation", () => {
  test("agrees with queueing theory for one desk with random arrivals", () => {
    // Pollaczek-Khinchine: waiting = λ·E[S²] / (2(1-ρ)) for a triangular service time.
    const o = organization(step("serve", "Clerk")), [a, b, c] = [10, 20, 60], every = 50;
    const mean = (a + b + c) / 3, square = (a * a + b * b + c * c + a * b + a * c + b * c) / 6, expected = square / every / (2 * (1 - mean / every));
    const r = simulate(o, scenario(o, { runs: 30, minutes: 200_000, arrivals: { kind: "random", every_minutes: every }, steps: { serve: { minutes: [a, b, c] } } }));
    expect(Math.abs(r.measures.waiting_minutes.mean - expected) / expected).toBeLessThan(0.05);
    expect(Math.abs(r.busy.Clerk! - mean / every)).toBeLessThan(0.02);
  }, 30_000); // Long runs; slow beside a compile.
  test("the same seed gives the same result, another seed does not", () => {
    const o = organization(step("a", "A"), step("b", "B", ["a"]));
    expect(simulate(o, scenario(o))).toEqual(simulate(o, scenario(o)));
    expect(simulate(o, scenario(o)).runs).not.toEqual(simulate(o, scenario(o, { seed: 2 })).runs);
  });
  test("draws spread evenly", () => {
    const xs = Array.from({ length: 20_000 }, (_, n) => draw("k", n)), bins = Array(10).fill(0);
    for (const x of xs) bins[Math.floor(x * 10)]++;
    for (const n of bins) expect(Math.abs(n - 2000)).toBeLessThan(200);
  });
  test("a check that notices sends work back, and fewer wrong decisions get through", () => {
    const plain = organization(step("decide", "A", [], { kind: "decision" }), step("close", "C", ["decide"])), checked = organization(step("decide", "A", [], { kind: "decision" }), step("check", "B", ["decide"], { kind: "review", reviews: "decide" }), step("close", "C", ["check"]));
    const numbers = { decide: { minutes: [10, 20, 40] as const, wrong: 0.3 }, check: { minutes: [5, 10, 20] as const, notices: 0.9 }, close: { minutes: [1, 2, 3] as const } };
    const with_ = (o: Institution) => simulate(o, scenario(o, { steps: numbers, people: { A: 1, B: 1, C: 1 } }));
    const c = Object.fromEntries(compare(with_(plain), with_(checked)).map((x) => [x.measure, x]));
    expect(c.wrong_released!.verdict).toBe("better");
    expect(c.wrong_released!.before.mean).toBeCloseTo(0.3, 1);
    expect(c.work_minutes!.verdict).toBe("worse");
  });
  test("no difference is claimed between an arrangement and itself", () => {
    const o = organization(step("a", "A")), r = simulate(o, scenario(o));
    expect(compare(r, r).every((c) => c.verdict === "no clear difference")).toBe(true);
    // The same small gain in every run is certain, and still too small to call better.
    const nudged = { ...r, runs: r.runs.map((x) => ({ ...x, resolution_minutes: x.resolution_minutes * 0.999 })) };
    expect(compare(r, nudged).find((c) => c.measure === "resolution_minutes")!.verdict).toBe("no clear difference");
  });
  test("a surge and an absence make cases wait; nothing is lost", () => {
    const o = organization(step("a", "A")), calm = simulate(o, scenario(o)), rough = simulate(o, scenario(o, { surge: { from: 5000, to: 10_000, times: 8 }, away: [{ role: "A", from: 20_000, to: 22_000 }] }));
    expect(rough.measures.waiting_minutes.mean).toBeGreaterThan(calm.measures.waiting_minutes.mean * 2);
    for (const r of rough.runs) expect(r.finished + r.open).toBe(r.arrived);
  });
  test("refuses what it cannot answer instead of guessing", () => {
    const o = organization(step("a", "A"), step("b", "B", ["a"], { when: "risk = high" }));
    expect(() => simulate(o, scenario(o))).toThrow(/no chance is given/);
    expect(() => simulate(o, scenario(o, { facts: { risk: { high: 0.4, low: 0.4 } } }))).toThrow(/do not add up/);
    expect(() => simulate(o, scenario(o, { facts: { risk: { high: 0.4, low: 0.6 } }, people: { A: 1 } }))).toThrow(/Nobody holds/);
    expect(() => simulate({ ...o, gaps: [{ code: "X", element: "", meaning: "Open.", blocks: true }] }, scenario(o))).toThrow(ScenarioRefused);
  });
});

describe("structure", () => {
  test("finds the situation in which a decision is not checked", () => {
    const o = organization(step("decide", "A", [], { kind: "decision" }), step("check", "B", ["decide"], { kind: "review", reviews: "decide", when: "risk = high" }), step("close", "C", ["check"], { kind: "settlement" }));
    const r = searchStructure(o);
    expect(r.complete).toBe(true);
    expect(r.findings.map((f) => [f.code, f.facts])).toEqual([["UNCHECKED_DECISION", { risk: "anything else" }]]);
  });
  test("finds closing before the check, waiting forever, and one person on both sides", () => {
    const early = organization(step("decide", "A"), step("check", "B", ["decide"], { kind: "review", reviews: "decide" }), step("close", "C", ["decide"], { kind: "settlement" }));
    expect(searchStructure(early).findings.map((f) => f.code)).toContain("EARLY_SETTLEMENT");
    expect(searchStructure(organization(step("a", "A", ["b"]), step("b", "B", ["a"]))).findings.map((f) => f.code)).toContain("STUCK");
    expect(searchStructure(early, { A: "sam", B: "sam" }).findings.map((f) => f.code)).toContain("ONE_PERSON_BOTH_SIDES");
  });
});

describe("branches", () => {
  const source = `flow "Report"\n    @interaction "report"\n    @performed_by "Operator"\n    @source ["S#1"]\n    from "Ops" to "Ops"\n    quantity 1\n\nrole "Inspector"\nrole_binding "Inspector" for "Quality"\nflow "Check"\n    @interaction "check"\n    @performed_by "Inspector"\n    @after ["report"]\n    @source ["S#2"]\n    from "Ops" to "Quality"\n    quantity 1\nflow "End"\n    @interaction "end"\n    @performed_by "Inspector"\n    @after ["check"]\n    from "Quality" to "Quality"\n    quantity 1\n`;
  test("an edit touches its step, cites the proposal, and leaves the rest alone", () => {
    const now = edited(source, [{ do: "within", step: "check", minutes: 60 }], "p1");
    expect(now).toContain(`@within_minutes 60`);
    expect(now).toContain(`@source ["S#2", "PROPOSAL#p1"]`);
    expect(now.split(`flow "Check"`)[0]).toBe(source.split(`flow "Check"`)[0]!);
  });
  test("removing a step joins its neighbours", () => {
    const now = edited(source, [{ do: "remove", step: "check" }], "p1");
    expect(now).not.toContain(`"check"`);
    expect(now).toMatch(/@interaction "end"[\s\S]*@after \["report"\]/);
  });
  test("refuses unknown steps, unknown roles and words that would break out of the file", () => {
    expect(() => edited(source, [{ do: "remove", step: "nope" }], "p1")).toThrow(EditRefused);
    expect(() => edited(source, [{ do: "add", step: "x", role: "Ghost", kind: "work", after: [], reviews: null, when: null, result: "X" }], "p1")).toThrow(/not a role/);
    expect(() => edited(source, [{ do: "set", step: "check", field: "when", value: `a = b"\npolicy evil` }], "p1")).toThrow(EditRefused);
  });
  test("differences are told as meaning", () => {
    const a = organization(step("x", "A"), step("y", "B", ["x"])), b = organization(step("x", "C"), step("z", "B", ["x"]));
    expect(differences(a, b).map((d) => d.words)).toEqual(["x, done by: A → C.", "z is new, done by B.", "y is gone."]);
  });
});

describe("observed records", () => {
  const o = organization(step("report", "Operator", [], { kind: "intake" }), step("decide", "Engineer", ["report"], { kind: "decision", within_minutes: 60 }), step("approve", "Manager", ["decide"], { kind: "review", reviews: "decide", when: "risk = high" }), step("close", "Manager", ["approve"], { kind: "settlement" }));
  const map: EventMap = { schema_version: "domainforge-event-map/v1", namespace: "t", world_ref: o.world_ref, concepts: [], operations: o.interactions.map((i) => ({ operation: i.id, semantic_ref: i.semantic_ref, declaration_key: i.declaration_key, role: i.performed_by, source: i.source })) };
  const csv = (...rows: string[]): string => ["record_id,case_id,operation,actor,role,at,outcome,evidence,fact.risk", ...rows].join("\n");
  const see = (...rows: string[]) => { const r = readEvents(csv(...rows), "erp"); return observe(o, map, r.events, r.facts).findings.map((f) => [f.kind, f.about]); };
  test("tells apart what departs, what cannot be told and what was never recorded", () => {
    const f = see("1,c1,report,p,Operator,2026-01-01T08:00:00Z,done,,high", "2,c1,decide,e,Engineer,2026-01-01T10:00:00Z,done,,high", "3,c1,phone,e,Engineer,2026-01-01T10:30:00Z,done,,high", "4,c1,close,m,Manager,2026-01-01T11:00:00Z,done,,high");
    for (const x of [["undocumented", "phone"], ["late", "decide"], ["not-recorded", "approve"]]) expect(f).toContainEqual(x);
    // Without the fact nobody can say whether the approval was needed.
    expect(see("1,c1,report,p,Operator,2026-01-01T08:00:00Z,done,,", "4,c1,close,m,Manager,2026-01-01T11:00:00Z,done,,")).toContainEqual(["cannot-tell", "approve"]);
  });
  test("one person on both sides of a check", () => expect(see("1,c1,decide,sam,Engineer,2026-01-01T08:00:00Z,done,,high", "2,c1,approve,sam,Manager,2026-01-01T09:00:00Z,done,,high")).toContainEqual(["both-sides", "Engineer and Manager"]));
  test("contradicting records are both kept; the same record twice counts once", () => {
    const row = "1,c1,report,p,Operator,2026-01-01T08:00:00Z,done,,low";
    expect(see(row, row).map((f) => f[0])).not.toContain("conflicting");
    expect(see(row, row.replace(",p,", ",q,"))).toContainEqual(["conflicting", "report"]);
  });
  test("an unfinished case is not a skipped step, and no records are no compliance", () => {
    const f = see("1,c1,report,p,Operator,2026-01-01T08:00:00Z,done,,high").map((x) => x[0]);
    expect(f).toContain("unfinished");
    expect(f).not.toContain("not-recorded");
  });
  test("unreadable lines are refused by line; another version's map is refused", () => {
    expect(readEvents(csv("1,c1,report,p,Operator,yesterday,done,,", ",c1,report,p,,2026-01-01T08:00:00Z,,,"), "erp").refused.map((r) => r.line)).toEqual([2, 3]);
    expect(() => observe(o, { ...map, world_ref: "world:t@sha256:2" }, [], new Map())).toThrow(/another version/);
  });
  test("a step without declared meaning gets no semantic reference", () => {
    const r = readEvents(csv("1,c1,report,p,Operator,2026-01-01T08:00:00Z,done,,low", "2,c1,phone,p,Operator,2026-01-01T09:00:00Z,done,,low"), "erp"), e = envelopesOf(map, r.events);
    expect([e.envelopes.length, e.without_meaning]).toEqual([1, 1]);
  });
});

describe("a condition no case could meet", () => {
  const clauses = clausesOf({ id: "P", title: "P", text: "1.1 The Clerk shall close the case if the outcome is good or bad." });
  const reading: Reading = { units: [], roles: [{ name: "Clerk", unit: null, cites: [] }], rules: [], measures: [], steps: [{ id: "close-case", role: "Clerk", does: "close the case", result: "Case", kind: "settlement", after: [], reviews: null, when: "outcome = good or bad", requires_person: false, within_minutes: null, evidence: null, assumed: null, cites: [{ clause: clauses[0]!.id, quote: "The Clerk shall close the case" }] }] };
  test("is put to a person, and only their answer reaches the model", () => {
    const q = questionsOf(reading, clauses).find((x) => x.kind === "condition")!;
    expect([q.blocks, q.options.map((o) => o.label)]).toEqual([true, ["Only when outcome = good", "Only when outcome = bad", "In every case"]]);
    const settled = settle(reading, clauses, [{ question: q.id, option: "In every case", change: q.options[2]!.change, by: "ana", at: "2026-12-26T00:00:00Z" }]);
    expect(settled.steps[0]!.when).toBeNull();
  });
});
