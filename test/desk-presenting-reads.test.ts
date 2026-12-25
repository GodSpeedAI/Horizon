import { expect, test } from "bun:test";
import { startDeskApp } from "./support/desk-app.ts";

test("Presenting turned on during a read keeps the answer here, and a file on another computer is not checked", async () => {
  let base = "";
  const present = (on: string) => fetch(`${base}/desk/presenting`, { method: "POST", redirect: "manual", body: new URLSearchParams({ on, return: "" }) });
  let turnOn = false;
  // Any program will do: an unreadable file is refused before it would be run.
  const before = process.env.COGNATE_REALITYTRACE_BIN;
  process.env.COGNATE_REALITYTRACE_BIN = process.execPath;
  const app = await startDeskApp({
    workshop: () => ({ kind: "ready", client: { invoke: async () => null, readRun: async () => {
      if (turnOn) await present("1");
      return { correlationId: "session:horizon-ask-1", status: "completed", waiting: false, error: null, text: "private words" };
    } } }),
  });
  base = app.base;
  try {
    expect(await app.get("/desk/ask?run=r")).toEqual({ state: "written", text: "private words" });
    const unnamed = await app.post("/desk/ask", { words: "Calmer" });
    expect(unnamed.status).toBe(400);
    const elsewhere = await app.post("/desk/claims", { claim: "It says one", check: { kind: "passage", words: "one", subject: { path: "a.txt", environmentId: "elsewhere" } } });
    expect(elsewhere.status).toBe(422);
    expect(await elsewhere.text()).toContain("could not be read whole");
    turnOn = true;
    const late = await fetch(`${app.base}/desk/ask?run=r`);
    expect(late.status).toBe(403);
    expect(await late.text()).toBe("");
  } finally {
    await app.stop();
    if (before === undefined) delete process.env.COGNATE_REALITYTRACE_BIN;
    else process.env.COGNATE_REALITYTRACE_BIN = before;
  }
});
