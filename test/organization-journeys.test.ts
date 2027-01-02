/** The pass conditions of the live journeys in scripts/organization-federation.ts. These test the judges, never a model. */
import { describe, expect, test } from "bun:test";
import { JOURNEY_C, OPERATIONS_NEEDS, caseTold, everWorked, inFacts, measuredChange, oneDecision, stillMissing, type TeamAtWork } from "../scripts/organization-journeys.ts";

const drawn = (branch: string, verdict: "better" | "not better") => ({ branch, verdict });

describe("JRN-F: which change is measured, and whose it was", () => {
  test("the model's proposal is the one measured when it passed, even if the desk drew another later", () => {
    expect(measuredChange("b-model", [drawn("b-model", "better"), drawn("b-desk", "better")])).toEqual({ found: drawn("b-model", "better"), by: "model" });
  });
  test("with no passing proposal the desk's own change is measured and is never called the model's", () => {
    expect(measuredChange(null, [drawn("b-model", "not better"), drawn("b-desk", "better")])).toEqual({ found: drawn("b-desk", "better"), by: "computed" });
  });
});

describe("JRN-G: four standing duties under one person", () => {
  const step = (substrate: string, status = "done") => ({ substrate, status });
  const team = (name: string, cases: TeamAtWork["cases"]): TeamAtWork => ({ name, dutyActive: true, before: ["old"], cases });
  const good: TeamAtWork[] = [
    team("operations", [{ caseId: "o", status: "done", steps: [step("expert")] }]),
    team("improvement", [{ caseId: "i", status: "open", steps: [step("institution"), step("expert")] }]),
    team("product", [{ caseId: "p", status: "open", steps: [step("expert")] }]),
    team("research", [{ caseId: "r", status: "open", steps: [step("expert"), step("person", "waiting")] }]),
  ];
  const seen = { teams: good, waiting: 1, outside: "refused", model: true };

  test("work that a review sent back was still done", () => {
    const undone = good.map((t, k) => (k === 1 ? { ...t, cases: [] } : t)), worked = new Set<string>();
    const later = (teams: TeamAtWork[]) => everWorked(worked, stillMissing({ ...seen, teams }), teams);
    const idle = `${good[1]!.name}: no`;
    expect(later(undone).some((m) => m.startsWith(idle))).toBe(true); // never seen at work
    later([...good]);
    expect(later(undone).some((m) => m.startsWith(idle))).toBe(false); // seen once
    expect(later(good.map((t, k) => (k === 1 ? { ...t, dutyActive: false } : t)))).toContain(`${good[1]!.name}: no active duty`); // only its work is remembered
  });
  test("what operations needs is in every event of JRN-C", () => { for (const { measured } of Object.values(JOURNEY_C)) expect(Object.keys(measured)).toEqual([...OPERATIONS_NEEDS]); });
  test("all shown: nothing is missing", () => expect(stillMissing(seen)).toEqual([]));
  test("each condition is required", () => {
    const but = (n: number, change: Partial<TeamAtWork>) => stillMissing({ ...seen, teams: good.map((t, k) => (k === n ? { ...t, ...change } : t)) });
    expect(stillMissing({ ...seen, teams: good.slice(0, 3) })).toContain("four standing duties");
    expect(but(3, { dutyActive: false })).toContain("research: no active duty");
    // A case from before the journey does not count, and neither does one no model worked.
    expect(but(2, { before: ["p"] })).toContain("product: no model worked a case opened now");
    expect(but(2, { cases: [{ caseId: "p", status: "open", steps: [step("program")] }] })).toContain("product: no model worked a case opened now");
    expect(but(1, { cases: [{ caseId: "i", status: "open", steps: [step("expert")] }] })).toContain("no matter crossed teams");
    expect(but(0, { cases: [{ caseId: "o", status: "done", steps: [step("expert"), step("person")] }] })).toContain("nothing was settled without the person");
    expect(stillMissing({ ...seen, waiting: 0 })).toContain("nothing needs the person");
    expect(stillMissing({ ...seen, outside: "" })).toContain("no act outside authority was refused");
  });
});

describe("JRN-C: a dependency nobody told the teams about", () => {
  const { product, improvement } = JOURNEY_C;
  test("neither team is given the other's concern or name", () => {
    expect(`${product.title} ${product.direction} ${product.note}`).not.toMatch(/record|entr(y|ies)|written|improvement/i);
    expect(`${improvement.title} ${improvement.direction} ${improvement.note}`).not.toMatch(/page|slow|quick|open(s|ing)?\b|product/i);
  });
  const sides = [{ team: "P", duties: ["p1"] }, { team: "I", duties: ["i1", "i2"] }] as const;
  const ask = (id: string, kind = "conflict") => ({ id: `conflict:${id}`, kind, choices: [{ id: "first", label: "", then: "" }, { id: "after", label: "", then: "" }, { id: "both", label: "Both go on", then: "" }] }) as never;
  const matter = (id: string, between: string[], by: string[]) => ({ id, between: between.map((x) => ({ id: x })), talk: by.map((x) => ({ by: x })) });
  const real = ask("c1"), talked = matter("c1", ["i2", "p1"], ["i2", "p1"]);
  test("it counts only when the two have brought a person one new decision between them", () => {
    expect(oneDecision([real], [], sides, [talked])).toBe(real);
    expect(oneDecision([real], [], sides, [matter("c1", ["p1", "i1"], ["p1", "i1"])])).toBe(real);
    expect(oneDecision([real], ["c1"], sides, [talked])).toBeUndefined();
    expect(oneDecision([], [], sides, [talked])).toBeUndefined(); // They still talk.
    expect(oneDecision([ask("c1", "change")], [], sides, [talked])).toBeUndefined();
    expect(oneDecision([real], [], sides, [])).toBeUndefined();
    expect(oneDecision([real], [], sides, [matter("c1", ["i1", "i2"], ["i1", "i2"])])).toBeUndefined();
    expect(oneDecision([real], [], sides, [matter("c1", ["p1", "other"], ["p1", "other"])])).toBeUndefined();
    expect(oneDecision([{ id: "conflict:c1", kind: "conflict", choices: [{ id: "accept", label: "It is all right", then: "" }] } as never], [], sides, [talked])).toBeUndefined();
  });
  test("one team alone does not make it, however often it says so", () => {
    for (const by of [[], ["p1"], ["p1", "p1", "p1", "p1"], ["p1", "i2"]]) expect(oneDecision([real], [], sides, [matter("c1", ["p1", "i1"], by)])).toBeUndefined();
  });
  test("a second open matter between the same teams is not one decision, asked already or not, and whoever it names", () => {
    for (const between of [["i1", "p1"], ["i1", "P"], ["I", "p1"], ["I", "P"]]) expect(() => oneDecision([real], [], sides, [talked, matter("c2", between, ["i1"])])).toThrow("2 matters");
    // One that was there before, or that only one of the two is in, is another question.
    expect(oneDecision([real], ["c2"], sides, [talked, matter("c2", ["i1", "p1"], ["i1"])])).toBe(real);
    expect(oneDecision([real], [], sides, [talked, matter("c2", ["i1"], ["i1"])])).toBe(real);
  });
});

test("a model's proposal that was measured and did not pass is not the change that is adopted", () => {
  const theirs = { branch: "b1", verdict: "not better" }, computed = { branch: "b2", verdict: "better" };
  expect(measuredChange("b1", [theirs, computed])).toEqual({ found: computed, by: "computed" });
});

test("a step by the person or by another team is not the team at work", () => {
  const team = (substrate: string) => ({ name: "A", dutyActive: true, before: [], cases: [{ caseId: "c", status: "running", steps: [{ substrate, status: "done" }] }] });
  const missing = (substrate: string) => stillMissing({ teams: [team(substrate)], waiting: 1, outside: "x", model: false }).includes("A: no one worked a case opened now");
  expect(["person", "institution", "program"].map(missing)).toEqual([true, true, false]);
});

describe("what a journey reports to Workbench fits in its facts", () => {
  test("long records are carried whole, across facts of at most 200 characters", () => {
    const text = `verify holds at ${Array.from({ length: 60 }, (_, n) => n + 30).join(",")}; release fails at ${"95,".repeat(40)}99`;
    const facts = inFacts("records", text);
    expect(Object.keys(facts).slice(0, 2)).toEqual(["records", "records_2"]);
    expect(Object.values(facts).every((v) => v.length <= 200)).toBe(true);
    // Nothing is lost and no number is cut in two.
    expect(Object.values(facts).join("")).toBe(text);
    expect(Object.values(facts).slice(0, -1).every((v) => /[ ,;]$/.test(v))).toBe(true);
    expect(inFacts("records", "short")).toEqual({ records: "short" });
  });
  test("what each team is told in C fits too", () => expect(Math.max(JOURNEY_C.product.note.length, JOURNEY_C.improvement.note.length)).toBeLessThanOrEqual(200));
});

describe("a journey looks at the case its own event opened", () => {
  test("an earlier case is never taken for it, and before it exists there is none", () => {
    const old = { caseId: "old", facts: { severity: "low" } }, mine = { caseId: "mine", facts: { asked_before: 40 } };
    expect(caseTold([old], "asked_before")).toBeUndefined();
    expect(caseTold([old, mine, { caseId: "later", facts: {} }], "asked_before")).toEqual(mine);
  });
});
