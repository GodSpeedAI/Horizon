import { expect, test } from "bun:test";
import type { Access, WorkshopCaller } from "../src/adapters/workshop.ts";
import { agentWork } from "../src/adapters/workshop-trajectory.ts";
import { startDeskApp } from "./support/desk-app.ts";

const one = { id: "assignment:a", title: "Fix the total", state: "done", kind: "assignment", actors: ["Builder"] };

test("the desk reads agent work through Workbench's three reads and nothing else", async () => {
  const asked: [string, unknown][] = [];
  const client: Partial<WorkshopCaller> = { invoke: async (capability, input) => { asked.push([capability, input]); return (capability === "trajectory.list" ? { trajectories: [one] } : capability === "trajectory.read" ? { trajectory: { ...one, things: [] } } : { got: "whole" }) as never; } };
  const access = { kind: "ready", client } as Access, at = (q: string) => agentWork(access, new URLSearchParams(q));
  expect(await at("")).toMatchObject({ state: "read", work: [one] });
  expect(await at("id=assignment:a")).toMatchObject({ state: "opened", trajectory: { id: "assignment:a" } });
  expect(await at("run=r&event=e")).toEqual({ state: "step", got: "whole" });
  // A name that is not one of Workbench's is not passed on.
  expect((await at("id=../secrets")).state).toBe("stopped");
  expect(asked).toEqual([["trajectory.list", {}], ["trajectory.read", { id: "assignment:a" }], ["trajectory.step", { runId: "r", eventId: "e" }]]);
  expect(await agentWork({ kind: "not_connected", why: "not_set_up", words: "Not set up." }, new URLSearchParams())).toEqual({ state: "stopped", message: "Not set up." });
});

test("agent work stays hidden when Presenting is on, also when it is turned on during the read", async () => {
  let base = "", turnOn = false;
  const present = (on: string) => fetch(`${base}/desk/presenting`, { method: "POST", redirect: "manual", body: new URLSearchParams({ on, return: "" }) });
  const app = await startDeskApp({ workshop: () => ({ kind: "ready", client: { invoke: async () => { if (turnOn) await present("1"); return { trajectories: [one] } as never; } } }) });
  base = app.base;
  try {
    expect(await app.get("/desk/agent-work")).toMatchObject({ state: "read", work: [{ title: "Fix the total" }] });
    turnOn = true;
    const late = await fetch(`${base}/desk/agent-work`);
    expect([late.status, await late.text()]).toEqual([403, ""]);
    turnOn = false;
    expect((await fetch(`${base}/desk/agent-work`)).status).toBe(403);
  } finally {
    await app.stop();
  }
});
