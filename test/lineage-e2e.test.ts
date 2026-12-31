/** S3a (#81) in Chromium: a note with sources in their place, notes written from it, and every earlier wording as it was. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { captureKeyPath } from "../src/adapters/capture.ts";
import { saveNote } from "../src/capabilities/notes.ts";
import { contentDigest } from "../src/domain/source.ts";
import { binary, CASES, open, press as go, record, rowsOf, start } from "./support/desk-browser.ts";

const OUT = process.env.S3A_OUT;
const reference = (id: string, text: string): string => `workbench-capture:run-1/session-1/${id}/${contentDigest(text).slice(7)}`;
const FIRST = "The harbour gauge read 2.31 metres at 06:40.";
/** Its own words are a reference: they are words all the same. */
const SECOND = reference("capture-1", FIRST);

describe.skipIf(binary === null)("sources in place and lineage", () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch({ executablePath: binary!, headless: true }); });
  afterAll(async () => { await browser?.close(); });

  for (const mode of ["pointer", "keyboard"] as const) {
    test(`by ${mode}`, async () => {
      const root = mkdtempSync(join(tmpdir(), "lineage-"));
      const kept: Record<string, string> = { "capture-1": FIRST, "capture-2": SECOND };
      let answers: "exact" | "refused" | "silent" = "exact";
      let reads = 0;
      const workbench = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (request) => {
        reads += 1;
        const asked = await request.json() as { runId: string; browserSessionId: string; captureId: string; digest: string };
        if (answers === "refused") return new Response(null, { status: 401 });
        if (answers === "silent") return new Response("no", { status: 502 });
        const text = kept[asked.captureId];
        return text === undefined ? new Response(null, { status: 404 }) : Response.json({ ...asked, text, digest: contentDigest(text), url: "https://harbour.test/log", title: "Harbour log", observedAt: "2026-12-24T06:41:00Z" });
      } });
      const workshop = { url: `http://127.0.0.1:${workbench.port}`, key_path: join(root, "workbench.key"), source_notes: true };
      let desk = await start(root, { workshop });
      writeFileSync(captureKeyPath(workshop), "wbc1.capture\n", { mode: 0o600 });
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      try {
        for (const one of CASES) await desk.store.commit({ appends: [], records: [{ collection: "horizon-cases", id: one.case_ref, expectedVersion: 0, value: { ...one, opened_at: new Date(Date.now() - 60_000 + 1_000 * CASES.indexOf(one)).toISOString(), ...desk.who } }] });
        const plain = await saveNote(desk.store, { ...desk.who, input: { body: "A plain older note" }, now: new Date(), timeZone: "UTC" });
        const plainRows = (): string => JSON.stringify((JSON.parse(rowsOf(root, "horizon-note%")) as { id: string }[]).filter((row) => JSON.stringify(row).includes(plain.note_id)));
        const before = plainRows();
        const revisions = (): number => (JSON.parse(rowsOf(root, "horizon-note-revisions")) as unknown[]).length;

        let page: Page = await open(context, desk.url, desk.code());
        const asked: string[] = [];
        const listen = (): void => void page.on("request", (request) => { if (request.method() === "POST") asked.push(new URL(request.url()).pathname); });
        listen();
        const press = (target: Parameters<typeof go>[2]): Promise<void> => go(page, mode, target);
        const details = () => page.locator('#secondary [data-selected="note"]');
        const button = (name: string | RegExp) => details().getByRole("button", { name });
        const words = (text: string) => details().filter({ hasText: text }).waitFor({ timeout: 10_000 });
        const boardItem = (text: string) => page.locator("[data-board-item]", { hasText: text }).first();
        const work = async (): Promise<void> => {
          await press(page.getByRole("button", { name: /^Harbour watch/ }).first());
          await press(page.getByRole("button", { name: "Work on this case" }));
        };
        /** Opens a source and gives the exact words shown for it. */
        const opened = async (source: ReturnType<Page["locator"]>): Promise<string> => {
          await press(source.getByRole("button", { name: /^Open the source/ }));
          await source.locator("blockquote").waitFor({ timeout: 10_000 });
          return source.locator("blockquote").innerText();
        };

        // Prose, with no model and no agent asked.
        await work();
        const box = page.locator("#composer-input");
        await box.fill("Morning tide\n\nThe gate stayed open.");
        await box.press("Enter");
        await boardItem("Morning tide").waitFor({ timeout: 10_000 });
        expect(asked.filter((path) => !path.startsWith("/desk/board/"))).toEqual(["/desk/note"]);
        expect(reads).toBe(0);

        // A source between the two paragraphs: named in the text, looked at, confirmed.
        await press(boardItem("Morning tide"));
        await words("The gate stayed open.");
        const source = async (id: string, text: string, body: string): Promise<void> => {
          await press(button("Edit"));
          await details().locator("textarea").fill(body.replace("@", reference(id, text)));
          await press(button("Look at this source"));
          await press(button("Look at source and note"));
          await page.locator("[data-source-confirm] blockquote").filter({ hasText: text }).waitFor({ timeout: 10_000 });
          await press(button("Save with this source"));
          await page.locator("[data-source-confirm]").waitFor({ state: "detached", timeout: 10_000 });
        };
        await source("capture-1", FIRST, "Morning tide\n\n@\n\nThe gate stayed open.");
        const first = details().locator('[data-source="capture-1"]');
        await first.waitFor({ timeout: 10_000 });
        expect(await details().locator(".note-body > *").evaluateAll((all) => all.filter((one) => one.tagName !== "BR").map((one) => one.querySelector("[data-source]") ? "source" : (one as HTMLElement).innerText))).toEqual(["Morning tide", "source", "The gate stayed open."]);
        expect(await opened(first)).toBe(FIRST);
        expect(await first.getAttribute("aria-label")).toContain("observed");
        if (OUT) { mkdirSync(OUT, { recursive: true }); await page.screenshot({ path: join(OUT, `${mode}-note.png`) }); }

        // Order and words each make one revision, a place on the board none.
        let count = revisions();
        const saveEdit = async (): Promise<void> => {
          await press(button("Save changes"));
          await details().locator("textarea").waitFor({ state: "detached", timeout: 10_000 });
          expect(revisions()).toBe(count += 1);
        };
        await press(button("Edit"));
        await press(details().locator("[data-order] summary"));
        await press(button("Up: The gate stayed open."));
        await saveEdit();
        await press(button("Edit"));
        await details().locator("textarea").fill((await details().locator("textarea").inputValue()).replace("stayed open", "was shut at nine"));
        await saveEdit();
        await boardItem("Morning tide").focus();
        for (const key of ["m", "ArrowRight", "Enter"]) await page.keyboard.press(key);
        await page.locator(".board-said").filter({ hasText: "Placed in column 2" }).waitFor();
        expect(revisions()).toBe(count);

        // One note from the source, one from the note. Each names its exact input.
        const derive = async (from: ReturnType<Page["locator"]>, body: string): Promise<void> => {
          await press(from);
          await details().locator("[data-write-from] textarea").fill(body);
          await press(button("Save the new note"));
          await words(body);
          count += 1;
          for (const end = Date.now() + 5_000; revisions() !== count && Date.now() < end; ) await Bun.sleep(25);
          expect(revisions()).toBe(count);
        };
        await derive(details().locator('[data-source="capture-1"]').getByRole("button", { name: "Write from this source" }), "Water rose early");
        await press(boardItem("Morning tide"));
        await words("was shut at nine");
        await derive(button("Write from this note"), "Tides and gates");

        // The input moves on: other words, a second source whose words are a reference, and a restart.
        await press(boardItem("Morning tide"));
        await words("was shut at nine");
        await source("capture-2", SECOND, `Morning tide, rewritten\n\n@\n\n${reference("capture-1", FIRST)}`);
        count += 1;
        const second = details().locator('[data-source="capture-2"]');
        await second.waitFor({ timeout: 10_000 });
        const wasRead = reads;
        expect(await opened(second)).toBe(SECOND);
        expect(await second.locator("[data-source]").count()).toBe(0);
        expect(reads).toBe(wasRead + 1);
        await page.close();
        await desk.stop();
        desk = await start(root, { workshop });
        page = await open(context, desk.url, desk.code());
        listen();
        await work(); // another port, so another place to the browser
        await boardItem("Morning tide, rewritten").waitFor({ timeout: 15_000 });

        for (const [name, inside] of [["Water rose early", "source"], ["Tides and gates", "note"]] as const) {
          await press(boardItem(name));
          await words(name);
          const lineage = details().locator("[data-lineage]");
          await press(lineage.getByRole("button", { name: "Show it" }));
          if (inside === "note") {
            await lineage.getByText("Your words, as they were then").waitFor();
            expect(await lineage.locator("figure").first().innerText()).toContain("was shut at nine");
            expect(await lineage.innerText()).not.toContain("rewritten");
          }
          expect(await opened(lineage.locator('[data-source="capture-1"]'))).toBe(FIRST);
          if (OUT) await page.screenshot({ path: join(OUT, `${mode}-lineage-${inside}.png`) });
        }
        await press(boardItem("Morning tide, rewritten"));
        await words("rewritten");
        await press(button(/^Earlier wording/));
        const earlier = page.locator(".revisions > li");
        await earlier.first().waitFor();
        expect(await earlier.evaluateAll((all) => all.map((one) => one.querySelectorAll("[data-source]").length)).then((all) => all.sort())).toEqual([0, 1, 1, 1, 2]);
        const old = earlier.filter({ hasText: "The gate stayed open." }).filter({ has: page.locator("[data-source]") }).last();
        expect(await opened(old.locator("[data-source]"))).toBe(FIRST);
        await page.keyboard.press("Escape");

        // No other words stand in for a source that is not to be had.
        for (const now of ["refused", "silent"] as const) {
          answers = now;
          const one = details().locator('[data-source="capture-1"]');
          await press(one.getByRole("button", { name: /^Open the source/ }));
          await one.getByText("Source not available.").waitFor({ timeout: 10_000 });
          expect(await one.locator("blockquote").count()).toBe(0);
        }
        answers = "exact";

        // A reference that nobody confirmed is text, and nothing is asked for it. The line taken out leaves its source below.
        const asks = reads;
        await press(button("Edit"));
        await details().locator("textarea").fill(`Morning tide, rewritten\n\n${reference("capture-9", "never kept")}`);
        await press(button("Save changes"));
        await details().locator("textarea").waitFor({ state: "detached", timeout: 10_000 });
        await words("workbench-capture:run-1/session-1/capture-9");
        expect(await details().locator("[data-source]").evaluateAll((all) => all.map((one) => (one as HTMLElement).dataset.source))).toEqual(["capture-1", "capture-2"]);
        expect(await details().locator(".note-body [data-source]").count()).toBe(0);
        expect(reads).toBe(asks);
        expect(plainRows()).toBe(before);
        expect(asked.filter((path) => !/^\/desk\/(board|source|note)/.test(path))).toEqual([]);
        record(OUT, mode, { revisions: revisions(), exact_reads: reads });
      } catch (error) {
        for (const one of context.pages()) await one.screenshot({ path: join(root, "failed.png") }).catch(() => {});
        console.log(`kept: ${root}`);
        throw error;
      } finally {
        await context.close();
        await desk.stop();
        await workbench.stop(true);
      }
      rmSync(root, { recursive: true, force: true });
    }, 100_000);
  }
});
