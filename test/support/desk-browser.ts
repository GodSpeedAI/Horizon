/** What the Desk journeys in Chromium share: a real Horizon on a throwaway store, a paired page, and two hands. */
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { BrowserContext, Locator, Page } from "playwright-core";
import { createApplication, type HorizonApplication } from "../../src/app.ts";
import { horizonDocument, writeConfig } from "./config.ts";

function chromePath(): string | null {
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(cache)) return null;
  for (const entry of readdirSync(cache).filter((name) => name.startsWith("chromium_headless_shell-")).sort().reverse()) {
    const path = join(cache, entry, "chrome-headless-shell-linux64", "chrome-headless-shell");
    if (existsSync(path)) return path;
  }
  return null;
}
export const binary = chromePath();
if (binary === null) console.warn("browser journeys skipped (NOT_RUN): no Chromium build in the Playwright cache");
export const CASES = [{ case_ref: "case:board", purpose: "Harbour watch" }, { case_ref: "case:other", purpose: "Other errand" }];

/** The screen as it is in this checkout, built once for each test process: never missing, never an older one. */
let built = false;
function buildDesk(): void {
  if (built) return;
  const run = Bun.spawnSync(["bun", "run", "build:desk"], { cwd: join(import.meta.dir, "../..") });
  if (run.exitCode !== 0) throw new Error(`build:desk failed: ${run.stderr.toString().slice(-400)}`);
  built = true;
}

export async function start(root: string, more: Record<string, unknown> = {}, options: Partial<Parameters<typeof createApplication>[0]> = {}) {
  buildDesk();
  const configPath = await writeConfig(join(root, "horizon.toml"), { ...horizonDocument({ storePath: join(root, "app.sqlite"), secretPath: join(root, "launch.secret") }), ...more });
  const saved = { a: process.env.HORIZON_AGENT_KEY_FILE, s: process.env.HORIZON_SECRET_FILE };
  process.env.HORIZON_AGENT_KEY_FILE = join(root, "agent.key");
  process.env.HORIZON_SECRET_FILE = join(root, "launch.secret");
  const app: HorizonApplication = await createApplication({ configPath, deskRoot: join(root, "desk"), ...options });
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
export const rowsOf = (root: string, like: string): string => {
  const db = new Database(join(root, "app.sqlite"), { readonly: true });
  try { return JSON.stringify(db.query("SELECT collection, id, version, value FROM records WHERE collection LIKE ? ORDER BY 1, 2").all(like)); } finally { db.close(); }
};
export async function open(context: BrowserContext, url: string, code: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(url);
  const box = page.getByLabel("Pairing code");
  if (await box.waitFor({ timeout: 4_000 }).then(() => true, () => false)) { await box.fill(code); await box.press("Enter"); }
  return page;
}
/** Goes to a control as the run's hand does, and uses it. */
export async function press(page: Page, mode: "pointer" | "keyboard", target: Locator): Promise<void> {
  await target.waitFor({ timeout: 15_000 });
  if (mode === "pointer") return target.click();
  const at = (): Promise<boolean> => target.evaluate((el) => el === document.activeElement);
  for (let i = 0; i < 250 && !(await at()); i += 1) {
    // Tab belongs to the writing box while one is in it; Esc leaves it, as it says there.
    if (await page.evaluate(() => document.activeElement?.closest('form[aria-label="Composer"]') !== null && document.activeElement?.tagName === "TEXTAREA")) {
      // F6 goes on to Details, for what lies there.
      await page.keyboard.press((await target.evaluate((el) => el.closest("#secondary") !== null)) ? "F6" : "Escape");
      // While the box still has the focus, Tab would change its mode instead.
      await page.waitForFunction(() => document.activeElement?.tagName !== "TEXTAREA", undefined, { timeout: 5_000 });
    }
    // Towards the control: it lies before or after the focus.
    const back = await target.evaluate((el) => document.activeElement !== document.body && (el.compareDocumentPosition(document.activeElement!) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
    await page.keyboard.press(back ? "Shift+Tab" : "Tab");
  }
  if (!(await at())) throw new Error(`the control was not reached by Tab: ${target}; the focus is on ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120))}`);
  await page.keyboard.press((await target.getAttribute("type")) === "checkbox" ? "Space" : "Enter");
}
/** What one passed run leaves for the evidence, when a place for it is named. */
export function record(out: string | undefined, run: string, facts: Record<string, unknown>): void {
  if (!out) return;
  const git = (...args: string[]): string => Bun.spawnSync(["git", ...args]).stdout.toString().trim();
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, `${run}.json`), `${JSON.stringify({ run, ran_at: new Date().toISOString(), commit: git("rev-parse", "HEAD"), clean: git("status", "--porcelain") === "", passed: true, outcome: "every assertion of the journey held", ...facts }, null, 2)}\n`);
}
