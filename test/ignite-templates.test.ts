/**
 * #224 R5: a fresh ignite cell must offer case templates (`case_entry_options` non-empty). Ignite and the
 * seed port share one copy path (`installSeedTemplates`); this pins that a fresh cell gets every seed
 * template byte-identical to the in-repo source, that a rerun writes nothing, and that ignite calls it.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { installSeedTemplates, seedTemplatesPresent } from "../scripts/seed-data/install-templates.ts";
import { TEMPLATES } from "../scripts/seed-data/data.ts";

const repo = join(dirname(import.meta.path), "..");

describe("ignite installs the case templates", () => {
  test("a fresh cell gets every seed template, byte-identical to the source", () => {
    const cell = join(mkdtempSync(join(tmpdir(), "ignite-templates-")), "cell");
    const written = installSeedTemplates(cell);
    expect(written).toEqual([...TEMPLATES]);
    expect(seedTemplatesPresent(cell)).toEqual([...TEMPLATES]);
    const offered = readdirSync(join(cell, "templates")).filter((f) => f.endsWith(".yaml"));
    expect(offered.length).toBeGreaterThan(0);
    for (const name of TEMPLATES) {
      const sourcePath = join(repo, "scripts", "seed-data", "templates", `${name}.yaml`);
      expect(readFileSync(join(cell, "templates", `${name}.yaml`), "utf8")).toBe(readFileSync(sourcePath, "utf8"));
    }
  });

  test("a rerun writes nothing", () => {
    const cell = join(mkdtempSync(join(tmpdir(), "ignite-templates-")), "cell");
    expect(installSeedTemplates(cell)).toEqual([...TEMPLATES]);
    expect(installSeedTemplates(cell)).toEqual([]);
    expect(existsSync(join(cell, "templates"))).toBe(true);
  });

  test("ignite installs through the shared path", () => {
    const ignite = readFileSync(join(repo, "scripts", "ignite.ts"), "utf8");
    expect(ignite).toContain("installSeedTemplates(cell)");
  });
});
