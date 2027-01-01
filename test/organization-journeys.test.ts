/** The pass conditions of the live journeys in scripts/organization-federation.ts. These test the judges, never a model. */
import { describe, expect, test } from "bun:test";
import { measuredChange } from "../scripts/organization-journeys.ts";

const drawn = (branch: string, verdict: "better" | "not better") => ({ branch, verdict });

describe("JRN-F: which change is measured, and whose it was", () => {
  test("the model's proposal is the one measured when it passed, even if the desk drew another later", () => {
    expect(measuredChange("b-model", [drawn("b-model", "better"), drawn("b-desk", "better")])).toEqual({ found: drawn("b-model", "better"), by: "model" });
  });
  test("with no passing proposal the desk's own change is measured and is never called the model's", () => {
    expect(measuredChange(null, [drawn("b-model", "not better"), drawn("b-desk", "better")])).toEqual({ found: drawn("b-desk", "better"), by: "computed" });
  });
});
