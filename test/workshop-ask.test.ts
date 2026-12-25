import { expect, test } from "bun:test";
import type { Access, WorkshopCaller } from "../src/adapters/workshop.ts";
import { askWorkshop, workshopAnswer } from "../src/adapters/workshop-ask.ts";
import { askAgent, statusLine } from "../src/ui/desk/ask-agent.ts";

const run = { correlationId: "session:horizon-ask-1", status: "completed", waiting: false, error: null, text: "```surface\n{}\n```" };
const ready = (client: Partial<WorkshopCaller>): Access => ({ kind: "ready", client: { invoke: async () => null, ...client } });

test("a surface is asked for in a session of its own, in a workspace that exists", async () => {
  const sent: { sessionId: string; workspaceId: string; message: string }[] = [];
  const access = ready({ readRows: async () => [{ key: "choices" }, { key: "record/ws-1" }], startAsk: async (r) => (sent.push(r), "run-1") });
  expect(await askWorkshop(access, "Calmer", "one")).toEqual({ state: "writing", run: "run-1" });
  expect(sent[0]).toMatchObject({ workspaceId: "ws-1", message: "Calmer" });
  expect(sent[0]!.sessionId).toBe("horizon-ask-one");
  expect((await askWorkshop(ready({ readRows: async () => [], startAsk: async () => "x" }), "Calmer", "one")).state).toBe("stopped");
  expect(await askWorkshop({ kind: "not_connected", why: "not_set_up", words: "Not set up." }, "Calmer", "one")).toEqual({ state: "stopped", message: "Not set up." });
});

test("only runs asked for here can be read, and only a finished one has an answer", async () => {
  const at = (over: Partial<typeof run> | null) => workshopAnswer(ready({ readRun: async () => over && { ...run, ...over } }), "run-1");
  expect(await at({})).toEqual({ state: "written", text: run.text });
  expect(await at({ correlationId: "session:someone-else" })).toEqual({ state: "stopped", message: "There is no such request." });
  expect((await at(null)).state).toBe("stopped");
  expect((await at({ status: "running", text: "" })).state).toBe("writing");
  expect((await at({ status: "failed" })).state).toBe("stopped");
  expect((await at({ status: "waiting", waiting: true })).state).toBe("stopped");
  expect((await at({ text: "" })).state).toBe("stopped");
});

test("a question whose start is late keeps its name, so asking again never starts a second run", async () => {
  const sent: { words: string; request: string }[] = [];
  const replies = [{ state: "starting" }, { state: "writing", run: "run-1" }, { state: "written", text: "Done." }];
  const answer = (body: unknown, ok = true) => new Response(JSON.stringify(body), { status: ok ? 200 : 502 });
  const send = (async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") sent.push(JSON.parse(String(init.body)));
    return answer(replies.shift());
  }) as typeof fetch;
  const ids = new Map<string, string>();
  expect((await askAgent("Calmer", ids, () => undefined, 0, send))?.text).toBe("Done.");
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]!);
  expect(ids.size).toBe(0);

  const lost = (async () => answer({ state: "stopped", message: "Workbench did not answer." }, false)) as unknown as typeof fetch;
  await askAgent("Calmer", ids, () => undefined, 0, lost);
  const kept = ids.get("Calmer");
  await askAgent("Calmer", ids, () => undefined, 0, lost);
  expect(ids.get("Calmer")).toBe(kept!);
});

test("an older question cannot change how the newest one says it is going", async () => {
  const shown: string[] = [], line = statusLine((words) => shown.push(words), 5);
  const first = line("reading A");
  first("A failed", true);
  const second = line("reading B");
  first("", false);
  await new Promise((go) => setTimeout(go, 15));
  expect(shown).toEqual(["reading A", "A failed", "reading B"]);
  second("");
  expect(shown.at(-1)).toBe("");
});
