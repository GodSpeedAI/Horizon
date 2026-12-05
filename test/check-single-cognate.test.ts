import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

const SCRIPT = resolve(import.meta.dir, "../scripts/check-single-cognate.ts");
const work = mkdtempSync(join(tmpdir(), "single-cognate-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

function pkg(root: string, rel: string, name: string, version: string): void {
  const dir = join(root, rel);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version }));
}

function writeRootManifest(
  root: string,
  dependencies: Record<string, string>,
  overrides: Record<string, string> = {},
): void {
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "fixture", version: "0.1.0", dependencies, overrides }));
}

function writeTarball(path: string, name: string, version: string): void {
  const content = Buffer.from(JSON.stringify({ name, version }), "utf8");
  const header = Buffer.alloc(512, 0);
  const entryName = "package/package.json";
  header.write(entryName, 0, "utf8");
  header.write("0000644\0", 100, "utf8");
  header.write("0000000\0", 108, "utf8");
  header.write("0000000\0", 116, "utf8");
  header.write(`${content.length.toString(8).padStart(11, "0")}\0`, 124, "utf8");
  header.write("00000000000\0", 136, "utf8");
  header.write("        ", 148, "utf8");
  header.write("0", 156, "utf8");
  header.write("ustar\0", 257, "utf8");
  header.write("00", 263, "utf8");
  let checksum = 0;
  for (let i = 0; i < 512; i++) checksum += header[i]!;
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, "utf8");

  const padLen = (512 - (content.length % 512)) % 512;
  const tar = Buffer.concat([header, content, Buffer.alloc(padLen, 0), Buffer.alloc(1024, 0)]);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, gzipSync(tar));
}

function run(root: string): { code: number; stderr: string } {
  const r = Bun.spawnSync(["bun", "run", SCRIPT, root], { stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode ?? 1, stderr: r.stderr.toString() };
}

function clean(name: string, version = "0.11.0"): string {
  const root = join(work, name);
  rmSync(root, { recursive: true, force: true });
  pkg(root, "node_modules/@godspeedai/cognate-identity", "@godspeedai/cognate-identity", version);
  pkg(root, "node_modules/@godspeedai/cognate-a", "@godspeedai/cognate-a", version);
  pkg(root, "node_modules/@godspeedai/cognate-b", "@godspeedai/cognate-b", version);
  writeRootManifest(
    root,
    {
      "@godspeedai/cognate-identity": `file:./.cognate/vendor/godspeed-identity-${version}.tgz`,
      "@godspeedai/cognate-a": version,
    },
    {
      "@godspeedai/cognate-a": `file:./.cognate/vendor/godspeedai-cognate-a-${version}.tgz`,
      "@godspeedai/cognate-b": `file:./.cognate/vendor/godspeedai-cognate-b-${version}.tgz`,
    },
  );
  return root;
}

describe("check-single-cognate", () => {
  test("a clean tree passes", () => {
    expect(run(clean("clean")).code).toBe(0);
  });
  test("a duplicate nested under a scoped cognate package fails", () => {
    const root = clean("scoped");
    pkg(root, "node_modules/@godspeedai/cognate-b/node_modules/@godspeedai/cognate-a", "@godspeedai/cognate-a", "0.11.0");
    const r = run(root);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("@godspeedai/cognate-a installed 2x");
  });
  test("a nested copy at a different version, under an unscoped dependent, fails", () => {
    const root = clean("unscoped");
    pkg(root, "node_modules/other/node_modules/@godspeedai/cognate-a", "@godspeedai/cognate-a", "0.11.1");
    expect(run(root).code).toBe(1);
  });
  test("a duplicate under a scoped non-cognate package fails", () => {
    const root = clean("scoped-other");
    pkg(root, "node_modules/@x/y/node_modules/@godspeedai/cognate-b", "@godspeedai/cognate-b", "0.11.0");
    expect(run(root).code).toBe(1);
  });
  test("a duplicate @godspeedai/cognate-identity nested under another package fails", () => {
    const root = clean("dup-identity");
    pkg(root, "node_modules/other/node_modules/@godspeedai/cognate-identity", "@godspeedai/cognate-identity", "0.11.0");
    const r = run(root);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("@godspeedai/cognate-identity installed 2x");
  });
  test("installed @godspeedai/cognate-identity version skew against file: tarball declaration fails", () => {
    const root = clean("identity-skew");
    pkg(root, "node_modules/@godspeedai/cognate-identity", "@godspeedai/cognate-identity", "0.1.0");
    const r = run(root);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("@godspeedai/cognate-identity");
  });
  test("declared dependency version skew against installed cognate package fails", () => {
    const root = clean("dep-skew");
    pkg(root, "node_modules/@godspeedai/cognate-a", "@godspeedai/cognate-a", "0.10.0");
    const r = run(root);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("@godspeedai/cognate-a");
  });
  test("override version skew against installed transitive cognate package fails", () => {
    const root = clean("override-skew");
    pkg(root, "node_modules/@godspeedai/cognate-b", "@godspeedai/cognate-b", "0.8.0");
    const r = run(root);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("@godspeedai/cognate-b");
  });
  test("non-exact semver range in dependencies fails exact equality check", () => {
    const root = clean("range-dep");
    writeRootManifest(
      root,
      {
        "@godspeedai/cognate-identity": "file:./.cognate/vendor/godspeed-identity-0.11.0.tgz",
        "@godspeedai/cognate-a": "^0.11.0",
      },
      {
        "@godspeedai/cognate-a": "file:./.cognate/vendor/godspeedai-cognate-a-0.11.0.tgz",
        "@godspeedai/cognate-b": "file:./.cognate/vendor/godspeedai-cognate-b-0.11.0.tgz",
      },
    );
    const r = run(root);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("@godspeedai/cognate-a");
  });
  test("real tarball manifest version mismatch against installed manifest fails", () => {
    const root = clean("tarball-manifest-skew");
    writeTarball(join(root, ".cognate/vendor/godspeed-identity-0.11.0.tgz"), "@godspeedai/cognate-identity", "0.10.0");
    const r = run(root);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("@godspeedai/cognate-identity");
  });
  test("real aligned tarballs pass", () => {
    const root = clean("tarball-aligned");
    writeTarball(join(root, ".cognate/vendor/godspeed-identity-0.11.0.tgz"), "@godspeedai/cognate-identity", "0.11.0");
    writeTarball(join(root, ".cognate/vendor/godspeedai-cognate-a-0.11.0.tgz"), "@godspeedai/cognate-a", "0.11.0");
    writeTarball(join(root, ".cognate/vendor/godspeedai-cognate-b-0.11.0.tgz"), "@godspeedai/cognate-b", "0.11.0");
    expect(run(root).code).toBe(0);
  });
  test("missing @godspeedai/cognate-identity fails", () => {
    const root = clean("missing-identity");
    rmSync(join(root, "node_modules/@godspeedai/cognate-identity"), { recursive: true, force: true });
    const r = run(root);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("@godspeedai/cognate-identity");
  });
  test("unlisted transitive cognate package with skewed version fails", () => {
    const root = clean("transitive-skew");
    pkg(root, "node_modules/@godspeedai/cognate-c", "@godspeedai/cognate-c", "0.8.0");
    const r = run(root);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("@godspeedai/cognate-c");
  });
});
