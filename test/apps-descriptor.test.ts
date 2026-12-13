import { describe, expect, test } from "bun:test";
import { APP_MAX_BYTES, APP_MAX_FILES, validateAppBundle } from "../src/ui/apps/descriptor.ts";

const file = (path: string, bytes = 10, extra: Record<string, unknown> = {}) => ({ path, bytes, ...extra });
const staticApp = (over: Record<string, unknown> = {}) => ({
  id: "app-1",
  kind: "static-html",
  entry: "index.html",
  files: [file("index.html"), file("app.js")],
  ...over,
});
const reasons = (raw: unknown, opts?: Parameters<typeof validateAppBundle>[1]): string[] => {
  const r = validateAppBundle(raw, opts);
  return r.ok ? [] : [...r.reasons];
};

describe("app descriptor validation (#146 AC1)", () => {
  test("a small static-html app validates", () => {
    const r = validateAppBundle(staticApp());
    expect(r.ok).toBe(true);
  });
  test("accepts exactly the caps and refuses one over (files)", () => {
    const at = Array.from({ length: APP_MAX_FILES }, (_, i) => file(i === 0 ? "index.html" : `f${i}.txt`, 1));
    expect(validateAppBundle(staticApp({ files: at })).ok).toBe(true);
    const over = [...at, file("extra.txt", 1)];
    expect(reasons(staticApp({ files: over })).join()).toMatch(/files/);
  });
  test("accepts exactly 5 MiB and refuses one byte over", () => {
    const at = [file("index.html", APP_MAX_BYTES)];
    expect(validateAppBundle(staticApp({ files: at })).ok).toBe(true);
    expect(reasons(staticApp({ files: [file("index.html", APP_MAX_BYTES), file("a.txt", 1)] })).join()).toMatch(/bytes|size/);
  });
  test("refuses an unauthorized executable by flag, mode bit, or extension", () => {
    expect(reasons(staticApp({ files: [file("index.html"), file("run", 1, { executable: true })] })).join()).toMatch(/executable/);
    expect(reasons(staticApp({ files: [file("index.html"), file("run", 1, { mode: 0o755 })] })).join()).toMatch(/executable/);
    for (const ext of ["x.sh", "x.exe", "x.bat", "x.ps1", "x.so", "x.dll", "x.dylib", "x.wasm", "x.cmd"]) {
      expect(reasons(staticApp({ files: [file("index.html"), file(ext)] })).join()).toMatch(/executable/);
    }
  });
  test("execSpawn must be absent or false", () => {
    expect(validateAppBundle(staticApp({ execSpawn: false })).ok).toBe(true);
    expect(reasons(staticApp({ execSpawn: true })).join()).toMatch(/execSpawn/);
  });
  test("an authorized executable is honoured only for workflow and skill kinds, never static-html", () => {
    const wf = { id: "wf", kind: "workflow", files: [file("flow.yaml"), file("run.sh", 1, { executable: true })] };
    expect(reasons(wf).join()).toMatch(/executable/);
    expect(validateAppBundle(wf, { authorizedExecutable: ["run.sh"] }).ok).toBe(true);
    const sa = staticApp({ files: [file("index.html"), file("run.sh", 1, { executable: true })] });
    expect(reasons(sa, { authorizedExecutable: ["run.sh"] }).join()).toMatch(/executable/);
  });
  test("kind checks", () => {
    expect(reasons(staticApp({ kind: "native" })).join()).toMatch(/kind/);
    expect(reasons({ ...staticApp(), entry: undefined }).join()).toMatch(/entry/);
    expect(reasons(staticApp({ entry: "missing.html" })).join()).toMatch(/entry/);
    expect(reasons(staticApp({ entry: "app.js" })).join()).toMatch(/entry/);
    expect(validateAppBundle({ id: "s1", kind: "skill", files: [file("SKILL.md")] }).ok).toBe(true);
    // only static-html carries an entry or a network request
    expect(reasons({ id: "s1", kind: "skill", files: [file("SKILL.md")], network: { domains: ["a.example.com"] } }).join()).toMatch(/network/);
  });
  test("paths: traversal, absolute, backslash, NUL, duplicates are refused", () => {
    for (const bad of ["../x.txt", "/etc/passwd", "a\\b.txt", "a\0b.txt", "a/../../b", ""]) {
      expect(validateAppBundle(staticApp({ files: [file("index.html"), file(bad)] })).ok).toBe(false);
    }
    expect(reasons(staticApp({ files: [file("index.html"), file("index.html")] })).join()).toMatch(/duplicate/);
  });
  test("non-objects, unknown fields, bad sizes and non-integers fail closed", () => {
    for (const raw of [null, undefined, 3, "x", [], {}]) expect(validateAppBundle(raw).ok).toBe(false);
    expect(validateAppBundle({ ...staticApp(), surprise: 1 }).ok).toBe(false);
    for (const bytes of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "5"]) {
      expect(validateAppBundle(staticApp({ files: [file("index.html", bytes as number)] })).ok).toBe(false);
    }
  });
  test("requested network domains must be plain https hostnames (no wildcard, scheme, path, port, IP)", () => {
    expect(validateAppBundle(staticApp({ network: { domains: ["api.example.com"] } })).ok).toBe(true);
    for (const bad of ["*.example.com", "https://a.com", "a.com/x", "a.com:8080", "127.0.0.1", "localhost", "a.com;script-src *", "a b.com", "*"]) {
      expect(validateAppBundle(staticApp({ network: { domains: [bad] } })).ok).toBe(false);
    }
  });
});
