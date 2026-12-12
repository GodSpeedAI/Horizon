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
    expect(out).toContain("world:horizon@sha256:0a10c20d22ee11a184165005a553390e7a45ce0b858773e2220e442eb0cf9d2b");
    expect(out).toContain("world:horizon@sha256:a4b936deacc8ae90f2566317620a20ec9a4551831ef7e486c103b246cb6e1cbc");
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
