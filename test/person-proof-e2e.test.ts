/** In Chromium with a virtual authenticator: the desk's own Enrol and decision buttons still work, and a bare request from the page does not. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser } from "playwright-core";
import { binary, open, press, start } from "./support/desk-browser.ts";

describe.skipIf(binary === null)("person proof in the browser", () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch({ executablePath: binary!, headless: true }); });
  afterAll(async () => { await browser?.close(); });

  test("enrol a passkey, then accept a lesson with it", async () => {
    const root = mkdtempSync(join(tmpdir(), "person-"));
    const desk = await start(root);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const url = desk.url.replace("127.0.0.1", "localhost");
      const page = await open(context, url, desk.code());
      const cdp = await context.newCDPSession(page);
      await cdp.send("WebAuthn.enable", { enableUI: false });
      const { authenticatorId } = (await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })) as { authenticatorId: string };
      const signed = async (): Promise<number> => ((await cdp.send("WebAuthn.getCredentials", { authenticatorId })) as { credentials: { signCount: number }[] }).credentials[0]?.signCount ?? -1;

      await page.getByRole("button", { name: "Save", exact: true }).click();
      await page.getByRole("button", { name: "Enrol passkey in this browser" }).click();
      for (let i = 0; i < 100 && (await signed()) < 0; i += 1) await Bun.sleep(50);
      await page.waitForLoadState("load");
      await page.waitForFunction(() => document.body.innerText.includes("Enrol passkey in this browser") === false, undefined, { timeout: 10_000 });
      const before = await signed();

      const lesson = async (): Promise<string | undefined> => page.evaluate(async () => ((await (await fetch("/desk/lessons.json")).json()) as { lessons: { status: string }[] }).lessons[0]?.status);
      await page.evaluate(async () => { await fetch("/desk/lesson", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Always run the checks" }) }); });
      // What script in the page can send by itself decides nothing.
      const bare = await page.evaluate(async () => {
        const card = ((await (await fetch("/desk/decide.json")).json()) as { cards: { id: string; kind: string; preview: { code: string; records: unknown[] } }[] }).cards.find((c) => c.kind === "lesson")!;
        return ((await (await fetch("/desk/decide", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ card_id: card.id, choice: "accept", preview_code: card.preview.code, records: card.preview.records, reason: "by script" }) })).json()) as { code: string }).code;
      });
      expect([bare, await lesson()]).toEqual(["passkey_required", "proposed"]);

      await page.goto(url.replace(/\/desk$/, "/desk/approvals"));
      const card = page.locator("[data-card-id]").filter({ hasText: "Always run the checks" }).first();
      await press(page, "pointer", card.getByRole("button", { name: /^Accept/ }).first());
      const preview = page.locator("#decision-preview");
      const reason = preview.getByRole("textbox");
      if (await reason.count()) await reason.fill("agreed");
      await press(page, "pointer", preview.locator("[data-confirm]").or(preview.getByRole("button", { name: /^(Confirm|Accept)/ })).first());
      for (let i = 0; i < 200 && (await lesson()) === "proposed"; i += 1) await Bun.sleep(50);
      expect(await lesson()).toBe("active");
      expect(await signed()).toBeGreaterThan(before);
    } finally {
      await context.close();
      await desk.stop();
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);
});
