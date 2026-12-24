/** S2b (#80) in Chromium: the conversation opens over the work and closes back to exactly that work. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { appendRow } from "../src/capabilities/conversation.ts";
import { saveNote } from "../src/capabilities/notes.ts";
import { binary, CASES, open, press as go, record, start } from "./support/desk-browser.ts";

const OUT = process.env.S2B_OUT;
describe.skipIf(binary === null)("the expanding conversation", () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch({ executablePath: binary!, headless: true }); });
  afterAll(async () => { await browser?.close(); });

  for (const mode of ["pointer", "keyboard"] as const) {
    test(`by ${mode}`, async () => {
      const root = mkdtempSync(join(tmpdir(), "composer-"));
      const desk = await start(root);
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      try {
        for (const one of CASES) await desk.store.commit({ appends: [], records: [{ collection: "horizon-cases", id: one.case_ref, expectedVersion: 0, value: { ...one, opened_at: new Date(Date.now() - 60_000 + 1_000 * CASES.indexOf(one)).toISOString(), ...desk.who } }] });
        const ids: string[] = [];
        for (let i = 0; i < 30; i += 1) ids.push((await saveNote(desk.store, { ...desk.who, input: { body: `Item ${i}`, case_ref: CASES[0]!.case_ref }, now: new Date(), timeZone: "UTC" })).note_id);
        const row = (n: number): Promise<unknown> => appendRow(desk.store, desk.who, { source: "you", kind: "note", words: `Row ${n}`, outcome: "Saved.", status: "done", refs: {} }, new Date(Date.now() - 1_000_000 + n * 1_000));
        for (let i = 0; i < 200; i += 1) await row(i);

        const page: Page = await open(context, desk.url, desk.code());
        const asked: string[] = [];
        page.on("request", (request) => { if (request.method() === "POST") asked.push(new URL(request.url()).pathname); });
        const press = (target: Parameters<typeof go>[2]): Promise<void> => go(page, mode, target);
        const button = (name: string | RegExp) => page.getByRole("button", { name });
        /** The controls of the conversation lie just before its heading, where the focus is after opening. */
        const tool = (name: string): Promise<void> => go(page, mode, page.locator(".sheet-tools").getByRole("button", { name, exact: true }));
        const opener = page.locator("[data-open-conversation]");
        const sheet = page.locator("#conversation-sheet");
        const rows = page.locator(".sheet .cv-rows-wrap");
        const box = page.locator("#composer-input");
        /** What is read: the first row in sight and where it stands. The oldest rows leave a long conversation, so a pixel count says little. */
        const reads = (): Promise<string> => rows.evaluate((el) => {
          const top = el.getBoundingClientRect().top;
          const first = [...el.querySelectorAll<HTMLElement>(".cv-row")].find((one) => one.getBoundingClientRect().bottom > top)!;
          return `${/Row \d+/.exec(first.innerText)?.[0]} at ${Math.round(first.getBoundingClientRect().top - top)}`;
        });
        const isOpen = async (yes: boolean): Promise<void> => {
          await page.waitForFunction((want) => document.getElementById("conversation-sheet")?.dataset.open === String(want), yes);
          expect(await page.locator('[data-view-id="conversation"]').count()).toBe(1);
        };
        const focusOn = (selector: string): Promise<unknown> => page.waitForFunction((s) => document.activeElement?.matches(s) === true, selector, { timeout: 5_000 });

        // From the case board: an unsaved note edit, a scroll position, a selected item and a draft, all kept.
        await press(button(/^Harbour watch/).first());
        await press(button("Work on this case"));
        const item = page.locator(`[data-board-item="${ids[3]}"]`);
        await press(item);
        const edit = page.locator('[data-selected="note"]');
        await edit.getByRole("button", { name: "Edit" }).first().click();
        await edit.getByRole("textbox").first().fill("Item 3, not saved yet");
        await box.fill("A draft for later");
        const board = page.locator(".board-area");
        await board.evaluate((el) => { el.scrollTop = 120; });
        const work = () => page.evaluate(() => ({ scroll: document.querySelector(".board-area")?.scrollTop, chosen: document.querySelector('.board [aria-pressed="true"]')?.getAttribute("data-board-item"), edit: document.querySelector<HTMLTextAreaElement>('[data-selected="note"] textarea')?.value, draft: document.querySelector<HTMLTextAreaElement>("#composer-input")?.value, main: Math.round(document.querySelector(".board")!.getBoundingClientRect().height) }));
        const before = await work();
        expect(before).toMatchObject({ scroll: 120, chosen: ids[3]!, edit: "Item 3, not saved yet", draft: "A draft for later" });
        await opener.focus();
        await press(opener);
        await isOpen(true);
        await focusOn("#conversation-h");
        expect(await work()).toEqual(before); // covered, not changed

        // Size: taller, shorter, pin, maximize, restore.
        const height = async (): Promise<number> => Math.round((await sheet.boundingBox())!.height);
        // What is covered takes no key; the size controls keep the focus at their limits.
        expect(await page.evaluate(() => document.querySelector(".board")!.closest("[inert]") !== null)).toBe(true);
        const atLimit = (name: string): Promise<boolean> => page.locator(".sheet-tools").getByRole("button", { name, exact: true }).evaluate((el) => el.getAttribute("aria-disabled") === "true");
        for (const name of ["Shorter", "Taller"]) {
          for (let i = 0; i < 9 && !(await atLimit(name)); i += 1) await tool(name);
          expect(await atLimit(name)).toBe(true);
          await focusOn(".sheet-tools button");
        }
        await tool("Shorter");
        const first = await height();
        await tool("Shorter");
        expect(await height()).toBeLessThan(first);
        await tool("Taller");
        expect(await height()).toBe(first);
        await tool("Pin beside the work");
        expect(await page.evaluate(() => document.querySelector(".board")!.closest("[inert]"))).toBeNull();
        const under = await page.evaluate(() => document.querySelector(".board")!.getBoundingClientRect().bottom - document.querySelector(".sheet")!.getBoundingClientRect().top);
        expect(under).toBeLessThanOrEqual(1);
        if (OUT) { mkdirSync(OUT, { recursive: true }); await page.screenshot({ path: join(OUT, `${mode}-pinned.png`) }); }
        await tool("Pin beside the work");
        await tool("Maximize");
        expect(await height()).toBeGreaterThan(first);
        expect((await sheet.boundingBox())!.y).toBeGreaterThanOrEqual(0);
        await tool("Restore");
        expect(await height()).toBe(first);
        if (OUT) await page.screenshot({ path: join(OUT, `${mode}-open.png`) });

        // Reading further up: new rows move nothing, and a quiet control leads to them.
        expect(await page.locator(".sheet").getByText("Row 199", { exact: true }).count()).toBe(1);
        await rows.evaluate((el) => { el.scrollTop = 900; });
        await box.focus();
        await box.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(2, 7));
        const place = await reads();
        await row(1_000);
        await page.locator(".sheet").getByText("Row 1000", { exact: true }).waitFor({ state: "attached", timeout: 10_000 });
        const reading = () => page.evaluate(() => { const el = document.activeElement as HTMLTextAreaElement; return [el.id, el.selectionStart, el.selectionEnd]; });
        expect(await reading()).toEqual(["composer-input", 2, 7]);
        expect(await reads()).toBe(place);

        // Escape: first out of the writing box, then out of the conversation, back to the control it was opened from.
        await page.keyboard.press("Escape");
        await isOpen(true);
        await page.keyboard.press("Escape");
        await isOpen(false);
        await focusOn("[data-open-conversation]");
        expect(await work()).toEqual(before);
        await row(1_001);
        await page.locator('[data-new-rows="1"]').waitFor({ timeout: 10_000 });
        expect(await work()).toEqual(before);

        // Again, after another case: the same place in the conversation, then to its end.
        await press(button(/^Other errand/).first());
        await press(button("Work on this case"));
        await page.locator('.board[aria-label="Case Other errand"]').waitFor();
        await opener.focus();
        await press(opener);
        await isOpen(true);
        expect(await reads()).toBe(place);
        if (mode === "keyboard") {
          // Tab through the rows would read to the end by itself. F6 goes to the writing box, and the control is just before it.
          await page.keyboard.press("F6");
          await focusOn("#composer-input");
          await page.keyboard.press("Shift+Tab");
          for (let i = 0; i < 12 && !(await page.evaluate(() => document.activeElement?.matches(".cv-below"))); i += 1) await page.keyboard.press("Shift+Tab");
          await focusOn(".cv-below");
          await page.keyboard.press("Enter");
        } else await press(page.locator(".sheet .cv-below"));
        expect(await rows.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(24);
        await tool("Close the conversation");
        await isOpen(false);
        expect(await box.inputValue()).toBe("A draft for later");

        // From every other view, and by each other way in.
        for (const view of ["Today", "Explore", "Decide", "Work"]) {
          await press(page.locator(`.nav [data-view="${view.toLowerCase()}"]`));
          const there = await page.locator(".main h1:not(.sheet h1)").first().innerText();
          if (view === "Today") { await page.locator("body").evaluate(() => (document.activeElement as HTMLElement | null)?.blur()); await page.keyboard.press("Control+5"); }
          else await press(page.locator('.nav [data-view="conversation"]'));
          await isOpen(true);
          expect(await page.locator(".main h1:not(.sheet h1)").first().innerText()).toBe(there);
          await focusOn("#conversation-h");
          await page.keyboard.press("Escape");
          await isOpen(false);
          if (view !== "Today") await focusOn('.nav [data-view="conversation"]');
          expect(await box.inputValue()).toBe("A draft for later");
        }

        // A narrow screen: still one conversation, closable and maximizable, nothing wider than the screen.
        await page.setViewportSize({ width: 700, height: 900 });
        await opener.focus();
        await press(opener);
        await isOpen(true);
        const small = await height();
        await tool("Maximize");
        expect(await height()).toBeGreaterThanOrEqual(small);
        if (OUT) await page.screenshot({ path: join(OUT, `${mode}-narrow.png`) });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
        expect((await sheet.boundingBox())!.y).toBeGreaterThanOrEqual(0);
        await tool("Close the conversation");
        await isOpen(false);
        await page.setViewportSize({ width: 1440, height: 900 });

        // Every mode keeps the words. Writing a note asks no model and no agent.
        await box.focus();
        const modeNow = (): Promise<string> => page.evaluate(() => document.querySelector('label[for="composer-input"]')!.textContent!);
        const nextMode = async (): Promise<string> => {
          const was = await modeNow();
          await page.keyboard.press("Tab");
          await page.waitForFunction((before) => document.querySelector('label[for="composer-input"]')!.textContent !== before, was, { timeout: 5_000 });
          expect(await box.inputValue()).toBe("A draft for later");
          return modeNow();
        };
        const write = "Write";
        expect(await modeNow()).toBe(write);
        const seen = [await nextMode()];
        while (seen.at(-1) !== write && seen.length < 9) seen.push(await nextMode());
        expect(seen.at(-1)).toBe(write);
        expect(new Set(seen).size).toBeGreaterThan(2);
        asked.length = 0;
        // Begun on one case, now going to another: said first, saved after the second Enter.
        await box.press("Enter");
        await page.getByText("You began this for Harbour watch").first().waitFor();
        expect(asked.filter((path) => !path.startsWith("/desk/board/"))).toEqual([]);
        await box.press("Enter");
        await page.waitForFunction(() => (document.getElementById("composer-input") as HTMLTextAreaElement).value === "");
        await Bun.sleep(300);
        expect(asked.filter((path) => !path.startsWith("/desk/board/"))).toEqual(["/desk/note"]);
        record(OUT, mode, { rows: 202, posts_when_writing_a_note: asked.filter((path) => !path.startsWith("/desk/board/")) });
      } catch (error) {
        for (const one of context.pages()) console.log(`the composer showed: ${await one.locator('form[aria-label="Composer"]').innerText({ timeout: 2_000 }).catch(() => "nothing")}`);
        for (const one of context.pages()) await one.screenshot({ path: join(root, "failed.png") }).catch(() => {});
        console.log(`kept: ${root}`);
        throw error;
      } finally {
        await context.close();
        await desk.stop();
      }
      rmSync(root, { recursive: true, force: true });
    }, 100_000);
  }
});
