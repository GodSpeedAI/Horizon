import { describe, expect, test } from "bun:test";
import { APP_SANDBOX, buildAppCsp, buildFrameDocument, effectiveAllowlist } from "../src/ui/apps/sandbox.ts";

describe("sandbox attribute and CSP builder (#146 AC2)", () => {
  test("sandbox is exactly allow-scripts and never allow-same-origin", () => {
    expect(APP_SANDBOX).toBe("allow-scripts");
    expect(APP_SANDBOX).not.toContain("allow-same-origin");
    expect(APP_SANDBOX).not.toContain("allow-top-navigation");
    expect(APP_SANDBOX).not.toContain("allow-forms");
    expect(APP_SANDBOX).not.toContain("allow-popups");
  });
  test("default CSP is connect-src 'none' and has no unsafe-eval or wildcard", () => {
    const csp = buildAppCsp({ requested: [], granted: [] });
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-src 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("img-src data:;");
    expect(csp).toContain("frame-ancestors 'self'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).not.toMatch(/(^|[\s;])\*/);
  });
  test("a requested domain without an install-time grant stays 'none'", () => {
    expect(buildAppCsp({ requested: ["api.example.com"], granted: [] })).toContain("connect-src 'none'");
  });
  test("a grant the app never requested is ignored", () => {
    expect(buildAppCsp({ requested: [], granted: ["evil.example.com"] })).toContain("connect-src 'none'");
    expect(effectiveAllowlist({ requested: ["a.example.com"], granted: ["b.example.com"] })).toEqual([]);
  });
  test("only requested AND granted domains are allowed, as https origins", () => {
    const csp = buildAppCsp({ requested: ["a.example.com", "b.example.com"], granted: ["a.example.com"] });
    expect(csp).toContain("connect-src https://a.example.com;");
    expect(csp).not.toContain("b.example.com");
  });
  test("a malformed granted domain cannot inject a directive", () => {
    const csp = buildAppCsp({ requested: ["a.com;script-src *"], granted: ["a.com;script-src *"] });
    expect(csp).toContain("connect-src 'none'");
    expect(csp).not.toContain("script-src *");
  });
  test("srcdoc puts the CSP meta first, escapes it, and embeds the nonce shim", () => {
    const csp = buildAppCsp({ requested: [], granted: [] });
    const doc = buildFrameDocument("<!doctype html><html><head><title>x</title></head><body>hi</body></html>", { csp, nonce: "abc12345" });
    expect(doc.indexOf("Content-Security-Policy")).toBeLessThan(doc.indexOf("<title>"));
    expect(doc).toContain("hi");
    expect(doc).toContain("abc12345");
    expect(doc).not.toContain("allow-same-origin");
  });
  test("a nonce that is not hex is refused", () => {
    const csp = buildAppCsp({ requested: [], granted: [] });
    expect(() => buildFrameDocument("<p/>", { csp, nonce: "'; alert(1); '" })).toThrow();
  });
  test("an app that carries its own CSP meta cannot loosen ours (ours is first; the doc is not trusted to remove it)", () => {
    const csp = buildAppCsp({ requested: [], granted: [] });
    const doc = buildFrameDocument(`<meta http-equiv="Content-Security-Policy" content="connect-src *"><p>x</p>`, { csp, nonce: "abcdef01" });
    expect(doc.indexOf("connect-src 'none'")).toBeLessThan(doc.indexOf("connect-src *"));
  });
});
