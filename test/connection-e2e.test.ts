/** S3b (#82) in Chromium: two chosen items, a label, the words reviewed and the words now, and a judgement that is a person's own. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { captureKeyPath } from "../src/adapters/capture.ts";
import { removeFromCase, saveNote } from "../src/capabilities/notes.ts";
import { contentDigest } from "../src/domain/source.ts";
import { binary, CASES, open, press as go, record, rowsOf, start } from "./support/desk-browser.ts";

const OUT = process.env.S3B_OUT;
const CASE = CASES[0]!.case_ref;
const SEEN = "The harbour gauge read 2.31 metres at 06:40.";
const LATER = "The harbour gauge read 2.90 metres at 07:10.";
const reference = (id: string, text: string): string => `workbench-capture:run-1/session-1/${id}/${contentDigest(text).slice(7)}`;

describe.skipIf(binary === null)("connections", () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch({ executablePath: binary!, headless: true }); });
  afterAll(async () => { await browser?.close(); });

  for (const mode of ["pointer", "keyboard"] as const) {
    test(`by ${mode}`, async () => {
      const root = mkdtempSync(join(tmpdir(), "connection-"));
      const kept: Record<string, string> = { "capture-1": SEEN, "capture-2": LATER };
      const workbench = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (request) => {
        const asked = await request.json() as { captureId: string };
        const text = kept[asked.captureId];
        return text === undefined ? new Response(null, { status: 404 }) : Response.json({ ...asked, text, digest: contentDigest(text), url: "https://harbour.test/log", title: "Harbour log", observedAt: "2026-12-24T06:41:00Z" });
      } });
      const workshop = { url: `http://127.0.0.1:${workbench.port}`, key_path: join(root, "workbench.key"), source_notes: true };
      let desk = await start(root, { workshop });
      writeFileSync(captureKeyPath(workshop), "wbc1.capture\n", { mode: 0o600 });
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      try {
        for (const one of CASES) await desk.store.commit({ appends: [], records: [{ collection: "horizon-cases", id: one.case_ref, expectedVersion: 0, value: { ...one, opened_at: new Date(Date.now() - 60_000 + 1_000 * CASES.indexOf(one)).toISOString(), ...desk.who } }] });
        const write = (input: Record<string, unknown>) => saveNote(desk.store, { ...desk.who, input, now: new Date(), timeZone: "UTC" });
        const gauge = await write({ body: "Gauge notes\n\nWater 2.31 at dawn\n\nWind low", case_ref: CASE });
        const table = await write({ body: "Tide table\n\nHigh at nine", case_ref: CASE });
        const lines = await write({ body: "Harbour log", case_ref: CASE });
        const notes = (): string => rowsOf(root, "horizon-note%");
        const connections = (): { value: string }[] => JSON.parse(rowsOf(root, "horizon-connections")) as { value: string }[];

        let page: Page = await open(context, desk.url, desk.code());
        const press = (target: Parameters<typeof go>[2]): Promise<void> => go(page, mode, target);
        const item = (text: string) => page.locator("[data-board-item]", { hasText: text }).first();
        const details = () => page.locator('#secondary [data-selected="connection"]');
        const button = (name: string | RegExp) => details().getByRole("button", { name });
        const form = () => page.getByRole("form", { name: "Connect two items" });
        const listed = () => page.locator("[data-connection]");
        const work = async (): Promise<void> => {
          await press(page.getByRole("button", { name: /^Harbour watch/ }).first());
          await press(page.getByRole("button", { name: "Work on this case" }));
          await item("Gauge notes").waitFor({ timeout: 15_000 });
        };
        /** Chooses the first item: C on it, or the button beside it. */
        const choose = async (text: string): Promise<void> => {
          if (mode === "keyboard") { await item(text).focus(); await page.keyboard.press("c"); }
          else await page.getByRole("button", { name: `Connect: ${text}` }).click();
          await page.locator(".board-said").filter({ hasText: "Choose the second item" }).waitFor();
        };
        const condition = (which: 0 | 1) => details().locator("section").nth(which).locator("[data-condition]");
        const becomes = async (which: 0 | 1, name: string): Promise<void> => {
          await details().locator("section").nth(which).locator(`[data-condition="${name}"]`).waitFor({ timeout: 10_000 });
          expect((await condition(which).innerText()).length).toBeGreaterThan(10); // in words, not by color
        };
        const review = async (): Promise<void> => {
          await press(button("Save the review"));
          await details().getByText("Saved.", { exact: true }).waitFor({ timeout: 10_000 });
        };

        // Notes side by side, a first item, a cancelled choice: nothing is stored.
        await work();
        for (const [text, at] of [["Gauge notes", "ArrowRight"], ["Tide table", "ArrowRight"]] as const) {
          await item(text).focus();
          for (const key of ["m", at, "Enter"]) await page.keyboard.press(key);
          await page.locator(".board-said").filter({ hasText: "Placed" }).waitFor();
        }
        await choose("Gauge notes");
        await press(item("Gauge notes"));
        await page.locator(".board-said").filter({ hasText: "Choose another item" }).waitFor();
        await item("Gauge notes").focus();
        await page.keyboard.press("Escape");
        await page.locator(".board-said").filter({ hasText: "Nothing was connected" }).waitFor();
        await choose("Gauge notes");
        await press(item("Tide table"));
        await page.getByLabel("How they are connected, in a few words").press("Escape");
        await page.getByRole("form", { name: "Connect two items" }).waitFor({ state: "detached" });
        expect(connections()).toEqual([]);

        const before = notes();
        await choose("Gauge notes");
        await press(item("Tide table"));
        await form().getByLabel("How they are connected, in a few words").fill("agrees with");
        await form().getByLabel("Of “Gauge notes”").selectOption({ label: "Part 2: Water 2.31 at dawn" });
        expect(await form().getByLabel(/Follow changes/).isChecked()).toBe(false);
        await press(form().getByRole("button", { name: "Save the connection" }));
        await details().waitFor({ timeout: 10_000 });
        expect(connections().length).toBe(1);
        expect(notes()).toBe(before);
        await details().getByText("Nobody has assessed this connection.").waitFor();

        // A small change of the chosen passage. Not followed, nothing is compared until asked.
        await write({ note_id: gauge.note_id, expected_rev: 1, body: "Gauge notes\n\nWater 2.90 at dawn\n\nWind low" });
        await page.getByText("Fixed to the wording reviewed; there is a newer one.").waitFor({ timeout: 10_000 });
        expect(await condition(0).count()).toBe(0);
        await press(button("Compare with the wording now"));
        await becomes(0, "changed");
        const words = (which: string): Promise<string> => details().locator("section").first().locator(`[data-${which}]`).innerText();
        expect([await words("reviewed"), await words("now")]).toEqual(["Water 2.31 at dawn", "Water 2.90 at dawn"]);
        if (OUT) { mkdirSync(OUT, { recursive: true }); await page.screenshot({ path: join(OUT, `${mode}-changed.png`) }); }

        // The words are the person's: only they say that two things contradict.
        expect(await details().innerText()).not.toContain("the judgement of");
        await details().getByLabel("Your assessment").selectOption("contradicts");
        // Another basis is another judgement: the one chosen before does not come along.
        await press(details().getByLabel(/Take the wordings shown/));
        expect(await details().getByLabel("Your assessment").inputValue()).toBe("none");
        await press(details().getByLabel(/Take the wordings shown/));
        await details().getByLabel("Your assessment").selectOption("contradicts");
        await review();
        await details().getByText(/They contradict each other: the judgement of .+ UTC, for wordings 1 and 1\. There is a newer wording since\./).waitFor();

        // Adopted: the wording on the screen is the reviewed one now, and it is judged anew.
        await press(details().getByLabel(/Take the wordings shown/));
        await press(details().getByLabel(/Follow changes/));
        await review();
        await details().getByText("Nobody has assessed this connection.").waitFor();
        expect(await words("reviewed")).toBe("Water 2.90 at dawn");
        await becomes(0, "same_wording");

        // A large edit elsewhere, then a passage that cannot be found for certain.
        await write({ note_id: gauge.note_id, expected_rev: 2, body: "Gauge notes, all new\n\nMany\n\nother\n\npassages\n\nWater 2.90 at dawn\n\nNothing as before" });
        await becomes(0, "no_relevant_change");
        await write({ note_id: gauge.note_id, expected_rev: 3, body: "Gauge notes, all new\n\nWater high\n\nand more" });
        await becomes(0, "cannot_match");
        expect(await words("reviewed")).toBe("Water 2.90 at dawn");

        // The basis outlives a refresh and a restart.
        await page.close();
        await desk.stop();
        desk = await start(root, { workshop });
        page = await open(context, desk.url, desk.code());
        await work();
        await press(listed().first());
        await becomes(0, "cannot_match");
        expect(await words("reviewed")).toBe("Water 2.90 at dawn");

        // Changed on another screen: refused, shown as it is, and the typed label stays.
        await details().getByRole("textbox", { name: "Label" }).fill("my label");
        await details().getByLabel("Your assessment").selectOption("holds");
        const now = JSON.parse(connections()[0]!.value) as { connection_id: string; first: { note_id: string; rev: number; scope: { passage: number } }; second: { note_id: string; rev: number } };
        const other = await page.evaluate(async (body) => (await fetch("/desk/connection/save", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).status, {
          case_ref: CASE, connection_id: now.connection_id, expected_rev: 3, label: "their label", follow: true, assessment: "none", first_note: now.first.note_id, first_rev: now.first.rev, first_passage: now.first.scope.passage, second_note: now.second.note_id, second_rev: now.second.rev,
        });
        expect(other).toBe(200);
        await press(button("Save the review"));
        await details().getByText("This connection was changed on another screen.").waitFor({ timeout: 10_000 });
        await details().getByRole("heading", { name: "their label" }).waitFor({ timeout: 10_000 });
        // The judgement was about what stood there before: it is not carried over.
        await details().getByText("The wordings changed while you were deciding").waitFor({ timeout: 10_000 });
        expect(await details().getByLabel("Your assessment").inputValue()).toBe("none");
        expect(await button("Save the review").isDisabled()).toBe(true);
        expect(await details().getByRole("textbox", { name: "Label" }).inputValue()).toBe("my label");
        await press(button("Discard"));

        // An item that is not there any more.
        await removeFromCase(desk.store, { ...desk.who, noteId: table.note_id, caseRef: CASE, now: new Date() });
        await details().getByText("Not available, so nothing can be compared.").waitFor({ timeout: 10_000 });
        expect(await details().innerText()).not.toContain("High at nine");

        // Removed: gone after a reload, and no note changed for it.
        const then = notes();
        await press(button("Remove the connection"));
        await listed().first().waitFor({ state: "detached", timeout: 10_000 });
        await page.reload();
        await item("Gauge notes").waitFor({ timeout: 15_000 });
        expect(await listed().count()).toBe(0);
        expect(notes()).toBe(then);

        // A source is one observation: no following, only a comparison with one the person chooses.
        const save = async (id: string, text: string, rev: number, body: string): Promise<void> => {
          const post = (path: string, input: unknown) => page.evaluate(async ([to, sent]) => (await fetch(`/desk/${to}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(sent) })).json(), [path, input] as const) as Promise<Record<string, unknown>>;
          const draft = { note_id: lines.note_id, expected_rev: rev, body, case_ref: CASE, reference: reference(id, text) };
          const { preview } = await post("source/prepare", draft) as { preview: { confirmation_id: string } };
          const done = await post("source/save", { confirmation_id: preview.confirmation_id, draft });
          expect(JSON.stringify(done)).toContain(id);
        };
        await save("capture-1", SEEN, 1, `Harbour log\n\n${reference("capture-1", SEEN)}`);
        await save("capture-2", LATER, 2, `Harbour log\n\n${reference("capture-1", SEEN)}\n\n${reference("capture-2", LATER)}`);
        await item("Harbour log").getByText("has a source").waitFor({ timeout: 10_000 });
        await choose("Harbour log");
        await press(item("Gauge notes"));
        await form().getByLabel("How they are connected, in a few words").fill("was seen as");
        await form().getByLabel("Of “Harbour log”").selectOption({ label: "Source 1 from Workbench" });
        expect(await form().getByLabel(/Follow changes/).count()).toBe(0);
        await press(form().getByRole("button", { name: "Save the connection" }));
        await details().getByText("A kept observation.").waitFor({ timeout: 10_000 });
        await details().getByLabel("Compare with").selectOption({ label: "Another source 1" });
        await details().getByText("Other words. Read both").waitFor();
        await press(details().locator("[data-compared]").getByRole("button", { name: /^Open the source/ }));
        await details().locator("[data-compared] blockquote").filter({ hasText: LATER }).waitFor({ timeout: 10_000 });
        if (OUT) await page.screenshot({ path: join(OUT, `${mode}-source.png`) });
        record(OUT, mode, { connections: connections().length });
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
    }, 110_000);
  }
});
