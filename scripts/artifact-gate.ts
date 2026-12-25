/**
 * Let DomainForge decide when a registered domain model is accepted as intellectual work.
 *
 *   bun run scripts/artifact-gate.ts --cell <cell> [--sea-forge <the sea-forge beside sea-forge-server>]
 *
 * It writes the three things SEA-Forge needs for a stage change: an immutable gate profile, the environment its
 * evaluator runs in, and the policy rules that name them. The evaluator is `sea-forge validate --domainforge`, which has DomainForge
 * read the registered bytes. SEA-Forge places them at `artifact/1`. Running it again changes nothing.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { parse } from "yaml";

const ENVIRONMENT = "domain_model@1.2.0", GATE = "synthesize-domain-model@3";
// SEA-Forge runs only the `sea-forge` beside its own server, and only by its full path. A bare name is refused.
const environmentFor = (seaForge: string) => ({
  name: "domain_model", version: "1.2.0", description: "DomainForge reads the registered model", base: [],
  provides: { commands: ["sea-forge"] },
  evaluators: { reads: { kind: "command", argv: [seaForge, "validate", "--domainforge", "artifact/1"], score_from: "exit" } },
});
const evaluator = `${ENVIRONMENT}.reads`;
const profile = {
  version: "0.2", profile_ref: GATE, artifact_types: ["sea_model"], transition_kind: "synthesize", required_metadata: [],
  evaluator_refs: [evaluator], evaluator_thresholds: { [evaluator]: 1 }, semantic_reference_classes: [], required_rights_review: [],
  required_settlement_strength: "local", qualifying_value_evidence_kinds: [], requires_approval: false, attestation_mode: null,
};
const WHY = "  # DomainForge decides whether a registered model moves from cognitive to intellectual (scripts/artifact-gate.ts)";
const rules = [
  `  - { name: operator-submits-model-v3, verdict: allow, actor_role: operator, operation_kind: transition_artifact_stage, transition_kind: synthesize, from_stage: cognitive, to_stage: intellectual, modes: [promote], gate_profile_ref: ${GATE}, required_settlement_strength: local, qualifying_value_evidence_kinds: [], requires_approval: false }`,
  `  - { name: sea-forge-validates-model-v3, verdict: allow, actor_role: operator, operation_kind: execute_command, argv0: sea-forge, environment: ${ENVIRONMENT} }`,
].map((line) => ({ line, rule: (parse(line) as Record<string, unknown>[])[0]! }));

export function installArtifactGate(cell: string, seaForge: string): string[] {
  const program = realpathSync(seaForge);
  const policy = join(cell, "policy.yaml");
  if (!existsSync(policy)) throw new Error(`${cell} is not a cell: it has no policy.yaml`);
  // The policy is settled before anything is written, so a cell never holds half a gate.
  const text = readFileSync(policy, "utf8");
  const rulesOf = (yaml: string) => { const read = parse(yaml) as Record<string, unknown> | null; return Array.isArray(read?.rules) ? { last: Object.keys(read).at(-1) === "rules", list: read.rules as Record<string, unknown>[] } : { last: false, list: [] }; };
  // A rule is in place only when it matches in every field but its name: one for another role or stage allows something else.
  const held = (list: Record<string, unknown>[]) => rules.filter(({ rule }) => !list.some((r) => Bun.deepEquals({ ...r, name: rule.name }, rule, true)));
  const missing = held(rulesOf(text).list);
  const taken = missing.find(({ rule }) => rulesOf(text).list.some((r) => r.name === rule.name));
  if (taken) throw new Error(`policy.yaml has a different rule named ${String(taken.rule.name)}, so nothing was written`);
  if (missing.length && !rulesOf(text).last) throw new Error("policy.yaml does not end with its rules, so nothing was added to it");
  const added = `${text.trimEnd()}\n${[WHY, ...missing.map((r) => r.line)].join("\n")}\n`;
  if (held(rulesOf(added).list).length) throw new Error("the rules could not be added to policy.yaml, so nothing was written");
  const files: [string, string][] = [
    // JSON is YAML, and SEA-Forge reads this file as YAML.
    [join(cell, "environments", `${ENVIRONMENT}.yaml`), `${JSON.stringify(environmentFor(program), null, 2)}\n`],
    [join(cell, "artifacts", "gate-profiles", `${GATE}.json`), JSON.stringify(profile, null, 2)],
  ];
  // Both are looked at before either is written.
  const fresh = files.filter(([path, text]) => {
    if (!existsSync(path)) return true;
    if (readFileSync(path, "utf8") !== text) throw new Error(`${path} exists and is different. A gate is immutable: give the new one a new version.`);
    return false;
  });
  const done: string[] = [];
  try {
    for (const [path, text] of fresh) {
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, text, { mode: 0o600, flag: "wx" });
      done.push(path);
    }
    if (missing.length) {
      writeFileSync(policy, added);
      done.push(policy);
    }
  } catch (error) {
    // Only what this run made is taken back.
    for (const path of done) rmSync(path);
    throw error;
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
