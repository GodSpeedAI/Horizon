/** S4a (#83) in Chromium: explicit disclosure preview, recipient revalidation, active-only answer, word-free activity row, and fail-closed unavailable fallback. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser } from "playwright-core";
import { saveConnection } from "../src/capabilities/connections.ts";
import { saveNote } from "../src/capabilities/notes.ts";
import { binary, CASES, open, press as go, rowsOf, start } from "./support/desk-browser.ts";

const CASE = CASES[0]!.case_ref;
const CONN_ID = "connection:00000000-0000-4000-8000-000000000083";

describe.skipIf(binary === null)("disclosure (#83)", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath: binary!, headless: true });
  });
  afterAll(async () => {
    await browser?.close();
  });

  test("preview -> recipient switch -> confirm -> active-only answer -> close -> word-free conversation row", async () => {
    const root = mkdtempSync(join(tmpdir(), "disclosure-e2e-"));
    const asks: Array<Record<string, unknown>> = [];
    const CANARY_NOTE_A = "CANARY_HARBOUR_GAUGE_83_ALPHA";
    const CANARY_NOTE_B = "CANARY_TIDE_TABLE_83_BETA";
    const CANARY_ANSWER = "CANARY_MODEL_ANSWER_83_OBSERVED_ONCE";

    const workbench = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const url = new URL(req.url);
        if (req.headers.get("authorization") !== "Bearer wbs1.operator") {
          return Response.json({ error: "not_allowed" }, { status: 401 });
        }
        if (url.pathname === "/disclosure/recipients" && req.method === "GET") {
          return Response.json({
            recipients: [
              { providerId: "free-a", displayName: "Free Model A", model: "opencode/mimo-v2.6-flash-free", protocol: "openai-compatible", baseURLOrigin: "http://127.0.0.1:19991", isCurrent: true },
              { providerId: "free-b", displayName: "Free Model B", model: "opencode/deepseek-v4.1-flash-free", protocol: "openai-compatible", baseURLOrigin: "http://127.0.0.1:19992", isCurrent: false },
            ],
          });
        }
        if (url.pathname === "/disclosure/ask" && req.method === "POST") {
          const body = (await req.json()) as Record<string, unknown>;
          asks.push(body);
          const recipient = body.recipient as { providerId: string; model: string; baseURLOrigin: string };
          return Response.json({
            requestId: body.requestId,
            providerId: recipient.providerId,
            model: recipient.model,
            baseURLOrigin: recipient.baseURLOrigin,
            answer: CANARY_ANSWER,
          });
        }
        return new Response("not found", { status: 404 });
      },
    });

    const keyPath = join(root, "workbench.key");
    writeFileSync(keyPath, "wbs1.operator\n", { mode: 0o600 });
    const workshop = { url: `http://127.0.0.1:${workbench.port}`, key_path: keyPath, source_notes: true };
    const desk = await start(root, { workshop });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      for (const one of CASES) {
        await desk.store.commit({
          appends: [],
          records: [
            {
              collection: "horizon-cases",
              id: one.case_ref,
              expectedVersion: 0,
              value: { ...one, opened_at: new Date(Date.now() - 60_000 + 1_000 * CASES.indexOf(one)).toISOString(), ...desk.who },
            },
          ],
        });
      }
      const noteA = await saveNote(desk.store, { ...desk.who, input: { body: CANARY_NOTE_A, case_ref: CASE }, now: new Date(), timeZone: "UTC" });
      const noteB = await saveNote(desk.store, { ...desk.who, input: { body: CANARY_NOTE_B, case_ref: CASE }, now: new Date(), timeZone: "UTC" });
      await saveConnection(
        { store: desk.store, who: desk.who, now: () => new Date(), caseOf: async () => ({ title: "Harbour watch" }) },
        {
          case_ref: CASE,
          connection_id: CONN_ID,
          expected_rev: 0,
          label: "gauge check",
          follow: false,
          assessment: "none",
          first_note: noteA.note_id,
          first_rev: noteA.rev,
          second_note: noteB.note_id,
          second_rev: noteB.rev,
        },
      );

      const notesBefore = rowsOf(root, "horizon-note%");
      const connsBefore = rowsOf(root, "horizon-connections");

      const page = await open(context, desk.url, desk.code());
      await go(page, "pointer", page.getByRole("button", { name: /^Harbour watch/ }).first());
      await go(page, "pointer", page.getByRole("button", { name: "Work on this case" }));
      await page.locator("[data-connection]", { hasText: "gauge check" }).waitFor({ timeout: 15_000 });

      // Hovering / selecting the connection triggers ZERO model calls.
      await page.locator("[data-connection]", { hasText: "gauge check" }).click();
      const details = page.locator('#secondary [data-selected="connection"]');
      await details.waitFor({ timeout: 10_000 });
      expect(asks.length).toBe(0);

      // Click "Check connection with a model" -> opens explicit disclosure preview with ZERO model calls.
      await details.getByRole("button", { name: "Check connection with a model" }).click();
      const preview = page.locator("[data-disclosure-preview]");
      await preview.waitFor({ timeout: 10_000 });
      expect(asks.length).toBe(0);
      expect(await preview.innerText()).toContain("Free Model A");
      expect(await preview.innerText()).toContain("gauge check");

      // Switching recipient re-previews cleanly without calling any model.
      await preview.getByLabel("Disclosure recipient").selectOption({ index: 1 });
      await preview.locator("[data-disclosure-recipient]", { hasText: "Free Model B" }).waitFor({ timeout: 10_000 });
      expect(asks.length).toBe(0);

      // Confirm and send -> single call to Free Model B, answer rendered in active view only.
      await preview.getByRole("button", { name: "Confirm and send" }).click();
      const result = page.locator("[data-disclosure-result]");
      await result.waitFor({ timeout: 10_000 });
      expect(asks.length).toBe(1);
      expect((asks[0]!.recipient as { providerId: string }).providerId).toBe("free-b");
      expect(await result.locator("[data-disclosure-answer]").innerText()).toContain(CANARY_ANSWER);

      // Notes and connections were NEVER mutated by the answer.
      expect(rowsOf(root, "horizon-note%")).toBe(notesBefore);
      expect(rowsOf(root, "horizon-connections")).toBe(connsBefore);

      // Closing the active answer clears it from the DOM; SQLite conversation holds ONLY the word-free row.
      await result.getByRole("button", { name: "Close answer" }).click();
      await result.waitFor({ state: "detached", timeout: 5_000 });

      const convoJson = rowsOf(root, "horizon-conversation");
      const convoRows = (JSON.parse(convoJson) as Array<{ value: string }>).map((r) => JSON.parse(r.value) as { kind: string });
      expect(convoRows.some((r) => r.kind === "disclosure")).toBe(true);
      expect(convoJson).toContain("free-b");
      expect(convoJson).not.toContain(CANARY_NOTE_A);
      expect(convoJson).not.toContain(CANARY_NOTE_B);
      expect(convoJson).not.toContain(CANARY_ANSWER);
    } finally {
      await context.close();
      await desk.stop();
      await workbench.stop(true);
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);

  test("stays truthfully unavailable when Workbench has no isolated disclosure endpoint", async () => {
    const root = mkdtempSync(join(tmpdir(), "disclosure-unavail-"));
    const desk = await start(root);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      for (const one of CASES) {
        await desk.store.commit({
          appends: [],
          records: [
            {
              collection: "horizon-cases",
              id: one.case_ref,
              expectedVersion: 0,
              value: { ...one, opened_at: new Date(Date.now() - 60_000 + 1_000 * CASES.indexOf(one)).toISOString(), ...desk.who },
            },
          ],
        });
      }
      const noteA = await saveNote(desk.store, { ...desk.who, input: { body: "First note", case_ref: CASE }, now: new Date(), timeZone: "UTC" });
      const noteB = await saveNote(desk.store, { ...desk.who, input: { body: "Second note", case_ref: CASE }, now: new Date(), timeZone: "UTC" });
      await saveConnection(
        { store: desk.store, who: desk.who, now: () => new Date(), caseOf: async () => ({ title: "Harbour watch" }) },
        {
          case_ref: CASE,
          connection_id: CONN_ID,
          expected_rev: 0,
          label: "offline check",
          follow: false,
          assessment: "none",
          first_note: noteA.note_id,
          first_rev: noteA.rev,
          second_note: noteB.note_id,
          second_rev: noteB.rev,
        },
      );

      const page = await open(context, desk.url, desk.code());
      await go(page, "pointer", page.getByRole("button", { name: /^Harbour watch/ }).first());
      await go(page, "pointer", page.getByRole("button", { name: "Work on this case" }));
      await page.locator("[data-connection]", { hasText: "offline check" }).click();
      await page.locator('#secondary [data-selected="connection"] [data-ask-unavailable]').waitFor({ timeout: 10_000 });
    } finally {
      await context.close();
      await desk.stop();
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);
});
