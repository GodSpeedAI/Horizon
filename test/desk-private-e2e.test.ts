/** In Chromium: work that others may not see leaves the screen the moment the desk refuses to read it, not only when a later look at the state says so. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Route } from "playwright-core";
import { binary, open, start } from "./support/desk-browser.ts";

const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
const link = (part: string) => ({ part, state: "open", words: part });
const rules = { state: "read", assurance: { installed: [], asOf: new Date().toISOString(), clashes: [], proposals: [], decisions: [], work: { more: 0, chains: [{ id: "assignment:1", title: "Secret plan", state: "open", words: "Open", links: ["goal", "rules", "work", "evidence", "kept"].map(link), by: [] }] } } };
const work = { state: "read", work: [{ id: "assignment:1", title: "Secret work", state: "running", kind: "assignment", actors: [], start: Date.now() - 1_000 }] };

describe.skipIf(binary === null)("private reads", () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch({ executablePath: binary!, headless: true }); });
  afterAll(async () => { await browser?.close(); });

  test("what was read before goes when the desk says no, and an earlier answer cannot bring it back", async () => {
    const root = mkdtempSync(join(tmpdir(), "private-")), desk = await start(root), context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      let hidden = false, late: Route | undefined, reads = 0, held: Route[] | undefined;
      const page = await open(context, desk.url, desk.code());
      await page.route("**/desk/agent-work?*", (route) => (hidden ? json(route, 403, { ok: false }) : json(route, 200, work)));
      await page.route("**/desk/assurance", (route) => { reads += 1; if (held) { held.push(route); return; } if (hidden && !late) { late = route; return; } return hidden ? json(route, 403, { ok: false }) : json(route, 200, rules); });
      await page.clock.install();
      await page.locator('[data-view="work"]').click();
      await page.getByText("Secret plan").waitFor({ timeout: 15_000 }); await page.getByText("Secret work").first().waitFor();
      hidden = true;
      // The first read after this hangs, the next one is refused.
      await page.clock.runFor(31_000); await page.clock.runFor(31_000);
      await page.getByText("Secret plan").waitFor({ state: "detached", timeout: 10_000 }); await page.getByText("Secret work").first().waitFor({ state: "detached", timeout: 10_000 });
      expect(await page.getByText("hidden while you are presenting").count()).toBeGreaterThan(0); expect(reads).toBeGreaterThan(2);
      await json(late!, 200, rules); await page.waitForTimeout(300);
      expect(await page.getByText("Secret plan").count()).toBe(0);
      // Two reads are under way. The earlier one is refused, and the later one may not bring it back.
      hidden = false; await page.clock.runFor(31_000); await page.getByText("Secret plan").waitFor({ timeout: 10_000 });
      held = []; await page.clock.runFor(31_000); await page.clock.runFor(31_000); for (let i = 0; i < 100 && held.length < 2; i++) await page.waitForTimeout(50);
      expect(held.length).toBe(2);
      await json(held[0]!, 403, { ok: false }); await page.getByText("Secret plan").waitFor({ state: "detached", timeout: 10_000 });
      await json(held[1]!, 200, rules); await page.waitForTimeout(300);
      expect(await page.getByText("Secret plan").count()).toBe(0);
    } finally { await context.close(); await desk.stop(); rmSync(root, { recursive: true, force: true }); }
  }, 90_000);
});
