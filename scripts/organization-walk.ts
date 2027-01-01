#!/usr/bin/env bun
/**
 * Walks the organization journeys as a person does and writes what each one costs them.
 *
 *   bun run organization:walk <Workbench checkout> [--out DIR] [--only A,R2] [--pictures]
 *     [--horizon CHECKOUT] [--root SEEDED_DIR] [--background]     (used by scripts/ux10-measure.ts)
 *
 * The limits it is read against are in docs/design/organization-experience/README.md. No outside AI model is called: a
 * stand-in on this computer gives the answers an AI worker would, and every journey that used it says so.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
import type { Locator } from "playwright-core";
import { seed, startRig, until } from "../test/support/organization-rig.ts";
import { buildDesk } from "./build-desk.ts";
import { background } from "./ux10-background.ts";

const option = (name: string): string | undefined => { const n = process.argv.indexOf(`--${name}`); return n < 0 ? undefined : process.argv[n + 1]; };
const [checkout] = process.argv.slice(2);
if (!checkout || checkout.startsWith("--")) { console.error("usage: bun run organization:walk <Workbench checkout> [--out DIR] [--only A,R2] [--pictures]"); process.exit(2); }
let work: Awaited<ReturnType<typeof background>> | undefined;
const OUT = resolve(option("out") ?? join(import.meta.dir, "../tmp/organization-walk")), only = option("only")?.split(","), pictures = process.argv.includes("--pictures");
mkdirSync(OUT, { recursive: true });

/** What the stand-in answers: a plan for the first team that looks after the subject, in the form the desk asked for. */
const answers = async (question: string): Promise<string> => {
  await Bun.sleep(1500);
  const team = /(\d+)\. GodSpeed AI product/.exec(question)?.[1] ?? "0";
  return JSON.stringify({ parts: [{ team: Number(team), kind: "case", title: "Find why the page is slow", text: "Find the likely cause of the slow organization page and propose one small change.", done_when: ["One cause is named", "One small change is proposed"], because: "It looks after every change to the desk", serves: null, owner: null, daily_at: null }], nobody: [] });
};

interface Cost { actions: number; fields: number; letters: number; pages: number; codes: number; remember: string[]; firstSign: number[]; waits: number[]; ms: number; ok: boolean; note: string }
const horizon = option("horizon"), root = option("root");
if (!horizon) await buildDesk();
const t0 = Date.now(), rig = await startRig(checkout, { answers, ...(horizon ? { horizon } : {}), ...(root ? { root } : {}) }), { page } = rig, noise: string[] = [], results: Record<string, Cost & { title: string }> = {}, times: Record<string, number> = {};
let now: Cost | null = null;
page.on("pageerror", (e) => noise.push(e.message)); page.on("console", (m) => { if (m.type() === "error") noise.push(`${m.text()} ${m.location().url.replace(/^https?:..[^/]+/, "")}`); });
// When the page first changed after the last thing the person did.
await page.addInitScript(() => {
  const w = window as unknown as { __did: number; __sign: number };
  w.__did = 0; w.__sign = 0;
  for (const kind of ["pointerdown", "keydown", "change"]) addEventListener(kind, () => { w.__did = performance.now(); w.__sign = 0; }, true);
  new MutationObserver(() => { if (w.__did && !w.__sign) w.__sign = performance.now(); }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
});
const sign = async (): Promise<void> => { await page.waitForFunction(() => (window as unknown as { __sign: number }).__sign > 0, undefined, { timeout: 5000 }).catch(() => undefined); const ms = await page.evaluate(() => { const w = window as unknown as { __did: number; __sign: number }; return w.__sign ? w.__sign - w.__did : 5000; }); now?.firstSign.push(Math.round(ms)); };
const press = async (what: Locator): Promise<void> => { await what.click(); if (now) now.actions++; await sign(); };
const type = async (what: Locator, words: string): Promise<void> => { await what.fill(words); if (now) { now.actions++; now.fields++; now.letters += words.length; } };
const pick = async (what: Locator, value: string): Promise<void> => { await what.selectOption(value); if (now) now.actions++; };
const pageTurned = (): void => { if (now) now.pages++; };
const see = async (what: Locator, ms = 20_000): Promise<void> => { const at = Date.now(); await what.first().waitFor({ timeout: ms }); now?.waits.push(Date.now() - at); };
const button = (name: string | RegExp): Locator => page.getByRole("button", { name, ...(typeof name === "string" ? { exact: true } : {}) });
const home = async (view = "today"): Promise<void> => { await page.reload(); await page.locator(".desk .status-bar").waitFor(); await page.locator(`.nav [data-view="${view}"]`).click(); };
const shot = async (name: string): Promise<void> => {
  if (!pictures) return;
  // The pictures are kept with the design notes, so this computer's own name is not in them.
  await page.evaluate((name) => { const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.nodeValue?.includes(name)) n.nodeValue = n.nodeValue.replaceAll(name, "desk"); }, hostname());
  for (const [wide, width, height] of [["wide", 1440, 1000], ["narrow", 390, 844]] as const) for (const theme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height }); await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
    await page.waitForTimeout(150);
    await page.screenshot({ path: join(OUT, `${name}-${wide}-${theme}.jpg`), type: "jpeg", quality: 62, fullPage: wide === "narrow" });
  }
  await page.setViewportSize({ width: 1440, height: 900 }); await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
};
/** Something that needs a code: pressed, then the code typed on the terminal. It goes on by itself. */
const withCode = async (what: () => Locator): Promise<void> => { const from = rig.mark(); await press(what()); await rig.typeCode(from); if (now) now.codes++; };
const walk = async (id: string, title: string, from: string, steps: (cost: Cost) => Promise<void>): Promise<void> => {
  if (only && !only.includes(id)) return;
  await home(from);
  const cost: Cost = { actions: 0, fields: 0, letters: 0, pages: 0, codes: 0, remember: [], firstSign: [], waits: [], ms: 0, ok: false, note: "" }, at = Date.now();
  now = cost;
  try { await steps(cost); cost.ok = true; } catch (error) { cost.note = `${cost.note} ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`.trim(); await page.screenshot({ path: join(OUT, `${id}-stopped.png`) }); }
  now = null; cost.ms = Date.now() - at; results[id] = { title, ...cost };
  console.log(`${id} ${cost.ok ? "ok" : "NOT DONE"} ${title}: ${cost.actions} actions, ${cost.fields} fields, ${cost.pages} pages, ${cost.codes} codes, first sign ${Math.max(0, ...cost.firstSign)} ms, longest wait ${Math.max(0, ...cost.waits)} ms${cost.remember.length ? `, remember: ${cost.remember.join("; ")}` : ""}${cost.note ? ` | ${cost.note}` : ""}`);
};
const timed = async (name: string, act: () => Promise<unknown>, shown: Locator): Promise<void> => { const at = performance.now(); await act(); await shown.first().waitFor(); times[name] = Math.round(performance.now() - at); };

try {
  // A seeded folder already holds the teams the journeys use.
  if (!root) await seed(rig);
  if (process.argv.includes("--background")) work = await background(rig.go);
  console.log(`ready after ${Date.now() - t0} ms`);
  const team = (name: string): Locator => page.locator(".org-open", { hasText: `GodSpeed AI ${name}` }).first(), line = (title: string): Locator => page.locator(".org-teams .link", { hasText: title }).first(), row = (title: string): Locator => page.locator(".org-duty", { hasText: title }).first(), inRow = (title: string, name: string): Locator => row(title).getByRole("button", { name, exact: true });
  const start = async (): Promise<void> => { await press(page.locator('.nav [data-view="organization"]')); pageTurned(); await see(page.locator("#org-teams")); };
  /** A responsibility from anywhere: the organization, then its own line there. */
  const openDuty = async (title: string): Promise<void> => { await start(); await press(line(title)); pageTurned(); await see(row(title).locator(".org-promise")); };

  // ── how long things take ──
  await timed("open the desk", () => page.reload(), page.locator(".desk .status-bar"));
  await timed("switch to Needs you", () => page.locator('.nav [data-view="decide"]').click(), page.locator("#decide-h"));
  await timed("switch to Organization", () => page.locator('.nav [data-view="organization"]').click(), team("operations"));
  await shot("1-organization-start");
  await timed("open a team, at its work", () => team("operations").click(), page.locator("#org-duties"));
  await shot("2-team-at-work");
  await home("decide"); await page.locator(".decision-card").first().waitFor(); await shot("3-needs-you");
  await page.locator('.decision-card [data-choice="accept"]').first().click(); await page.locator(".preview").waitFor(); await shot("4-needs-you-preview");
  await home("today"); await shot("0-today");

  // ── the responsibility journeys ──
  await walk("R1", "Answer something that needs me", "today", async () => {
    await press(page.locator('.nav [data-view="decide"]')); pageTurned(); await see(page.locator(".decision-card"));
    const card = page.locator(".decision-card").first(), id = await card.getAttribute("data-card-id");
    await press(card.locator('[data-choice="accept"]')); await see(page.locator("[data-confirm]")); await press(page.locator("[data-confirm]"));
    await page.locator(`[data-card-id="${id}"]`).waitFor({ state: "detached", timeout: 20_000 });
  });
  await walk("R2", "Set up a standing responsibility", "today", async () => {
    await start(); await press(team("product")); pageTurned(); await see(button("Add")); await press(button("Add"));
    await type(page.getByLabel(/^Say it in your own words/), "Every Monday at 9 look at the open defects and name the oldest three."); await see(page.locator(".org-reads")); await shot("5-new-responsibility");
    await withCode(() => button("Start it")); await see(page.getByText("Started."));
  });
  await walk("R3", "See what a responsibility promises and whether it is well", "today", async () => { await openDuty("Keep the disk from filling up"); await shot("6-responsibility"); });
  await walk("R4", "Pause a responsibility and let it go on", "today", async () => { await openDuty("Keep the disk from filling up"); await press(inRow("Keep the disk from filling up", "Pause")); await see(inRow("Keep the disk from filling up", "Resume")); await press(inRow("Keep the disk from filling up", "Resume")); await see(inRow("Keep the disk from filling up", "Pause")); });
  await walk("R7", "Understand what went wrong and get going again", "today", async () => {
    await press(page.locator('.nav [data-view="decide"]')); pageTurned(); const card = page.locator('.decision-card:has(strong[data-need="blocked"])').first(); await see(card); const id = await card.getAttribute("data-card-id");
    await press(card.locator('[data-choice="accept"]')); await see(page.locator("[data-confirm]")); await press(page.locator("[data-confirm]")); await see(page.locator("[data-decide-note].notice"));
    await page.locator(`[data-card-id="${id}"]`).waitFor({ state: "detached", timeout: 20_000 });
  });
  await walk("R5", "Change a responsibility", "today", async () => {
    await openDuty("Keep the disk from filling up"); await press(inRow("Keep the disk from filling up", "Change")); await type(page.getByLabel("Cases a day"), "2"); await see(page.locator(".org-diff")); await shot("10-change");
    await press(button("Write the change down")); await see(button("Use the new one")); await shot("11-change-proposed"); await withCode(() => button("Use the new one")); await see(page.getByText(/^Changed\./), 30_000);
  });
  await walk("R6", "See what would happen if one were paused", "today", async () => { await openDuty("Keep the disk from filling up"); await press(inRow("Keep the disk from filling up", "What if…")); await press(button("it were paused")); await see(page.locator("[data-hypothetical]")); await shot("12-what-if"); });
  await walk("C", "Notice that two teams would do the same", "today", async () => { await rig.duty("operations", "Watch the disk as well", "Look at the same disk.", { watches: [{ kind: "event", source: "this-computer", type: "disk.measured", when: null }] }, false); await openDuty("Watch the disk as well"); await see(page.getByText(/already looks after this/)); await shot("8-overlap"); });
  await walk("R8", "End a responsibility, and set it up again", "today", async () => {
    await openDuty("Keep the disk from filling up"); await press(inRow("Keep the disk from filling up", "End it")); await press(button("End it for good")); await see(page.getByText(/ended just now$/));
    await press(page.getByText(/ended just now$/));
    const endedRow = page.locator('.org-duty[data-state="ended"]').first();
    if ((await endedRow.getAttribute("open")) === null) await press(endedRow.locator("summary").first());
    await press(button("Set it up again").first()); await see(page.locator(".org-reads"));
  });
  await walk("R9", "Go from a decision to the team, its work and evidence, and back", "decide", async () => {
    const card = page.locator(".decision-card", { has: page.locator("[data-to-work]") }).first(); await see(card); const id = await card.getAttribute("data-card-id");
    await press(card.locator("[data-to-work]")); pageTurned(); await see(page.locator(".org-case[open], .org-duty[open]")); await shot("13-from-decision"); await press(button("Back to Needs You")); pageTurned(); await see(page.locator(`[data-card-id="${id}"][data-highlight="true"]`));
  });
  // ── the seven ──
  await walk("A", "Say what I want and have a team take it (stand-in for the AI worker)", "today", async () => {
    await start(); await type(page.locator("#org-want-words"), "The organization page feels slow. I want to know why, and one small change proposed."); await press(button("Go")); await see(button("Give it to them"), 40_000); await shot("7-direction"); await press(button("Give it to them")); await see(page.getByText(/^Given to/));
  });
  await walk("B", "Ask what needs me, in my own words", "today", async () => { await start(); await type(page.locator("#org-want-words"), "Tell me what needs my attention"); await press(button("Go")); await see(page.locator(".org-shown h3")); await shot("14-needs-me"); });
  await walk("D", "Let another machine give us work", "today", async (cost) => {
    await start(); await press(page.getByText("Teams on other machines")); await press(button("Let another machine give you work"));
    await type(page.getByLabel("Who is it for"), "Research lab"); await type(page.getByLabel("Where they reach this machine"), "http://127.0.0.1:9"); await withCode(() => button("Make the code")); cost.remember.push("the address of this machine"); const code = page.getByLabel("Invitation code"), bad = page.locator('.org-said[data-tone="bad"]'); await see(code.or(bad)); if (await bad.count()) throw new Error(await bad.first().innerText()); if (!(await code.inputValue().catch(() => code.innerText())).trim()) throw new Error("No invitation code was made.");
  });
  await walk("F", "Have the organization find a simpler way", "today", async () => { await start(); await press(team("operations")); pageTurned(); await press(button("Look for a simpler way")); await see(page.locator('.org-said[data-tone="ok"]')); });
  await walk("G", "See what the whole organization is doing", "today", async () => { await start(); await see(page.locator("[data-sum]")); });
  // E stops Workbench on purpose, so the work going on ends here and is judged on what it did until now.
  if (work) { if (!(await work.stop())) { console.error("background work did not keep up: this run does not count"); process.exitCode = 1; } work = undefined; }
  await walk("E", "Workbench stops, and comes back", "organization", async () => {
    await rig.killWorkbench(); await press(team("operations")); await see(button("Try again"), 40_000); await shot("9-lost");
    await rig.startWorkbench(); await press(button("Try again").first()); await see(page.locator("#org-duties"), 40_000);
  });
} catch (error) { console.error(error); process.exitCode = 1; await page.screenshot({ path: join(OUT, "stopped.png") }).catch(() => undefined); } finally {
  try {
    writeFileSync(join(OUT, "walk.json"), `${JSON.stringify({ at: new Date().toISOString(), times, results }, null, 1)}\n`); console.log(JSON.stringify(times)); if (noise.length) console.log(`the page complained ${noise.length} times: ${[...new Set(noise)].slice(0, 6).join(" | ").slice(0, 1200)}`);
  
  } finally { await rig.stop(); console.log(`${Date.now() - t0} ms in all`); }
}
process.exit(process.exitCode ?? 0);
