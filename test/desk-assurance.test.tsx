/** @jsxImportSource react */
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Access } from "../src/adapters/workshop.ts";
import { assurance, type AssuredPack } from "../src/adapters/workshop-assurance.ts";
import { AssuranceBoard, coming, owed, standings } from "../src/ui/desk/Assurance.tsx";
import { startDeskApp } from "./support/desk-app.ts";

const pack = (id: string, standing: "due" | "broken" | "holding", more: Partial<AssuredPack> = {}): AssuredPack => ({ id, title: id.toUpperCase(), kind: "Law", version: "1.0.0", hash: "sha256:a", mode: "enforce", mandatory: true, by: "operator", at: "2026-12-25T10:00:00Z", scope: { kind: "organization", name: "Everywhere" }, limits: [],
  controls: [{ id: "independent-check", title: "Work is checked", standing, words: standing === "due" ? "Not shown yet" : "A way around it was found", proof: [] }],
  requirements: [{ id: `${id}-1`, title: "x", coverage: "supported", controls: ["independent-check"], why: "y", from: "2027-12-02" }, { id: `${id}-2`, title: "x", coverage: "inapplicable", controls: ["independent-check"], why: "y", from: "2027-12-02" }], ...more });
const said = { installed: [pack("eu", "due"), pack("nist", "broken")], asOf: "2026-12-25T12:00:00Z", clashes: [], proposals: [{ id: "p", effect: "Softens a rule", why: "It is in my way", by: "wb-agent:builder", at: "2026-12-25T10:00:00Z" }], decisions: [{ id: "d", at: "2026-12-25T11:00:00Z", outcome: "refused", words: "No", by: "wb-agent:builder", facts: ["private"] }], tools: [{ private: true }] };

const link = (part: string, state: string) => ({ part, state, words: part, missing: ["private"], digest: "private" });
const followed = { more: 0, chains: [{ id: "assignment:1", title: "Add a total", state: "broken", words: "1 step went ahead against a rule.", links: [link("goal", "holds"), link("rules", "broken"), link("work", "holds"), link("evidence", "open"), link("kept", "open")], by: [{ name: "Claude Code", how: "outside agent", steps: 2 }, { name: "You", how: "person", steps: 1 }] },
  { id: "terminal:1", title: "Commands typed in app", state: "open", words: "x", links: [link("goal", "open"), link("rules", "holds")], by: [] }] };

test("one control owed to several packs is owed once, and a broken one comes first", () => {
  expect(owed(said.installed)).toEqual([expect.objectContaining({ id: "independent-check", standing: "broken", words: "A way around it was found", asked: [{ pack: "EU", ids: ["eu-1"] }, { pack: "NIST", ids: ["nist-1"] }] })]);
  // The worst standing is shown with its own evidence, in whichever order the packs come.
  for (const packs of [said.installed, [...said.installed].reverse()]) expect(standings(packs).filter((c) => c.id === "independent-check").map((c) => c.words)).toEqual(["A way around it was found"]);
  expect(owed([pack("eu", "holding"), pack("lost", "due", { missing: true })])).toEqual([]);
  expect(coming(said.installed, "2026-12-25")).toEqual([{ when: "2027-12-02", pack: "EU", ids: ["eu-1"] }, { when: "2027-12-02", pack: "NIST", ids: ["nist-1"] }]);
  expect(coming(said.installed, "2028-01-01")).toEqual([]);
});

test("the desk shows Workbench's own answer, says what it is not, and passes on only what it shows", async () => {
  const asked: unknown[] = [], a = await assurance({ kind: "ready", client: { invoke: async (...x: unknown[]) => { asked.push(x.slice(0, 2)); return (x[0] === "trajectory.chains" ? followed : said) as never; } } } as unknown as Access);
  if (a.state !== "read") throw new Error("not read");
  expect(asked).toEqual([["assurance.overview", {}], ["trajectory.chains", {}]]); expect(JSON.stringify(a)).not.toContain("private");
  const html = renderToStaticMarkup(<AssuranceBoard a={a.assurance} />);
  for (const words of ["Owed (1)", "Refuses, mandatory", "Softens a rule", "not a certificate", "/workbench/#assurance/decision%3Ad", "From goal to what was kept", "/workbench/#assurance/chain%3Aassignment%3A1", "Rules: Does not hold", "By Claude Code (outside agent), a person.", "One terminal has commands"]) expect(html).toContain(words);
  // Work that cannot be followed does not take the rules with it, and is said to be missing.
  const partly = await assurance({ kind: "ready", client: { invoke: async (name: string) => { if (name === "trajectory.chains") throw new Error("busy"); return said as never; } } } as unknown as Access);
  if (partly.state !== "read") throw new Error("not read");
  expect(partly.assurance.work).toBeUndefined(); expect(renderToStaticMarkup(<AssuranceBoard a={partly.assurance} />)).toContain("could not be followed just now");
  expect(renderToStaticMarkup(<AssuranceBoard a={{ ...partly.assurance, installed: [] }} />)).toContain("could not be followed just now");
  expect(await assurance({ kind: "not_connected", why: "not_set_up", words: "Not set up." })).toEqual({ state: "stopped", message: "Not set up." });
});

test("what is owed stays hidden while presenting", async () => {
  const app = await startDeskApp({ workshop: () => ({ kind: "ready", client: { invoke: async () => said as never } }) });
  try {
    expect(await app.get("/desk/assurance")).toMatchObject({ state: "read" });
    await fetch(`${app.base}/desk/presenting`, { method: "POST", redirect: "manual", body: new URLSearchParams({ on: "1", return: "" }) });
    expect((await fetch(`${app.base}/desk/assurance`)).status).toBe(403);
  } finally { await app.stop(); }
});
