/** S2a (#79) in Chromium: arrange a case by pointer and by keyboard, look at Details, reload, restart, second browser. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Locator, type Page } from "playwright-core";
import { ARRANGEMENT_COLLECTION } from "../src/capabilities/arrangement.ts";
import { removeFromCase, saveNote } from "../src/capabilities/notes.ts";
import { binary, CASES, open, press as go, record, rowsOf, start } from "./support/desk-browser.ts";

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
        for (const one of CASES) await desk.store.commit({ appends: [], records: [{ collection: "horizon-cases", id: one.case_ref, expectedVersion: 0, value: { ...one, opened_at: new Date(Date.now() - 60_000 + 1_000 * CASES.indexOf(one)).toISOString(), ...desk.who } }] });
        const ids: Record<string, string> = {};
        for (const body of ["Alpha", "Beta", "Gamma", ...Array.from({ length: 24 }, (_, i) => `Filler ${i}`)]) ids[body] = (await saveNote(desk.store, { ...desk.who, input: { body, case_ref: CASES[0]!.case_ref }, now: new Date(), timeZone: "UTC" })).note_id;
        const notes = rowsOf(root, "horizon-note%");
        const rev = (): number => Number(/\\"rev\\":(\d+)/.exec(rowsOf(root, ARRANGEMENT_COLLECTION))?.[1] ?? 0);
        const page = await open(contexts[0]!, desk.url, desk.code());
        const item = (name: string) => page.locator(`[data-board-item="${ids[name]}"]`);
        const press = (target: Locator): Promise<void> => go(page, mode, target);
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
        // The notes are short at first, as they are when a style comes late: on their own they let the board go 9 down, not 45.
        await page.addInitScript(() => {
          const short = new CSSStyleSheet();
          short.replaceSync(".board-area { height:300px !important; flex:none !important } .board-area > :not(.board-room) { box-sizing:border-box; margin:0 !important; max-height:309px; overflow:hidden }");
          document.adoptedStyleSheets = [short];
          // When asked, they get their height as soon as the board has gone back: nothing here is a race against the clock.
          if (sessionStorage.getItem("grows") === "yes") addEventListener("scroll", () => { document.adoptedStyleSheets = []; }, { capture: true, once: true });
        });
        const at = (): Promise<number> => page.locator(".board-area").evaluate((el) => el.scrollTop);
        const saved = (): Promise<number> => page.evaluate(() => JSON.parse(localStorage.getItem("horizon.desk.board")!).scroll);
        const grow = async (): Promise<void> => { await page.evaluate(() => { document.adoptedStyleSheets = []; }); await Bun.sleep(3_500); }; // longer than the board takes to read itself again
        const comeBack = async (grows = false): Promise<void> => {
          await page.evaluate((grows) => sessionStorage.setItem("grows", grows ? "yes" : "no"), grows);
          await page.reload();
          await item("Alpha").waitFor({ timeout: 15_000 });
          await page.waitForFunction(() => document.querySelector(".board-area")!.scrollTop === 45, undefined, { timeout: 5_000 });
          expect(await saved()).toBe(45);
        };
        await comeBack(true);
        expect(await shown(page)).toEqual(expected);
        await grow();
        expect([await at(), await saved()]).toEqual([45, 45]);
        // Notes that are gone for good leave no empty board behind: it ends where its notes end.
        await comeBack();
        await page.waitForFunction(() => document.querySelector(".board-area")!.scrollTop === 9, undefined, { timeout: 5_000 });
        expect(await page.locator(".board-area").evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(9);
        await page.waitForFunction(() => JSON.parse(localStorage.getItem("horizon.desk.board")!).scroll === 9, undefined, { timeout: 5_000 });
        await grow();
        await page.locator(".board-area").evaluate((el) => { el.scrollTop = 45; });
        await page.waitForFunction(() => JSON.parse(localStorage.getItem("horizon.desk.board")!).scroll === 45, undefined, { timeout: 5_000 });
        // Who goes elsewhere meanwhile stays there, however they went, and no empty room is left behind.
        await comeBack();
        await page.locator(".board-area").evaluate((el) => { el.scrollTop = 3; });
        await Bun.sleep(200);
        expect(await page.locator(".board-area").evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(9);
        await grow();
        expect([await at(), await saved()]).toEqual([3, 3]);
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
        record(process.env.S2A_OUT, mode, { arrangement_revisions: rev() });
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
