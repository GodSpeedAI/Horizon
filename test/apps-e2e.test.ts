/**
 * Real-browser proof for sandboxed generated apps (#146): Chromium (playwright-core). Skipped, with a warning, when no
 * Chromium build is installed. The host page, frame route response and bridge are the real modules; only the desk shell is a stub.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser } from "playwright-core";
import { AppFrameStore, frameResponse } from "../src/ui/apps/frame.ts";

setDefaultTimeout(60_000);
function chromePath(): string | null {
  const cache = join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(cache)) return null;
  for (const entry of readdirSync(cache).filter((n) => n.startsWith("chromium-")).sort().reverse()) {
    for (const c of ["chrome-linux64/chrome", "chrome-linux/chrome"]) if (existsSync(join(cache, entry, c))) return join(cache, entry, c);
  }
  for (const entry of readdirSync(cache).filter((n) => n.startsWith("chromium_headless_shell-")).sort().reverse()) {
    const c = "chrome-headless-shell-linux64/chrome-headless-shell";
    if (existsSync(join(cache, entry, c))) return join(cache, entry, c);
  }
  return null;
}
const binary = chromePath();
const suite = binary === null ? describe.skip : describe;
if (binary === null) console.warn("apps-e2e skipped (NOT_RUN): no Chromium build under ~/.cache/ms-playwright");

const APP_HTML = `<p id="out">app</p><script>
(async () => {
  const r = {};
  try { r.cookie = "read:" + document.cookie; } catch (e) { r.cookie = "threw:" + e.name; }
  try { r.parent = "read:" + parent.document.cookie; } catch (e) { r.parent = "threw:" + e.name; }
  try { r.storage = "read:" + localStorage.length; } catch (e) { r.storage = "threw:" + e.name; }
  for (const [k, url] of [["fetchSame", "/host.js"], ["fetchOther", "https://example.com/"]]) {
    try { await fetch(url); r[k] = "ok"; } catch (e) { r[k] = "blocked"; }
  }
  const snap = await new Promise((res) => { window.horizon.onSnapshot(res); });
  r.snapshot = JSON.stringify(snap);
  window.horizon.proposeAction("test.report", r);
})();
</script>`;

suite("sandboxed app in Chromium", () => {
  let browser: Browser;
  let server: ReturnType<typeof Bun.serve>;
  let hostJs = "";
  beforeAll(async () => {
    const built = await Bun.build({ entrypoints: [join(import.meta.dir, "support/apps-host.ts")], target: "browser" });
    if (!built.success) throw new Error(built.logs.map(String).join("\n"));
    hostJs = await built.outputs[0]!.text();
    const store = new AppFrameStore();
    store.install({ id: "app-1", kind: "static-html", entry: "index.html", files: [{ path: "index.html", bytes: APP_HTML.length }] }, APP_HTML);
    server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/host") {
          return new Response(`<!doctype html><html><body><script src="/host.js"></script></body></html>`, {
            headers: { "content-type": "text/html", "content-security-policy": "default-src 'none'; script-src 'self'; connect-src 'self'; frame-src 'self'", "set-cookie": "horizon_session=SECRET; Path=/" },
          });
        }
        if (url.pathname === "/host.js") return new Response(hostJs, { headers: { "content-type": "text/javascript" } });
        const m = /^\/desk\/apps\/([^/]+)\/frame$/.exec(url.pathname);
        if (m) return frameResponse(store.frame(m[1]!, url.searchParams.get("nonce")));
        return new Response("no", { status: 404 });
      },
    });
    browser = await chromium.launch({ executablePath: binary ?? undefined, headless: true });
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
    server?.stop(true);
  });

  test("inline script runs and talks through the bridge; no cookie, storage, parent or network access", async () => {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.port}/host`);
    await page.waitForFunction(() => (window as unknown as { __queue: { pending(): unknown[] } }).__queue.pending().length > 0, undefined, { timeout: 20_000 });
    const proposal = (await page.evaluate(() => (window as unknown as { __queue: { pending(): unknown[] } }).__queue.pending()[0])) as { action: string; params: Record<string, string> };
    expect(proposal.action).toBe("test.report");
    const r = proposal.params;
    expect(r.cookie).toMatch(/^threw:/); // a null-origin document may not read cookies at all
    expect(r.cookie).not.toContain("SECRET");
    expect(r.parent).toMatch(/^threw:/);
    expect(r.storage).toMatch(/^threw:/);
    expect(r.fetchSame).toBe("blocked");
    expect(r.fetchOther).toBe("blocked");
    expect(r.snapshot).toContain("hello from the host");
    expect(r.snapshot).not.toMatch(/SHOULD-NOT-LEAK|SECRET/);
    await page.close();
  });

  test("the frame URL with a bad nonce is a 404 in the browser too", async () => {
    const res = await fetch(`http://127.0.0.1:${server.port}/desk/apps/app-1/frame?nonce=bad`);
    expect(res.status).toBe(404);
  });
});
