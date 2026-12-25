import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installArtifactGate } from "../scripts/artifact-gate.ts";

test("the gate is written once, and a changed gate is never overwritten", () => {
  const cell = mkdtempSync(join(tmpdir(), "hz-gate-")), policy = join(cell, "policy.yaml");
  expect(() => installArtifactGate(cell)).toThrow("not a cell");
  writeFileSync(policy, 'version: "0.1"\nrules:\n  - { name: a, verdict: allow }\n');
  expect(installArtifactGate(cell)).toHaveLength(3);
  const after = readFileSync(policy, "utf8");
  expect(after).toStartWith('version: "0.1"\nrules:\n  - { name: a, verdict: allow }\n');
  expect(after.match(/gate_profile_ref: synthesize-domain-model@1/g)).toHaveLength(1);
  expect(installArtifactGate(cell)).toEqual([]);
  expect(readFileSync(policy, "utf8")).toBe(after);
  writeFileSync(join(cell, "artifacts/gate-profiles/synthesize-domain-model@1.json"), "{}");
  expect(() => installArtifactGate(cell)).toThrow("immutable");
});
