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
    expect(out).toContain("world:horizon@sha256:f7048869146491597cd57271e609a2dab59c754298485c12009457a52a8d2cf7");
    expect(out).toContain("world:horizon@sha256:2ea052f849c38d53b6bd7a54bf1832ee90e755b6d5558d93d2eac32b533d77f2");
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
