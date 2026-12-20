import { expect, test } from "bun:test";
import { handoffItem } from "../src/capabilities/handoff.ts";

// SEA-Forge 0.7.0 refuses to plan a step that declares no criterion (`no_criterion`), and an empty criteria object declares none.
test("a handed-off step, plain or review, is judged by a person", () => {
  for (const review of [false, true])
    expect(handoffItem("3f6c1a52-8d0b-4e7a-9a41-5b2d7c9e1f10", "Check the numbers", review)).toMatchObject({ item_kind: "human_task", settlement_criteria: { require_approval: true } });
});
