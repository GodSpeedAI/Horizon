/** S2a (#79) in Chromium: arrange a case by pointer and by keyboard, look at Details, reload, restart, second browser. */
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { createApplication, type HorizonApplication } from "../src/app.ts";
import { ARRANGEMENT_COLLECTION } from "../src/capabilities/arrangement.ts";
import { removeFromCase, saveNote } from "../src/capabilities/notes.ts";
import { horizonDocument, writeConfig } from "./support/config.ts";

function chromePath(): string | null {
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(cache)) return null;
  for (const entry of readdirSync(cache).filter((name) => name.startsWith("chromium_headless_shell-")).sort().reverse()) {
    const path = join(cache, entry, "chrome-headless-shell-linux64", "chrome-headless-shell");
    if (existsSync(path)) return path;
  }
  return null;
}
const binary = chromePath();
if (binary === null) console.warn("board-e2e skipped (NOT_RUN): no Chromium build in the Playwright cache");
const CASES = [{ case_ref: "case:board", purpose: "Harbour watch" }, { case_ref: "case:other", purpose: "Other errand" }];

/** The screen as it is in this checkout, built once for each test process: never missing, never an older one. */
let built = false;
function buildDesk(): void {
  if (built) return;
  const run = Bun.spawnSync(["bun", "run", "build:desk"], { cwd: join(import.meta.dir, "..") });
  if (run.exitCode !== 0) throw new Error(`build:desk failed: ${run.stderr.toString().slice(-400)}`);
  built = true;
}

async function start(root: string) {
  buildDesk();
  const configPath = await writeConfig(join(root, "horizon.toml"), horizonDocument({ storePath: join(root, "app.sqlite"), secretPath: join(root, "launch.secret") }));
  const saved = { a: process.env.HORIZON_AGENT_KEY_FILE, s: process.env.HORIZON_SECRET_FILE };
  process.env.HORIZON_AGENT_KEY_FILE = join(root, "agent.key");
  process.env.HORIZON_SECRET_FILE = join(root, "launch.secret");
  const app: HorizonApplication = await createApplication({ configPath, deskRoot: join(root, "desk") });
  let code = "";
  const server = app.startServer(0, { launch: (handoff) => { code = handoff.code; } });
  await app.migrated;
  return {
    app, store: app.runtime.runtime.store, who: { tenant: app.caller.tenant, operator: app.caller.actor.id }, url: `http://127.0.0.1:${server.port}/desk`, code: () => code,
    stop: async () => {
      await server.stop(true);
      await app.close();
      for (const [key, value] of [["HORIZON_AGENT_KEY_FILE", saved.a], ["HORIZON_SECRET_FILE", saved.s]] as const) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    },
  };
}
const rowsOf = (root: string, like: string): string => {
  const db = new Database(join(root, "app.sqlite"), { readonly: true });
  try { return JSON.stringify(db.query("SELECT collection, id, version, value FROM records WHERE collection LIKE ? ORDER BY 1, 2").all(like)); } finally { db.close(); }
};
async function open(context: BrowserContext, url: string, code: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(url);
  const box = page.getByLabel("Pairing code");
  if (await box.waitFor({ timeout: 4_000 }).then(() => true, () => false)) { await box.fill(code); await box.press("Enter"); }
  return page;
}
const shown = (page: Page): Promise<string[][]> => page.evaluate(() => [...document.querySelectorAll("[data-board-column]")].map((column) => [...column.querySelectorAll("[data-board-item]")].map((item) => (item as HTMLElement).innerText.split(" ·")[0]!)));
const focused = (page: Page): Promise<string | null> => page.evaluate(() => document.activeElement?.getAttribute("data-board-item") ?? null);

describe.skipIf(binary === null)("a case arrangement in the browser", () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch({ executablePath: binary!, headless: true }); });
  afterAll(async () => { await browser?.close(); });

  for (const mode of ["pointer", "keyboard"] as const) {
    test(`by ${mode}`, async () => {
      const root = mkdtempSync(join(tmpdir(), "board-"));
      let desk = await start(root);
      const contexts = [await browser.newContext({ viewport: { width: 1440, height: 900 } }), await browser.newContext({ viewport: { width: 700, height: 900 } })];
      try {
        for (const one of CASES) await desk.store.commit({ appends: [], records: [{ collection: "horizon-cases", id: one.case_ref, expectedVersion: 0, value: { ...one, opened_at: new Date().toISOString(), ...desk.who } }] });
        const ids: Record<string, string> = {};
        for (const body of ["Alpha", "Beta", "Gamma", ...Array.from({ length: 24 }, (_, i) => `Filler ${i}`)]) ids[body] = (await saveNote(desk.store, { ...desk.who, input: { body, case_ref: CASES[0]!.case_ref }, now: new Date(), timeZone: "UTC" })).note_id;
        const notes = rowsOf(root, "horizon-note%");
        const rev = (): number => Number(/\\"rev\\":(\d+)/.exec(rowsOf(root, ARRANGEMENT_COLLECTION))?.[1] ?? 0);
        const page = await open(contexts[0]!, desk.url, desk.code());
        const item = (name: string) => page.locator(`[data-board-item="${ids[name]}"]`);
        const press = async (target: ReturnType<Page["locator"]>): Promise<void> => {
          await target.waitFor({ timeout: 15_000 });
          if (mode === "pointer") return target.click();
          for (let i = 0; i < 200 && !(await target.evaluate((el) => el === document.activeElement)); i += 1) {
            // Tab belongs to the writing box while one is in it; Esc leaves it, as it says there.
            if (await page.evaluate(() => document.activeElement?.closest('form[aria-label="Composer"]') !== null && document.activeElement?.tagName === "TEXTAREA")) await page.keyboard.press("Escape");
            await page.keyboard.press("Tab");
          }
          expect(await target.evaluate((el) => el === document.activeElement)).toBe(true);
          await page.keyboard.press("Enter");
        };
        await press(page.getByRole("button", { name: /^Harbour watch/ }).first());
        await press(page.getByRole("button", { name: "Work on this case" }));
        await item("Alpha").waitFor({ timeout: 10_000 });

        /** To a column, above `before`, or at its end; `drop: false` only looks and then cancels. */
        const move = async (name: string, column: number, before: string | null, drop = true): Promise<void> => {
          const from = rev();
          if (mode === "pointer") {
            const target = before === null ? page.locator(`[data-board-column="${column}"]`) : item(before);
            await item(name).scrollIntoViewIfNeeded();
            const a = (await item(name).boundingBox())!;
            await page.mouse.move(a.x + 20, a.y + 10);
            await page.mouse.down();
            await page.mouse.move(a.x + 40, a.y + 20, { steps: 3 });
            const b = (await target.boundingBox())!;
            await page.mouse.move(b.x + 30, before === null ? b.y + b.height - 4 : b.y + 3, { steps: 4 });
            await page.locator(".board-here").waitFor();
            expect(rev()).toBe(from);
            if (drop) await page.mouse.up();
            else { await page.mouse.move(2, 2); await page.mouse.up(); }
          } else {
            await item(name).focus();
            await page.keyboard.press("m");
            await page.locator(".board-here").waitFor();
            for (let i = 0; i < 3; i += 1) await page.keyboard.press("ArrowLeft");
            for (let i = 0; i < column; i += 1) await page.keyboard.press("ArrowRight");
            for (let i = 0; i < 30; i += 1) await page.keyboard.press("ArrowUp");
            const there = (await shown(page))[column]!.filter((words) => words !== name);
            for (let i = 0; i < (before === null ? there.length : there.indexOf(before)); i += 1) await page.keyboard.press("ArrowDown");
            expect(rev()).toBe(from);
            await page.keyboard.press(drop ? "Enter" : "Escape");
          }
          await page.locator(".board-here").waitFor({ state: "detached" });
          if (!drop) return void expect(rev()).toBe(from);
          await page.locator(`.board[data-board-rev="${from + 1}"]`).waitFor({ timeout: 10_000 });
          expect(rev()).toBe(from + 1);
          expect(await focused(page)).toBe(ids[name]!); // the focus is on the moved item
        };
        await move("Alpha", 0, null);
        await move("Beta", 0, null);
        await move("Gamma", 2, null);
        await move("Gamma", 0, "Beta");
        await move("Alpha", 2, null, false);
        expect(await shown(page)).toEqual([["Alpha", "Gamma", "Beta"], [], []]);
        expect(rowsOf(root, "horizon-note%")).toBe(notes);

        if (process.env.S2A_OUT) { mkdirSync(process.env.S2A_OUT, { recursive: true }); await page.screenshot({ path: join(process.env.S2A_OUT, `${mode}.png`) }); }

        // Details: an unsaved edit, the selected item and the scroll position all stay.
        await press(item("Beta"));
        const details = page.locator('[data-selected="note"]');
        await details.filter({ hasText: "Beta" }).waitFor();
        await details.getByRole("button", { name: "Edit" }).first().click();
        await details.getByRole("textbox").first().fill("Beta, not saved yet");
        await page.locator(".board-area").evaluate((el) => { el.scrollTop = 60; });
        await item("Alpha").evaluate((el) => (el as HTMLElement).click());
        await details.filter({ hasText: "Alpha" }).waitFor();
        await item("Beta").evaluate((el) => (el as HTMLElement).click());
        expect(await details.getByRole("textbox").first().inputValue()).toBe("Beta, not saved yet");
        expect(await page.locator(".board-area").evaluate((el) => el.scrollTop)).toBe(60);
        await details.getByRole("button", { name: "Cancel" }).click();
        await page.getByRole("button", { name: "Hide inspector" }).click();
        expect(await focused(page)).toBe(ids.Beta!);

        // What is written while working on a case goes to that case, not to the one opened last.
        const box = page.getByRole("textbox", { name: "Write" });
        await box.fill("Written at the board");
        await box.press("Enter");
        await page.locator(".board-waiting").getByText("Written at the board").waitFor({ timeout: 10_000 });

        // Esc leaves the writing box, each time, for the item worked on. An open edit in Details stays.
        for (let i = 0; i < 2; i += 1) {
          await box.focus();
          await page.keyboard.press("Escape");
          await page.waitForFunction(() => document.activeElement?.hasAttribute("data-board-item"), undefined, { timeout: 5_000 });
        }

        // A change from elsewhere during a move: the move goes on, and dropping it is refused with the present arrangement.
        await item("Alpha").focus();
        await page.keyboard.press("m");
        const other = await page.evaluate(async ([note_id, expected_rev]) => (await fetch("/desk/board/place", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ case_ref: "case:board", note_id, column: 1, index: 0, expected_rev }) })).json(), [ids.Gamma!, rev()] as const) as { ok: boolean };
        expect(other.ok).toBe(true);
        await page.locator(`.board[data-board-rev="${rev()}"]`).waitFor({ timeout: 10_000 });
        expect(await page.locator(".board-here").count()).toBe(1);
        expect(await focused(page)).toBe(ids.Alpha!);
        const settled = rowsOf(root, ARRANGEMENT_COLLECTION);
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("Enter");
        await page.locator(".board-said").filter({ hasText: "another screen" }).waitFor();
        expect(rowsOf(root, ARRANGEMENT_COLLECTION)).toBe(settled);
        const expected = [["Alpha", "Beta"], ["Gamma"], []];
        expect(await shown(page)).toEqual(expected);

        // Reload and restart: the same arrangement and, in this browser, the same scroll position.
        await page.locator(".board-area").evaluate((el) => { el.scrollTop = 45; });
        await Bun.sleep(100);
        await page.reload();
        await item("Alpha").waitFor({ timeout: 15_000 });
        expect(await shown(page)).toEqual(expected);
        expect(await page.locator(".board-area").evaluate((el) => el.scrollTop)).toBe(45);
        await page.close();
        await desk.stop();
        desk = await start(root);

        // A second browser, narrow: the arrangement comes along, the scroll position does not. Everything can be moved.
        const second = await open(contexts[1]!, desk.url, desk.code());
        await second.getByRole("button", { name: "Days, cases and tags" }).click();
        await second.getByRole("button", { name: /^Harbour watch/ }).first().click();
        await second.getByRole("button", { name: "Work on this case" }).click();
        await second.locator(`[data-board-item="${ids.Alpha}"]`).waitFor({ timeout: 10_000 });
        expect(await shown(second)).toEqual(expected);
        expect(await second.locator(".board-area").evaluate((el) => el.scrollTop)).toBe(0);
        expect(await second.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
        await second.locator(`[data-board-item="${ids.Beta}"]`).focus();
        for (const key of ["m", "ArrowRight", "ArrowRight", "Enter"]) await second.keyboard.press(key);
        await second.locator(".board-said").filter({ hasText: "Placed in column 3" }).waitFor();
        expect(await shown(second)).toEqual([["Alpha"], ["Gamma"], ["Beta"]]);
        expect(JSON.parse(JSON.parse(rowsOf(root, ARRANGEMENT_COLLECTION))[0].value).columns).toEqual([[ids.Alpha], [ids.Gamma], [ids.Beta]]);

        // A note taken off the case has no words here. A late answer for this case does not reach another.
        await removeFromCase(desk.store, { ...desk.who, noteId: ids.Gamma!, caseRef: CASES[0]!.case_ref, now: new Date() });
        await second.locator(`[data-board-item="${ids.Gamma}"]`).filter({ hasText: "Not available" }).waitFor({ timeout: 10_000 });
        let release = (): void => {};
        const held = new Promise<void>((resolve) => { release = resolve; });
        // Taken off by keyboard: the focus stays on the note, now among those not placed.
        await second.locator(`li:has([data-board-item="${ids.Beta}"]) [data-board-off]`).focus();
        await second.keyboard.press("Enter");
        await second.locator(`.board-waiting [data-board-item="${ids.Beta}"]`).waitFor();
        await second.waitForFunction((id) => document.activeElement?.getAttribute("data-board-item") === id, ids.Beta!);
        // Being moved by keyboard while another screen places the same note: the move goes on, with the focus on it.
        await second.keyboard.press("m");
        await second.evaluate(async ([note_id, expected_rev]) => { await fetch("/desk/board/place", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ case_ref: "case:board", note_id, column: 2, index: 0, expected_rev }) }); }, [ids.Beta!, rev()] as const);
        await second.locator(`[data-board-column="2"] [data-board-item="${ids.Beta}"]`).waitFor({ timeout: 10_000 });
        expect(await focused(second)).toBe(ids.Beta!);
        expect(await second.locator(".board-here").count()).toBe(1);
        await second.keyboard.press("Escape");
        await second.locator(".board-here").waitFor({ state: "detached" });
        // Words begun for one case are not saved to another without being told.
        const line = second.getByRole("textbox", { name: "Write" });
        await line.fill("Begun at the harbour");
        await second.route("**/desk/board/read", async (route) => { if ((route.request().postData() ?? "").includes("case:board")) await held; await route.continue().catch(() => {}); });
        await Bun.sleep(3_300); // a read for this case is now under way and held back
        await second.getByRole("button", { name: "Back to the desk" }).click();
        const lists = second.getByRole("button", { name: "Days, cases and tags" });
        if ((await lists.getAttribute("aria-expanded")) === "false") await lists.click();
        await second.getByRole("button", { name: /^Other errand/ }).first().click();
        await second.getByRole("button", { name: "Work on this case" }).click();
        await second.locator('.board[aria-label="Case Other errand"]').waitFor({ timeout: 10_000 });
        release();
        await Bun.sleep(600);
        expect(await second.locator('.board[aria-label="Case Other errand"]').count()).toBe(1);
        expect(await second.locator("[data-board-item]").count()).toBe(0);
        // A reload brings back the words and the case they were begun for.
        await second.reload();
        await second.locator('.board[aria-label="Case Other errand"]').waitFor({ timeout: 10_000 });
        expect(await line.inputValue()).toBe("Begun at the harbour");
        await line.press("Enter");
        await second.getByText("You began this for Harbour watch").first().waitFor();
        expect(rowsOf(root, "horizon-note%")).not.toContain("Begun at the harbour");
        await line.press("Enter");
        await second.locator(".board-waiting").getByText("Begun at the harbour").waitFor({ timeout: 10_000 });
        if (process.env.S2A_OUT) {
          mkdirSync(process.env.S2A_OUT, { recursive: true });
          writeFileSync(join(process.env.S2A_OUT, `${mode}.json`), `${JSON.stringify({ run: mode, ran_at: new Date().toISOString(), commit: Bun.spawnSync(["git", "rev-parse", "HEAD"]).stdout.toString().trim(), clean: Bun.spawnSync(["git", "status", "--porcelain"]).stdout.toString().trim() === "", passed: true, outcome: "every assertion of test/board-e2e.test.ts held", arrangement_revisions: rev() }, null, 2)}\n`);
        }
      } catch (error) {
        for (const [i, one] of contexts.flatMap((c) => c.pages()).entries()) await one.screenshot({ path: join(root, `failed-${i}.png`) }).catch(() => {});
        console.log(`kept: ${root}`);
        throw error;
      } finally {
        for (const context of contexts) await context.close();
        await desk.stop();
      }
      rmSync(root, { recursive: true, force: true });
    }, 100_000);
  }
});
