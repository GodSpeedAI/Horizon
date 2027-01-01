/** The pass conditions of the live journeys in scripts/organization-federation.ts. These test the judges, never a model. */
import { describe, expect, test } from "bun:test";
import { measuredChange, stillMissing, type TeamAtWork } from "../scripts/organization-journeys.ts";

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
