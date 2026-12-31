/**
 * The desk as a person has it: a separate Horizon started in its own terminal, a real browser, and the code typed where it is
 * shown. Needs Chromium, `script`, and a DomainForge with the institution projection; without one it is skipped and says so.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { resolveDomainforgeBin } from "../src/adapters/domainforge-cli.ts";
import { binary } from "./support/desk-browser.ts";

setDefaultTimeout(60_000);
const ROOT = join(import.meta.dir, ".."), RESEARCH = join(ROOT, "examples/organizations/research/documents/CHARTER.md");
const projection = spawnSync(resolveDomainforgeBin(), ["project", "--help"], { encoding: "utf8" }).stdout?.includes("institution") ?? false;
const missing = [!binary && "Chromium", !projection && "a DomainForge with the institution projection", !Bun.which("script") && "script", !existsSync(join(ROOT, "dist/desk")) && "the built desk (bun run build:desk)"].filter(Boolean);
if (missing.length) console.warn(`[organization] NOT RUN in a browser: missing ${missing.join(", ")}.`);

describe.skipIf(missing.length > 0)("an organization, in a browser", () => {
  let data: string, proc: Bun.Subprocess<"pipe", "pipe", "pipe">, browser: Browser, page: Page, printed = "";
  const until = async (what: RegExp, from = 0): Promise<string> => {
    for (const end = Date.now() + 30_000; Date.now() < end; await Bun.sleep(50)) { const m = what.exec(printed.slice(from)); if (m) return m[1] ?? m[0]; }
    throw new Error(`the terminal never showed ${what}`);
  };
  beforeAll(async () => {
    data = mkdtempSync(join(tmpdir(), "org-e2e-"));
    proc = Bun.spawn(["script", "-qfc", `bun run src/main.ts serve --port 0 --data ${data}`, "/dev/null"], { cwd: ROOT, stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, HORIZON_SETUP: "", HORIZON_TERMINAL_SOCKET: "" } });
    void (async () => { const text = new TextDecoder(); for await (const chunk of proc.stdout) printed += text.decode(chunk).replaceAll("\r", ""); })();
    const url = await until(/listening on (http:\S+)/);
    browser = await chromium.launch({ executablePath: binary!, headless: true });
    page = await browser.newPage(); page.setDefaultTimeout(15_000);
    await page.goto(new URL("desk", url).href);
    await page.locator("#pairing-code, .desk").first().waitFor();
    if (await page.locator("#pairing-code").isVisible()) { await page.locator("#pairing-code").fill(await until(/\b([2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4})\b/)); await page.locator("#pairing-code").press("Enter"); }
    await page.locator(".desk").waitFor();
  }, 90_000);
  afterAll(async () => { await browser?.close(); proc?.kill(); await proc?.exited; rmSync(data, { recursive: true, force: true }); });

  test("a described institution is approved only by the code typed on Horizon's own terminal", async () => {
    await page.getByRole("button", { name: /^Organization/ }).first().click();
    await page.getByLabel("Name", { exact: true }).fill("Test institute");
    await page.locator("input[type=file]").setInputFiles(RESEARCH);
    await page.getByLabel("This organization does not exist yet").check();
    await page.getByRole("button", { name: "Read them" }).click();
    await page.getByRole("tab", { name: "Model" }).click();
    await page.locator(".org-lanes").waitFor();
    const approve = page.getByRole("button", { name: "Approve this model" }), from = printed.length;
    await approve.click();
    await page.locator('.org-said[data-tone="wait"]').waitFor();
    // The page goes on asking by itself. However often it does, asking is not confirming.
    expect(await approve.isDisabled()).toBe(true);
    await Bun.sleep(4_000);
    expect(await page.locator('.org-said[data-tone="wait"]').count()).toBe(1);
    expect(await approve.count()).toBe(1);
    const shown = printed.slice(from), code = [...shown.matchAll(/Code: (\d{6})/g)].at(-1)![1]!;
    proc.stdin.write(`${code}\n`); proc.stdin.flush();
    await until(/Confirmed\./, from);
    await page.locator('.org-said[data-tone="ok"]').waitFor();
    expect(await approve.count()).toBe(0);
  });

  test("an alternative is drawn and tried, and its numbers are called simulated", async () => {
    await page.getByRole("tab", { name: "Alternatives" }).click();
    await page.getByRole("button", { name: "Draw another" }).click();
    await page.getByLabel("Name", { exact: true }).fill("Publish without review");
    await page.getByLabel("Step", { exact: true }).selectOption("publish-finding");
    await page.getByLabel("Change", { exact: true }).selectOption("after");
    await page.getByLabel("Step before").selectOption("draft-finding");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await page.getByRole("button", { name: "Draw it" }).click();
    await page.locator("#org-diff").waitFor();
    await page.getByRole("button", { name: "Run it" }).click();
    await page.locator(".org-results th", { hasText: "Publish without review" }).waitFor();
    expect(await page.locator(".org-results").innerText()).toContain("Simulated, not observed.");
  });

  test("after Ctrl+D on its terminal, the desk no longer asks for a code to be typed there", async () => {
    proc.stdin.write("\x04"); proc.stdin.flush();
    await Bun.sleep(500);
    await page.getByRole("tab", { name: "Alternatives" }).click();
    await page.getByRole("button", { name: "Publish without review" }).click();
    await page.getByRole("button", { name: "Adopt this arrangement" }).click();
    await page.locator(".org-said", { hasText: "cannot read what you type" }).waitFor();
  });

  test("without Workbench the desk says so and offers nothing to start", async () => {
    await page.getByRole("tab", { name: "At work" }).click();
    const panel = page.getByRole("tabpanel", { name: "At work" });
    await panel.getByText(/Workbench/).first().waitFor();
    expect(await page.getByRole("button", { name: "Set it up" }).count()).toBe(0);
  });
});
