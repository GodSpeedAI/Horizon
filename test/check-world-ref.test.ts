import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const SCRIPT = resolve(import.meta.dir, "../scripts/check-world-ref.ts");
const ROOT = resolve(import.meta.dir, "..");

describe("check-world-ref", () => {
  test("the derived cognate ref matches the SEA-Forge 0.7.0 / DF 0.23.0 lockstep ref", () => {
    const r = Bun.spawnSync(["bun", "run", SCRIPT, ROOT], { stdout: "pipe", stderr: "pipe", cwd: ROOT });
    expect(r.exitCode).toBe(0);
    const out = r.stdout.toString();
    expect(out).toContain("world:horizon@sha256:75d49987f09a462b79d40c320e1b949e6a2b2e30fde74c8fb6325c5efa898110");
    expect(out).toContain("world:horizon@sha256:f83564dbce332177c4dccf2da4d3bd9b0b8ed6c517313abb93f04b66cfa325c4");
    expect(out).toContain("@godspeedai/domainforge@0.23.0");
  });
  test("a foreign root is refused instead of borrowing this checkout's adapter", () => {
    const foreign = mkdtempSync(resolve(tmpdir(), "world-ref-foreign-"));
    try {
      const r = Bun.spawnSync(["bun", "run", SCRIPT, foreign], { stdout: "pipe", stderr: "pipe", cwd: ROOT });
      expect(r.exitCode).toBe(1);
      expect(r.stderr.toString()).toContain("refusing root");
      expect(r.stdout.toString()).not.toContain("world-ref: ok");
    } finally {
      rmSync(foreign, { recursive: true, force: true });
    }
  });
});
