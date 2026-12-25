import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installArtifactGate } from "../scripts/artifact-gate.ts";

test("the gate is written once, and a changed gate is never overwritten", () => {
  const cell = mkdtempSync(join(tmpdir(), "hz-gate-")), policy = join(cell, "policy.yaml");
  expect(() => installArtifactGate(cell, process.execPath)).toThrow("not a cell");
  writeFileSync(policy, 'version: "0.1"\nrules:\n  - { name: a, verdict: allow }\n');
  expect(installArtifactGate(cell, process.execPath)).toHaveLength(3);
  const after = readFileSync(policy, "utf8");
  expect(after).toStartWith('version: "0.1"\nrules:\n  - { name: a, verdict: allow }\n');
  expect(after.match(/gate_profile_ref: synthesize-domain-model@3/g)).toHaveLength(1);
  expect(installArtifactGate(cell, process.execPath)).toEqual([]);
  expect(readFileSync(policy, "utf8")).toBe(after);
  writeFileSync(join(cell, "artifacts/gate-profiles/synthesize-domain-model@3.json"), "{}");
  expect(() => installArtifactGate(cell, process.execPath)).toThrow("immutable");
});

test("a policy it cannot extend is left alone, and naming the gate in a comment is not having it", () => {
  const cell = mkdtempSync(join(tmpdir(), "hz-gate-")), policy = join(cell, "policy.yaml");
  const other = 'rules:\n  - { name: a, verdict: allow }\ndefaults:\n  - { name: b }\n';
  writeFileSync(policy, other);
  expect(() => installArtifactGate(cell, process.execPath)).toThrow("nothing was added");
  expect(readFileSync(policy, "utf8")).toBe(other);
  expect(existsSync(join(cell, "environments"))).toBe(false);
  writeFileSync(policy, "# synthesize-domain-model@3\nrules:\n  - { name: a, verdict: allow }\n");
  expect(installArtifactGate(cell, process.execPath)).toHaveLength(3);
});
