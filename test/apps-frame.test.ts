import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AppFrameStore, frameResponse } from "../src/ui/apps/frame.ts";

const NONCE = "00112233445566778899aabbccddeeff";
const bundle = (over: Record<string, unknown> = {}) => ({ id: "app-1", kind: "static-html", entry: "index.html", files: [{ path: "index.html", bytes: 20 }], ...over });
const html = "<p>hello</p><script>window.ran=1</script>";
const store = (granted: string[] = [], over: Record<string, unknown> = {}) => {
  const s = new AppFrameStore();
  s.install(bundle(over), html, granted);
  return s;
};

describe("app frame route (#146 AC2: own response CSP)", () => {
  test("serves the app with exactly its own CSP, sandbox policy, nosniff and no cookies", async () => {
    const res = frameResponse(store().frame("app-1", NONCE));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("set-cookie")).toBeNull();
    const csp = (res.headers.get("content-security-policy") ?? "").split(", ");
    expect(csp).toHaveLength(2);
    expect(csp[0]).toBe("default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");
    expect(csp[1]).toBe("sandbox allow-scripts");
    const body = await res.text();
    expect(body).toContain("<p>hello</p>");
    expect(body).toContain(NONCE);
  });
  test("install-granted domains (that the app requested) appear in connect-src, nothing else changes", () => {
    const s = store(["api.example.com", "other.example.com"], { network: { domains: ["api.example.com"] } });
    const csp = frameResponse(s.frame("app-1", NONCE)).headers.get("content-security-policy")!;
    expect(csp).toContain("connect-src https://api.example.com;");
    expect(csp).not.toContain("other.example.com");
  });
  test("unknown id, missing or malformed nonce: 404 with no body detail", async () => {
    const s = store();
    for (const [id, n] of [["nope", NONCE], ["app-1", null], ["app-1", ""], ["app-1", "XYZ"], ["app-1", "'; alert(1)"], ["../x", NONCE], ["", NONCE]] as const) {
      const res = frameResponse(s.frame(id, n));
      expect(res.status).toBe(404);
      expect(await res.text()).toBe("Not found");
    }
  });
  test("install refuses invalid, oversized, non-static-html bundles", () => {
    const s = new AppFrameStore();
    expect(() => s.install(bundle({ files: [{ path: "index.html", bytes: 6 * 1024 * 1024 }] }), html)).toThrow(/refused/);
    expect(() => s.install(bundle({ files: [{ path: "index.html", bytes: 1 }, { path: "x.sh", bytes: 1 }] }), html)).toThrow(/executable/);
    expect(() => s.install({ id: "w", kind: "workflow", files: [{ path: "a.yaml", bytes: 1 }] }, html)).toThrow(/static-html/);
  });
});

describe("desk wiring pinned in source (#146)", () => {
  const src = readFileSync(join(import.meta.dir, "../src/app.ts"), "utf8");
  test("the desk page CSP differs from the pre-#146 policy only by frame-src 'self' and the typefaces in its own stylesheet", () => {
    const m = /const DESK_CSP = "([^"]+)";/.exec(src)!;
    const before = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
    expect(m[1]!.replace(" frame-src 'self';", "").replace(" font-src data:;", "")).toBe(before);
    expect(m[1]).toContain("frame-src 'self';");
  });
  test("the frame route is wired, is not an open read, and nothing else serves apps", () => {
    expect(src).toContain("/^\\/desk\\/apps\\/([^/]+)\\/frame$/");
    expect(src).toContain("appFrames.frame(id, url.searchParams.get(\"nonce\"))");
    const open = /export const OPEN_READS[^;]+;/.exec(src)![0];
    expect(open).not.toContain("apps");
  });
});
