/**
 * Let DomainForge decide when a registered domain model is accepted as intellectual work.
 *
 *   bun run scripts/artifact-gate.ts --cell <cell> [--sea-forge <the sea-forge beside sea-forge-server>]
 *
 * It writes the three things SEA-Forge needs for a stage change: an immutable gate profile, the environment its
 * evaluator runs in, and the policy rules that name them. The evaluator is `sea-forge validate`, which has DomainForge
 * read the registered bytes. SEA-Forge places them at `artifact/1`. Running it again changes nothing.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

const ENVIRONMENT = "domain_model@1.1.0", GATE = "synthesize-domain-model@2";
// SEA-Forge runs only the `sea-forge` beside its own server, and only by its full path. A bare name is refused.
const environmentFor = (seaForge: string) => ({
  name: "domain_model", version: "1.1.0", description: "DomainForge reads the registered model", base: [],
  provides: { commands: ["sea-forge"] },
  evaluators: { reads: { kind: "command", argv: [seaForge, "validate", "artifact/1"], score_from: "exit" } },
});
const evaluator = `${ENVIRONMENT}.reads`;
const profile = {
  version: "0.2", profile_ref: GATE, artifact_types: ["sea_model"], transition_kind: "synthesize", required_metadata: [],
  evaluator_refs: [evaluator], evaluator_thresholds: { [evaluator]: 1 }, semantic_reference_classes: [], required_rights_review: [],
  required_settlement_strength: "local", qualifying_value_evidence_kinds: [], requires_approval: false, attestation_mode: null,
};
const rules = [
  "  # DomainForge decides whether a registered model moves from cognitive to intellectual (scripts/artifact-gate.ts)",
  `  - { name: operator-submits-model, verdict: allow, actor_role: operator, operation_kind: transition_artifact_stage, transition_kind: synthesize, from_stage: cognitive, to_stage: intellectual, modes: [promote], gate_profile_ref: ${GATE}, required_settlement_strength: local, qualifying_value_evidence_kinds: [], requires_approval: false }`,
  `  - { name: sea-forge-validates-model, verdict: allow, actor_role: operator, operation_kind: execute_command, argv0: sea-forge, environment: ${ENVIRONMENT} }`,
];

export function installArtifactGate(cell: string, seaForge: string): string[] {
  const program = realpathSync(seaForge);
  const policy = join(cell, "policy.yaml");
  if (!existsSync(policy)) throw new Error(`${cell} is not a cell: it has no policy.yaml`);
  const done: string[] = [];
  const put = (path: string, text: string) => {
    if (existsSync(path)) {
      if (readFileSync(path, "utf8") !== text) throw new Error(`${path} exists and is different. A gate is immutable: give the new one a new version.`);
      return;
    }
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text, { mode: 0o600 });
    done.push(path);
  };
  // JSON is YAML, and SEA-Forge reads this file as YAML.
  put(join(cell, "environments", `${ENVIRONMENT}.yaml`), `${JSON.stringify(environmentFor(program), null, 2)}\n`);
  put(join(cell, "artifacts", "gate-profiles", `${GATE}.json`), JSON.stringify(profile, null, 2));
  const text = readFileSync(policy, "utf8");
  if (!text.includes(GATE)) {
    if (!/\n {2}- [\s\S]*$/.test(text)) throw new Error("policy.yaml does not end with its rules, so nothing was added to it");
    writeFileSync(policy, `${text.trimEnd()}\n${rules.join("\n")}\n`);
    done.push(policy);
  }
  return done;
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { cell: { type: "string" }, "sea-forge": { type: "string" } } });
  if (!values.cell) { console.error("Say which cell: --cell <path>"); process.exit(2); }
  const program = values["sea-forge"] ?? Bun.which("sea-forge");
  if (!program) { console.error("Say where the sea-forge beside your server is: --sea-forge <path>"); process.exit(2); }
  const done = installArtifactGate(values.cell, program);
  console.log(done.length ? `Written:\n${done.map((p) => `  ${p}`).join("\n")}` : "Already in place.");
  // A cell that already has an active policy keeps it until its operator replaces it.
  if (done.length && existsSync(join(values.cell, "authority", "active-policy.json"))) console.log(`Make it the active policy with:\n  ${program} policy install ${join(values.cell, "policy.yaml")} --root ${values.cell}`);
}
