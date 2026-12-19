import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { governWorkshop, workshopPolicy } from "../scripts/workshop-governance.ts";
import { run as runEnv } from "../scripts/setup-env.ts";
import { setupEnv, setupMapping } from "../src/config/setup.ts";

const dir = mkdtempSync(join(tmpdir(), "horizon-workshop-gov-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const REF = `world:workbench@sha256:${"a".repeat(64)}`;

function rig(name: string, script: string) {
  const checkout = join(dir, name, "workbench");
  mkdirSync(join(checkout, ".sea", "interaction"), { recursive: true });
  writeFileSync(join(checkout, ".sea", "interaction", "interaction-model.sea"), "@namespace \"x\"\n");
  const domainforge = join(dir, name, "domainforge");
  writeFileSync(domainforge, `#!/bin/sh\n${script}\n`);
  chmodSync(domainforge, 0o755);
  const env = { HORIZON_SETUPS_BASE: join(dir, name, "setups") };
  const cell = setupMapping("testing", env).cell;
  mkdirSync(cell, { recursive: true });
  return { env, cell, input: { checkout, cell, socket: join(cell, "s.sock"), domainforge, realitytrace: "/rt", rtData: "/d", rtState: "/s" } };
}

test("the workshop's agent effects need approval, ahead of the rule that allows every capability", () => {
  const policy = `version: "0.1"\nrules:\n  - { name: horizon-capabilities, verdict: allow, actor_role: service, operation_kind: cognate_capability }\n`;
  const rules = (Bun.YAML.parse(workshopPolicy(policy)) as { rules: { name: string; requires_approval?: boolean; resources?: string[] }[] }).rules;
  expect(rules.map((r) => r.name)).toEqual(["workshop-agent-effects", "horizon-capabilities"]);
  expect(rules[0]).toMatchObject({ requires_approval: true });
  expect(rules[0]!.resources).toContain("expert.tool.invoke");
  expect(workshopPolicy(workshopPolicy(policy))).toBe(workshopPolicy(policy));
  expect(() => workshopPolicy("version: 1\n")).toThrow(/rules/);
});

test("the cell's workshop settings reach the workshop through setup-env, and are absent when it governs none", () => {
  const r = rig("ok", `echo '{"scope":{"world_ref":"${REF}"}}'`);
  expect(setupEnv("testing", "workbench", r.env).COGNATE_GOVERNANCE).toBeUndefined();
  expect(governWorkshop(r.input)).toEqual({ name: "workbench", base: "workshop-worlds", entry: "interaction-model.sea", files: ["interaction-model.sea"] });
  expect(existsSync(join(r.cell, "workshop-worlds", "interaction-model.sea"))).toBe(true);
  expect(setupEnv("testing", "workbench", r.env)).toMatchObject({ COGNATE_GOVERNANCE: "sea-forge", COGNATE_WORLD_REF: REF, COGNATE_SEA_FORGE_SOCKET: r.input.socket, COGNATE_REALITYTRACE_DATA_HOME: "/d" });
  expect(setupEnv("testing", "horizon", r.env).COGNATE_WORLD_REF).toBeUndefined();
});

test("no world identity means no settings", () => {
  for (const [name, script] of [["fails", "echo broken >&2; exit 1"], ["empty", "echo '{}'"]] as const) {
    const r = rig(name, script);
    expect(() => governWorkshop(r.input)).toThrow();
    expect(existsSync(join(r.cell, "workshop.json"))).toBe(false);
  }
});

test("a shell that was set up for a governed workshop loses those settings when the setup governs none", () => {
  const r = rig("stale", `echo '{"scope":{"world_ref":"${REF}"}}'`);
  const lines = (): string[] => {
    const out: string[] = [];
    expect(runEnv(["testing", "--service", "workbench"], r.env, (line) => out.push(line), () => undefined)).toBe(0);
    return out;
  };
  expect(lines().find((line) => line.startsWith("unset "))).toContain("COGNATE_GOVERNANCE COGNATE_SEA_FORGE_SOCKET COGNATE_WORLD_REF");
  governWorkshop(r.input);
  expect(lines().some((line) => line.startsWith("unset "))).toBe(false);

  // A broken file stops the Workbench, which needs it, and no other service.
  writeFileSync(join(r.cell, "workshop.json"), "{");
  expect(setupEnv("testing", "horizon", r.env).HORIZON_SETUP).toBe("testing");
  expect(() => setupEnv("testing", "workbench", r.env)).toThrow();
});
