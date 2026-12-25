import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

test("a rule for another role does not count, and a failed install leaves no half gate", () => {
  const cell = mkdtempSync(join(tmpdir(), "hz-gate-")), policy = join(cell, "policy.yaml");
  const gate = join(cell, "artifacts/gate-profiles/synthesize-domain-model@3.json"), environment = join(cell, "environments/domain_model@1.2.0.yaml");
  writeFileSync(policy, "rules:\n  - { name: a, verdict: allow, actor_role: service, operation_kind: transition_artifact_stage, gate_profile_ref: synthesize-domain-model@3 }\n");
  mkdirSync(join(gate, ".."), { recursive: true });
  writeFileSync(gate, "{}");
  expect(() => installArtifactGate(cell, process.execPath)).toThrow("immutable");
  expect(existsSync(environment)).toBe(false);
  rmSync(gate);
  chmodSync(policy, 0o400);
  expect(() => installArtifactGate(cell, process.execPath)).toThrow();
  expect([existsSync(environment), existsSync(gate)]).toEqual([false, false]);
  chmodSync(policy, 0o600);
  expect(installArtifactGate(cell, process.execPath)).toHaveLength(3);
  expect(readFileSync(policy, "utf8")).toContain("operator-submits-model-v3");
});

test("another rule under the gate's name is refused, not doubled", () => {
  const cell = mkdtempSync(join(tmpdir(), "hz-gate-"));
  writeFileSync(join(cell, "policy.yaml"), "rules:\n  - { name: operator-submits-model-v3, verdict: allow, actor_role: service }\n");
  expect(() => installArtifactGate(cell, process.execPath)).toThrow("different rule named");
  expect(existsSync(join(cell, "environments"))).toBe(false);
});
