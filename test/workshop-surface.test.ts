import { expect, test } from "bun:test";
import type { Access, WorkshopCaller } from "../src/adapters/workshop.ts";
import { askForSurface, surfaceAnswer } from "../src/adapters/workshop-surface.ts";

const run = { correlationId: "session:horizon-surface-1", status: "completed", waiting: false, error: null, text: "```surface\n{}\n```" };
const ready = (client: Partial<WorkshopCaller>): Access => ({ kind: "ready", client: { invoke: async () => null, ...client } });

test("a surface is asked for in a session of its own, in a workspace that exists", async () => {
  const sent: { sessionId: string; workspaceId: string; message: string }[] = [];
  const access = ready({ readRows: async () => [{ key: "choices" }, { key: "record/ws-1" }], startAsk: async (r) => (sent.push(r), "run-1") });
  expect(await askForSurface(access, "Calmer")).toEqual({ state: "writing", run: "run-1" });
  expect(sent[0]).toMatchObject({ workspaceId: "ws-1", message: "Calmer" });
  expect(sent[0]!.sessionId).toStartWith("horizon-surface-");
  expect((await askForSurface(ready({ readRows: async () => [], startAsk: async () => "x" }), "Calmer")).state).toBe("stopped");
  expect(await askForSurface({ kind: "not_connected", why: "not_set_up", words: "Not set up." }, "Calmer")).toEqual({ state: "stopped", message: "Not set up." });
});

test("only runs asked for here can be read, and only a finished one has an answer", async () => {
  const at = (over: Partial<typeof run> | null) => surfaceAnswer(ready({ readRun: async () => over && { ...run, ...over } }), "run-1");
  expect(await at({})).toEqual({ state: "written", text: run.text });
  expect(await at({ correlationId: "session:someone-else" })).toEqual({ state: "stopped", message: "There is no such request." });
  expect((await at(null)).state).toBe("stopped");
  expect((await at({ status: "running", text: "" })).state).toBe("writing");
  expect((await at({ status: "failed" })).state).toBe("stopped");
  expect((await at({ status: "waiting", waiting: true })).state).toBe("stopped");
  expect((await at({ text: "" })).state).toBe("stopped");
});
