/** S4b (#84) in Chromium: from a reviewed connection to a completed step, through the decision and the terminal code that were there before. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser } from "playwright-core";
import { setConfirmationCodeSink } from "../src/capabilities/pending-confirmations.ts";
import { saveConnection } from "../src/capabilities/connections.ts";
import { saveNote } from "../src/capabilities/notes.ts";
import { binary, open, press as go, record, rowsOf, start } from "./support/desk-browser.ts";
import { fakeCaseKeeper } from "./support/fake-case-keeper.ts";

const OUT = process.env.S4B_OUT;
const CASE = "case_20261220T100000Z_000107";
const REF = `case:${CASE}`;

describe.skipIf(binary === null)("acting on a condition", () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch({ executablePath: binary!, headless: true }); });
  afterAll(async () => { await browser?.close(); });

  for (const mode of ["pointer", "keyboard"] as const) {
    test(`by ${mode}`, async () => {
      const root = mkdtempSync(join(tmpdir(), "act-"));
      chmodSync(root, 0o700);
      let done = false;
      const completed: Record<string, unknown>[] = [];
      const keeper = fakeCaseKeeper((r) => {
        switch (r.verb) {
          case "authority_approvals":
          case "approval_list":
            return { json: { ok: true, approvals: [] } };
          case "case_list":
            return { json: { cases: [{ case_id: CASE, case_state: "active", summary: "Harbour release", created_at: "2026-12-20T10:00:00Z" }], unreadable: [] } };
          case "case_get_horizon":
            return { json: { case_id: CASE, case_state: "active", events_folded: 1, items: [{ plan_item_id: "signoff", name: "operator sign-off", item_kind: "human_task", execution: done ? "completed" : "active", settlement: "unsettled", required: true, last_event_at: "2026-12-20T10:00:00Z" }] } };
          case "case_get_overview":
            return { json: { case_id: CASE, case_state: "active", summary: "Harbour release", created_at: "t", item_count: 1, stages: [], run_ids: [], settlements: [], digest: { ref: REF, expected_digest: "sha256:o1" } } };
          case "human_task_complete":
            completed.push(r);
            done = true;
            return { json: { ok: true } };
          default:
            return { json: { ok: false, error_class: "unscripted_verb" } };
        }
      });
      setConfirmationCodeSink(null);
      const desk = await start(root, {}, { approvals: { socketPath: keeper.socketPath, service: { actor_id: "cognate-service", role: "service" }, operator: { actor_id: "actor:operator", role: "operator" }, timeoutMs: 1_500 } as never });
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      let seen = "";
      let terminal: ReturnType<typeof connect> | null = null;
      try {
        await desk.app.openOperatorTerminal(join(root, "t.sock"));
        terminal = connect(join(root, "t.sock"));
        terminal.on("data", (data) => { seen += data.toString(); });
        const write = async (input: Record<string, unknown>) => saveNote(desk.store, { ...desk.who, input, now: new Date(), timeZone: "UTC" });
        const gauge = await write({ body: "Gauge 2.31", case_ref: REF });
        const limit = await write({ body: "Limit 2.40", case_ref: REF });
        await saveConnection({ store: desk.store, who: desk.who, now: () => new Date(), caseOf: async () => ({ title: "Harbour release" }) } as never, { case_ref: REF, connection_id: "connection:00000000-0000-4000-8000-000000000001", expected_rev: 0, label: "is under", follow: true, assessment: "holds", first_note: gauge.note_id, first_rev: 1, second_note: limit.note_id, second_rev: 1 });
        const stored = (): string => rowsOf(root, "horizon-%");

        // A terminal that attaches brings its own pairing code; the one from before is void.
        for (let i = 0; i < 100 && !/pairing code: \w{4}-\w{4}/.test(seen); i += 1) await Bun.sleep(50);
        const page = await open(context, desk.url, /pairing code: (\w{4}-\w{4})/.exec(seen)![1]!);
        const press = (target: Parameters<typeof go>[2]): Promise<void> => go(page, mode, target);
        const details = page.locator('#secondary [data-selected="connection"]');
        const preview = page.locator("#decision-preview");
        const toConnection = async (): Promise<void> => {
          await press(page.locator('.nav button, .nav a').filter({ hasText: "Today" }).first());
          await press(page.getByRole("button", { name: /^Harbour release/ }).first());
          await press(page.getByRole("button", { name: "Work on this case" }));
          await press(page.locator("[data-connection]").first());
          await details.waitFor();
        };
        const propose = async (): Promise<void> => {
          await press(details.getByRole("button", { name: /^Propose: / }));
          await preview.waitFor({ timeout: 10_000 });
        };
        const confirm = () => preview.locator("[data-confirm]").or(preview.getByRole("button", { name: /^(Confirm|Mark)/ })).first();

        // Case, step, effect and condition before anything; declining stores and sends nothing.
        await toConnection();
        const before = stored();
        await propose();
        const shown = await page.locator(`[data-card-id="human:${CASE}:signoff"]`).innerText();
        for (const words of ["operator sign-off", "Proposed because of: “is under”: As reviewed. Still holds"]) expect(shown).toContain(words);
        expect(shown).toContain("Harbour release");
        if (OUT) { mkdirSync(OUT, { recursive: true }); await page.screenshot({ path: join(OUT, `${mode}-proposal.png`) }); }
        await press(preview.getByRole("button", { name: /^Cancel/ }));
        await preview.waitFor({ state: "detached" });
        expect(stored()).toBe(before);
        expect(completed).toEqual([]);

        // The condition changes while the proposal is open: refused, in words.
        await toConnection();
        await propose();
        await write({ note_id: gauge.note_id, expected_rev: 1, body: "Gauge 2.90" });
        await press(confirm());
        await preview.getByText("What this proposal rests on changed, so nothing was done.").waitFor({ timeout: 10_000 });
        expect(completed).toEqual([]);
        expect(seen).not.toContain("Waiting for you");
        await press(preview.getByRole("button", { name: /^Cancel/ }));

        // Looked at again, with the person's own reason, and the code from the terminal.
        await toConnection();
        await details.locator('[data-condition="changed"]').first().waitFor({ timeout: 10_000 });
        await propose();
        await preview.getByRole("textbox").fill("Read the gauge myself");
        await press(confirm());
        for (let i = 0; i < 100 && !/Code: \d{6}/.test(seen); i += 1) await Bun.sleep(50);
        expect(seen).toContain('with the reason "Read the gauge myself"');
        expect(completed).toEqual([]);
        terminal.write(`${/Code: (\d{6})/.exec(seen)![1]}\n`);
        for (let i = 0; i < 100 && !seen.includes("Confirmed."); i += 1) await Bun.sleep(50);
        await press(confirm());
        await page.getByText("Marked done. The case keeper recorded your reason.").first().waitFor({ timeout: 10_000 });
        expect(completed).toHaveLength(1);
        expect(completed[0]).toMatchObject({ case_id: CASE, item_id: "signoff", justification: "Read the gauge myself" });

        // The step waits no longer, nothing more is offered, and nobody says the case is settled.
        await toConnection();
        await details.getByText("No step of this case waits for you now.").waitFor({ timeout: 10_000 });
        expect(await page.locator("body").innerText()).not.toMatch(/\bis settled\b|\bSettled\b/);
        record(OUT, mode, { completions: completed.length });
      } catch (error) {
        for (const one of context.pages()) await one.screenshot({ path: join(root, "failed.png") }).catch(() => {});
        console.log(`kept: ${root}`);
        throw error;
      } finally {
        terminal?.destroy();
        await context.close();
        await desk.stop();
        keeper.stop();
        setConfirmationCodeSink(() => undefined);
      }
      rmSync(root, { recursive: true, force: true });
    }, 100_000);
  }
});
