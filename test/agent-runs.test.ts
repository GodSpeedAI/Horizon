// What the desk says of an agent given a step: read live, never stored, a claim until the case keeper
// says the step finished, and "not reached" rather than "failed" when Workbench does not answer.
import { describe, expect, test } from "bun:test";

import { agentRuns, agentRunView, type ReadRuns, type RunEntry } from "../src/capabilities/agent-runs.ts";
import { withAgentRuns, type DeskRunsDeps } from "../src/capabilities/desk-runs.ts";
import { forPhone } from "../src/ui/desk/agent-run.ts";
import { rowMark } from "../src/ui/desk/Conversation.tsx";
import type { ConversationRow } from "../src/ui/desk/conversation-model.ts";

const step = { caseId: "c1", planItemId: "s1" };
const entry = (state: string, more: Partial<RunEntry> = {}): RunEntry => ({ ...step, state, link: "#handoffs/c1/s1", ...more });

const handed = (result: "unseen" | "done" = "unseen", given: "done" | "refused" = "done"): ConversationRow => ({
  row_id: "r1", at: "2026-01-01T00:00:00Z", source: "you", kind: "handoff", words: "Add the report", outcome: "Handed off.", status: "done",
  refs: { case_id: "c1", step_id: "s1" },
  stages: [
    { name: "Sent", status: "done", words: "The step was added to the case." },
    { name: "Given to an agent", status: given, words: "An agent has the step." },
    { name: "Result seen", status: result, words: "Not seen yet." },
  ],
});

function desk(reader: ReadRuns | null, clock = { at: 0 }): DeskRunsDeps & { clock: { at: number }; read: { value: ReadRuns | null } } {
  const read = { value: reader };
  return { runs: agentRuns(() => clock.at), tenant: "local", reader: () => read.value, base: "http://127.0.0.1:3290", clock, read };
}

describe("the row of a step given to an agent", () => {
  const cases: readonly [string, Partial<RunEntry>, string, string, string][] = [
    ["queued", {}, "Agent not started", "unseen", "has not started"],
    ["queued", { needs: "Waiting for the folder web: another run is using it." }, "Agent not started", "unseen", "Waiting for the folder web"],
    ["not-found", {}, "Agent did not get it", "refused", "did not arrive"],
    ["working", {}, "Agent working", "unseen", "is working"],
    ["waiting", { needs: "An approval in Workbench." }, "Agent needs you", "partial", "An approval in Workbench."],
    ["answered", { answer: "Added it." }, "Agent answered", "partial", "its own account"],
    ["failed", { reason: "The model was not found." }, "Agent failed", "refused", "The model was not found."],
    ["cancelled", {}, "Agent stopped", "refused", "stopped"],
    ["uncertain", {}, "Check the agent's work", "partial", "not known"],
  ];
  for (const [state, more, label, tone, words] of cases) {
    test(`${state} reads as "${label}", never as Done`, async () => {
      const [row] = await withAgentRuns(desk(async () => [entry(state, more)]), [handed()]);
      expect(rowMark(row!)).toEqual({ status: tone as never, word: label });
      const given = row!.stages!.find((g) => g.name === "Given to an agent")!;
      expect(given.words).toContain(words);
      expect(given.status).toBe(state === "failed" || state === "cancelled" || state === "not-found" ? "refused" : "done");
      expect(row!.agent!.href).toBe("http://127.0.0.1:3290/#handoffs/c1/s1");
    });
  }

  test("Done appears only when the case keeper shows the step finished", async () => {
    const [finished] = await withAgentRuns(desk(async () => [entry("answered", { answer: "Added it." })]), [handed("done")]);
    expect(rowMark(finished!)).toEqual({ status: "done", word: "Done" });
    expect(finished!.agent!.answer).toBe("Added it.");
    expect(rowMark(handed())).toEqual({ status: "unseen", word: "Sent, not finished" });
  });

  test("once Workbench has the step, the row no longer says nothing was handed over", async () => {
    const sent = { ...handed("unseen", "refused"), outcome: "Handed off. It has started. It was not given to an agent: Workbench is not answering. Nothing was handed over." };
    const [has] = await withAgentRuns(desk(async () => [entry("working")]), [sent]);
    expect(has!.outcome).toBe("Handed off. It has started. It was given to an agent.");
    const [hasNot] = await withAgentRuns(desk(async () => [entry("not-found")]), [sent]);
    expect(hasNot!.outcome).toBe(sent.outcome);
  });

  test("a send that could not say whether it arrived shows what Workbench knows", async () => {
    const [row] = await withAgentRuns(desk(async () => [entry("working")]), [handed("unseen", "refused")]);
    expect(row!.stages!.find((g) => g.name === "Given to an agent")!.status).toBe("done");
    const [unknown] = await withAgentRuns(desk(async () => [entry("not-found")]), [handed("unseen", "refused")]);
    expect(unknown!.agent).toMatchObject({ state: "missing", again: { kind: "resend", caseId: "c1", planItemId: "s1" } });
    expect(unknown!.stages![1]!.status).toBe("refused");
  });
});

describe("reading Workbench", () => {
  test("a Workbench that stops answering keeps the last state with its age, and is never a failed agent", async () => {
    const d = desk(async () => [entry("working")]);
    await withAgentRuns(d, [handed()]);
    d.read.value = async () => { throw new Error("connection refused"); };
    d.clock.at = 5 * 60_000;
    const [row] = await withAgentRuns(d, [handed()]);
    expect(row!.agent).toMatchObject({ state: "working", label: "Agent working" });
    expect(row!.agent!.stale).toBe("Workbench did not answer just now. This is what it said 5 min ago.");
  });

  test("with nothing ever read it says so", async () => {
    const [row] = await withAgentRuns(desk(null), [handed()]);
    expect(row!.agent).toMatchObject({ state: "unreachable" });
    expect(rowMark(row!).word).toBe("Workbench not reached");
    expect(row!.stages![1]!.words).toBe("An agent has the step.");
  });

  test("one batched read, spaced out while nothing changes and rare once settled", async () => {
    const asked: number[] = [];
    const clock = { at: 0 };
    let state = "working";
    const d = desk(async (steps) => { asked.push(clock.at); return steps.map((s) => ({ ...entry(state), ...s })); }, clock);
    const rows = [handed()];
    for (; clock.at <= 120_000; clock.at += 5_000) await withAgentRuns(d, rows);
    expect(asked.length).toBeLessThan(10);
    state = "answered";
    const before = asked.length;
    for (; clock.at <= 420_000; clock.at += 5_000) await withAgentRuns(d, rows);
    expect(asked.length - before).toBeLessThanOrEqual(6);
  });

  test("only a place inside Workbench is linked, and a phone never gets the desk's own address", () => {
    const found = (link: string) => agentRunView({ entry: entry("working", { link }), age: 0, failing: false }, "http://127.0.0.1:3290")!;
    expect(found("https://evil.test/").href).toBeUndefined();
    expect(found("javascript:alert(1)").href).toBeUndefined();
    expect(forPhone(found("#handoffs/c1/s1")).href).toBe("/workbench/#handoffs/c1/s1");
  });
});

test("a step run more than once says so, and names how the other runs stand", () => {
  const view = agentRunView({ entry: { caseId: "c", planItemId: "s", state: "working", link: "#handoffs/c/s", others: [{ state: "answered" }] }, age: 0, failing: false }, null);
  expect(view!.words).toContain("given to an agent 2 times");
  expect(view!.words).toContain("answered");
});

describe("a slow Workbench", () => {
  test("the page does not wait, keeps what it knew, and a late answer is kept", async () => {
    let at = 0;
    const read = agentRuns(() => at, 20);
    const step = { caseId: "c1", planItemId: "s1" };
    let answer!: (state: string) => void;
    let calls = 0;
    const slow = () => { calls += 1; return new Promise<never>((resolve) => { answer = (state) => resolve([{ ...step, state, link: "" }] as never); }); };

    expect((await read("t", [step], slow))(step)).toEqual({ entry: null, age: null, failing: true });
    // Still being read: it is not asked for a second time.
    await read("t", [step], slow);
    expect(calls).toBe(1);
    answer("working");
    await Bun.sleep(1);
    expect((await read("t", [step], slow))(step)).toMatchObject({ entry: { state: "working" }, failing: false });

    at = 10 * 60_000;
    expect((await read("t", [step], slow))(step)).toMatchObject({ entry: { state: "working" }, age: 10 * 60_000, failing: true });
    answer("answered");
    await Bun.sleep(1);
    expect((await read("t", [step], slow))(step)).toMatchObject({ entry: { state: "answered" }, failing: false });
  });
});

describe("what review found about a step's agent", () => {
  const who = { tenant: "local" };
  test("a refresh asked for while a read is on its way is not lost to that read's answer", async () => {
    const answers: ((entries: RunEntry[]) => void)[] = [];
    const reader: ReadRuns = () => new Promise((resolve) => answers.push(resolve as never));
    let at = 1_000;
    const runs = agentRuns(() => at, 5);
    await runs(who.tenant, [step], reader);
    runs.refresh(who.tenant, step);
    answers[0]!([entry("failed", { retry: true })]);
    await Bun.sleep(5);
    at += 1;
    await runs(who.tenant, [step], reader);
    expect(answers).toHaveLength(2);
    answers[1]!([entry("running")]);
    await Bun.sleep(5);
    await runs(who.tenant, [step], reader);
    expect(answers).toHaveLength(2);
  });

  test("other runs that are not runs are left out", async () => {
    const [row] = await withAgentRuns(desk(async () => [entry("answered", { others: [null, 5, { state: "failed" }] as never })]), [handed()]);
    expect(row!.agent!.words).toContain("2 times; also: agent failed.");
  });

  test("a finished step offers no other run, whatever the agent's own state", async () => {
    const failed = desk(async () => [entry("failed", { retry: true })]);
    const [open] = await withAgentRuns(failed, [handed()]);
    const [finished] = await withAgentRuns(failed, [handed("done")]);
    expect([open!.agent!.again !== undefined, finished!.agent!.again]).toEqual([true, undefined]);
  });
});
