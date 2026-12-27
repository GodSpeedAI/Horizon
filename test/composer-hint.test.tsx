/** @jsxImportSource react */
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { START } from "../src/ui/desk/attention.ts";
import { Desk } from "../src/ui/desk/Desk.tsx";
import { waitingWords } from "../src/ui/desk/StatusBar.tsx";
import { deskState } from "./support/desk-fixture.ts";
import { quietIo } from "./support/desk-io.ts";

const keeperCase = { case_ref: "case:c1", purpose: "Case started 2026-11-07", opened_at: "2026-11-07T06:00:00Z", source: "case keeper" as const, state: "Running" };
const draw = (text: string): string =>
  renderToStaticMarkup(<Desk ui={{ ...START, data: deskState({ cases: [keeperCase] }), composer: { ...START.composer, mode: "handoff", text } }} dispatch={() => undefined} io={quietIo()} nowMs={Date.parse("2026-11-07T12:00:00Z")} />);

describe("Hand off help line", () => {
  test("an empty box is not scolded before anyone tries to send it (as after a successful hand off)", () => {
    expect(draw("")).not.toContain("Type what you want done first.");
  });
  test("typed words show no empty-box hint either", () => {
    expect(draw("Fix the checkout total")).not.toContain("Type what you want done first.");
  });
});

describe("Work for a team", () => {
  const at = (mode: "write" | "find" | "handoff", text: string, cases = [keeperCase]): string =>
    renderToStaticMarkup(<Desk ui={{ ...START, data: deskState({ cases }), composer: { ...START.composer, mode, text } }} dispatch={() => undefined} io={quietIo()} />);
  test("typed words can be given to a team, and an empty box or a search offers nothing", () => {
    expect(at("write", "Look at the disk")).toContain("Give this to a team");
    expect(at("handoff", "Look at the disk")).toContain("Give this to a team");
    expect(at("write", "")).not.toContain("Give this to a team");
    expect(at("find", "disk")).not.toContain("Give this to a team");
  });
  test("with no case running, handing off is not a dead end", () => {
    expect(at("handoff", "Look at the disk", [])).not.toContain("there is no case to add a step to");
  });
});

describe("How many need you", () => {
  test("a count that could not be completed is never shown as a plain number", () => {
    expect(waitingWords({ waiting: 0 })).toBe("0");
    expect(waitingWords({ waiting: 0, waitingUnknown: true })).toBe("not known just now");
    expect(waitingWords({ waiting: 2, waitingUnknown: true })).toBe("2, maybe more");
  });
});
