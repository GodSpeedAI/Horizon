/**
 * One cell governs both products. `ignite --workshop <checkout>` adds the workshop's own world and its approval rules to
 * Horizon's SEA-Forge cell, so both share one authority, one ledger and one record keeper. The settings the workshop starts
 * with are left in `<cell>/workshop.json`, where `setup-env.ts --service workbench` reads them.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { WORKSHOP_ENV_FILE } from "../src/config/setup.ts";

const ENTRY = "interaction-model.sea";
const BASE = "workshop-worlds";

/** Agent effects wait for the operator. First in the policy, because SEA-Forge takes the first rule that matches. */
const APPROVAL_RULE = `  - name: workshop-agent-effects
    verdict: allow
    requires_approval: true
    actor_role: service
    operation_kind: cognate_capability
    resources: ["tool.edit", "tool.bash", "tool.run_code", "expert.tool.invoke", "plugin.install", "plugin.uninstall"]
`;

/** The policy with the workshop's approval rule in front; unchanged when it already has one. */
export function workshopPolicy(policy: string): string {
  if (policy.includes("name: workshop-agent-effects")) return policy;
  const rules = /^rules:[ \t]*\n/m;
  if (!rules.test(policy)) throw new Error("the cell policy has no `rules:` list to add the workshop's approval rule to");
  return policy.replace(rules, (line) => line + APPROVAL_RULE);
}

export interface WorkshopWorld {
  readonly name: "workbench";
  readonly base: string;
  readonly entry: string;
  readonly files: readonly string[];
}

/** Copies the workshop's world into the cell, derives its identity with DomainForge, and leaves the workshop its settings. */
export function governWorkshop(input: { readonly checkout: string; readonly cell: string; readonly socket: string; readonly domainforge: string; readonly realitytrace: string; readonly rtData: string; readonly rtState: string }): WorkshopWorld {
  const source = join(input.checkout, ".sea", "interaction", ENTRY);
  if (!existsSync(source)) throw new Error(`${input.checkout} is not a Workbench checkout: it has no .sea/interaction/${ENTRY}`);
  const base = join(input.cell, BASE);
  rmSync(base, { recursive: true, force: true });
  mkdirSync(base, { recursive: true });
  copyFileSync(source, join(base, ENTRY));
  const derived = spawnSync(input.domainforge, ["envelope", "--emit", "cep", "--world-name", "workbench", ENTRY], { cwd: base, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (derived.status !== 0) throw new Error(`DomainForge could not derive the workshop's world: ${(derived.stderr ?? "").trim().slice(0, 400)}`);
  const worldRef = (JSON.parse(derived.stdout) as { scope?: { world_ref?: unknown } }).scope?.world_ref;
  if (typeof worldRef !== "string" || !worldRef.startsWith("world:workbench@sha256:")) throw new Error("DomainForge gave the workshop's world no identity");
  writeFileSync(
    join(input.cell, WORKSHOP_ENV_FILE),
    `${JSON.stringify(
      {
        COGNATE_GOVERNANCE: "sea-forge",
        COGNATE_SEA_FORGE_SOCKET: input.socket,
        COGNATE_WORLD_REF: worldRef,
        COGNATE_SEA_FORGE_OPERATOR: "operator",
        COGNATE_REALITYTRACE_BIN: input.realitytrace,
        COGNATE_REALITYTRACE_DATA_HOME: input.rtData,
        COGNATE_REALITYTRACE_STATE_HOME: input.rtState,
      },
      null,
      2,
    )}\n`,
  );
  return { name: "workbench", base: BASE, entry: ENTRY, files: [ENTRY] };
}
