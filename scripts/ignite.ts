/**
 * `bun run ignite`: start a governed Horizon cockpit on this machine.
 *
 * One cell directory holds everything the run owns: the SEA-Forge configuration, its policy, a copy
 * of Horizon's world, the RealityTrace homes, the Horizon store and the per-launch secret. The cell
 * is created on first run and reused afterwards, so a restart keeps cases, commits and evidence.
 * The policy file is written once and then belongs to the operator.
 *
 * Governed mode: the SEA-Forge gateway is a separately provisioned service account (default
 * `godspeed-sea-forge`, configurable) that is not the account running Horizon; see
 * scripts/install-sea-forge-gateway.sh. The operator has no uid and acts only through the gateway
 * (on_behalf_of). `--unisolated-development` is the explicit, INSECURE single-account alternative
 * (the wiring test/J02-live.test.ts proves); it is never selected silently.
 * Missing prerequisites stop the launch with the step that fixes them; nothing degrades silently.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { CELL_POLICY } from "../src/adapters/sea-forge-case.ts";
import { installSeedTemplates } from "./seed-data/install-templates.ts";
import { loadWorld } from "../src/adapters/semantic.ts";
import { DEFAULT_OPERATOR_REF } from "../src/config/load.ts";
import { NAVIGATION_INTENT_COMMIT } from "../src/capabilities/navigation-intent.ts";
import {
  UNISOLATED_MODE,
  planConfigWrite,
  refusalMessage,
  resolveGatewaySettings,
  sidecarName,
  statusFor,
  validateGateway,
  type AccountFact,
} from "./gateway-identity.ts";
import { LEDGER_SIGNING_KEY_ID } from "./gateway-setup.ts";
import { WORKSHOP_ENV_FILE } from "../src/config/setup.ts";
import { governWorkshop, workshopPolicy, type WorkshopWorld } from "./workshop-governance.ts";
import { REMOTE_DEFAULT_PORT, assertRemoteBindingAllowed, publicOriginOf } from "../src/remote/settings.ts";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
};
if (args.includes("--help")) {
  console.log(`usage: bun run ignite [--cell DIR] [--approve-commits] [--unisolated-development] [--workshop DIR] [--remote [PUBLIC_URL]] [--remote-port N] [--allow-rootless-remote]

  --cell DIR          cell directory (default: $XDG_DATA_HOME/horizon/cell)
  --approve-commits   on first run, write a policy where every commit needs your approval
  --unisolated-development
                      development only: run the gateway as this account; governed approvals are
                      marked INSECURE. Gateway account: HORIZON_GATEWAY_ACCOUNT (default godspeed-sea-forge),
                      socket owner: HORIZON_GATEWAY_SOCKET_OWNER.
  --workshop DIR      also govern the Workbench checkout at DIR from this cell: its world, its approval rules and
                      the same ledger and record keeper. Its settings come from \`setup-env.ts --service workbench\`.
                      Needs domainforge on PATH (or DOMAINFORGE_BIN).
  --remote [URL]      make phone remote control available: a loopback listener on 127.0.0.1:4320,
                      or, with URL (https://host), a public origin your tunnel serves. Nothing is
                      started until you press Start in the cockpit's panel, and no tunnel is started.
  --remote-port N     the loopback port for the phone listener (default 4320)
  --allow-rootless-remote
                      explicitly allow non-loopback remote/tailscale binding under rootless_dev

  SEA_FORGE_SERVER_BIN and REALITYTRACE_BIN override the binaries found on PATH.`);
  process.exit(0);
}

const repo = resolve(import.meta.dir, "..");
const dataHome = process.env.XDG_DATA_HOME?.trim() || join(homedir(), ".local", "share");
const cell = resolve(opt("cell") ?? join(dataHome, "horizon", "cell"));
// --remote [PUBLIC_URL]: the settings the cockpit panel's Start uses. The listener itself stays off until then.
const remoteFlag = args.indexOf("--remote");
const remoteArg = remoteFlag === -1 ? undefined : args[remoteFlag + 1];
const remote = remoteFlag === -1 ? null : {
  port: opt("remote-port") ?? String(REMOTE_DEFAULT_PORT),
  publicUrl: remoteArg !== undefined && !remoteArg.startsWith("--") ? publicOriginOf(remoteArg) : null,
};

function fail(what: string, fix: string): never {
  console.error(`ignite: ${what}\n  fix: ${fix}`);
  process.exit(1);
}

function which(bin: string): string | undefined {
  const found = spawnSync("sh", ["-c", `command -v "${bin}"`], { encoding: "utf8" });
  return found.status === 0 ? found.stdout.trim() : undefined;
}

// 1. Prerequisites, each with its fix.
if (process.platform !== "linux") fail(`unsupported platform '${process.platform}'`, "run on Linux or WSL2 (see docs/IGNITION.md)");
if (typeof process.getuid !== "function") fail("no POSIX uid available", "run on Linux or WSL2");
const server = process.env.SEA_FORGE_SERVER_BIN?.trim() || which("sea-forge-server");
const rt = process.env.REALITYTRACE_BIN?.trim() || which("realitytrace");
if (!rt) fail("realitytrace not found", "cargo install realitytrace --locked (docs/IGNITION.md step 3) or set REALITYTRACE_BIN");
if (!existsSync(join(repo, "node_modules"))) fail("dependencies are not installed", "run `just setup` in the Horizon checkout");

// 2. The cell.
const seaFiles = (root: string, dir = root, out: string[] = []): string[] => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "validation" || e.name === "__pycache__") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) seaFiles(root, p, out);
    else if (e.isFile() && e.name.endsWith(".sea")) out.push(relative(root, p).split("\\").join("/"));
  }
  return out;
};
mkdirSync(cell, { recursive: true, mode: 0o700 });
// The world copy always matches this checkout's pinned world.
rmSync(join(cell, "worlds"), { recursive: true, force: true });
const domain = join(repo, "domain");
const files = seaFiles(domain);
for (const f of files) {
  mkdirSync(dirname(join(cell, "worlds", f)), { recursive: true });
  writeFileSync(join(cell, "worlds", f), readFileSync(join(domain, f)));
}

const policyPath = join(cell, CELL_POLICY);
if (!existsSync(policyPath)) {
  const approve = args.includes("--approve-commits");
  writeFileSync(
    policyPath,
    `# SEA-Forge policy for this Horizon cell. Written once by \`bun run ignite\`; yours to edit.
# SEA-Forge rereads it on every decision, so edits apply without a restart.
version: "0.1"
rules:
  - name: navigation-commit
    verdict: allow
${approve ? "    requires_approval: true\n" : ""}    actor_role: service
    operation_kind: cognate_capability
    resources: ["${NAVIGATION_INTENT_COMMIT.id}"]
  - { name: horizon-capabilities, verdict: allow, actor_role: service, operation_kind: cognate_capability }
  - { name: horizon-actions, verdict: allow, actor_role: service, operation_kind: cognate_action }
  - { name: operator-approves, verdict: allow, actor_role: operator, operation_kind: approval_resolution }
  # proposed steps still need a person to finish them
  - { name: operator-adds-steps, verdict: allow, actor_role: operator, operation_kind: discretionary_task_add }
  - { name: agents-propose-steps, verdict: allow, actor_role: service, operation_kind: discretionary_task_add }
  - { name: operator-finishes-steps, verdict: allow, actor_role: operator, operation_kind: human_task_completion }
  # a person may register work they own; moving it to a further stage needs a rule that names the gate that decides
  - { name: operator-registers-work, verdict: allow, actor_role: operator, operation_kind: artifact_lifecycle }
  - { name: evidence, verdict: allow, actor_role: service, operation_kind: evidence_mutation }
  - { name: settlement, verdict: allow, actor_role: service, operation_kind: settlement_declaration }
`,
  );
}

// The case templates a fresh cell offers (`case_entry_options`): materialized through the same copy path
// the seed port uses, so an ignite cell never starts with an empty catalog (#224 R5). Re-running keeps
// matching bytes and replaces only files this checkout changed.
const installedTemplates = installSeedTemplates(cell);
if (installedTemplates.length > 0) console.log(`ignite: installed case templates: ${installedTemplates.join(", ")}`);

// Gateway identity: explicit configuration, never derived from the launching process.
const gatewayFile = join(cell, "gateway.json");
const readJson = (p: string): Record<string, string> => {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return {};
  }
};
const serverYamlPath = join(cell, "server.yaml");
const existingServerYaml = existsSync(serverYamlPath) ? readFileSync(serverYamlPath, "utf8") : null;
// A cell written before gateway identities existed has no gateway.json: it keeps its legacy,
// single-account layout, announced as unisolated-development and INSECURE.
const legacyCell = existingServerYaml !== null && !existsSync(gatewayFile);
const settings = resolveGatewaySettings(process.env, readJson(gatewayFile), args.includes("--unisolated-development") || legacyCell);
const lookup = (name: string): AccountFact => {
  const r = spawnSync("id", ["-u", name], { encoding: "utf8" });
  const n = Number(r.stdout.trim());
  return { name, uid: r.status === 0 && Number.isInteger(n) ? n : null };
};
const nameOfUid = (u: number): AccountFact => {
  const r = spawnSync("getent", ["passwd", String(u)], { encoding: "utf8" });
  return { name: r.status === 0 ? (r.stdout.split(":")[0] ?? "") : "", uid: u };
};
// A Unix socket path is limited to ~100 bytes: keep it in the cell when it fits, else in the runtime dir.
const cellSocket = join(cell, "sea-forge.sock");
let socket =
  Buffer.byteLength(cellSocket) <= 95
    ? cellSocket
    : join(process.env.XDG_RUNTIME_DIR?.trim() || tmpdir(), `horizon-${createHash("sha256").update(cell).digest("hex").slice(0, 12)}.sock`);
const priorSocket = existingServerYaml === null ? undefined : (() => { try { return JSON.parse(existingServerYaml).socket_path as string | undefined; } catch { return undefined; } })();
if (priorSocket) socket = priorSocket;
const verdict = validateGateway(settings, {
  gateway: lookup(settings.account),
  socketOwner: existsSync(socket) ? nameOfUid(statSync(socket).uid) : null,
  currentUid: process.getuid(),
});
if (!verdict.ok) {
  console.error(`ignite: ${refusalMessage(verdict)}`);
  process.exit(1);
}
// Record the account names (never the mode, never a uid) so a later plain run is governed, not legacy.
if (!existsSync(gatewayFile) && !legacyCell) writeFileSync(gatewayFile, JSON.stringify({ account: settings.account, socket_owner: settings.socketOwner }, null, 2));
const status = statusFor(verdict, settings);
writeFileSync(join(cell, "gateway-status.json"), JSON.stringify(status, null, 2));
if (verdict.insecure) {
  console.warn(`ignite: WARNING mode ${UNISOLATED_MODE}${legacyCell ? " (legacy cell layout)" : ""}: governed approvals are INSECURE; use only for development`);
} else {
  console.log(`ignite: governed mode, gateway service account '${settings.account}'`);
}

const allowRootlessRemote = args.includes("--allow-rootless-remote") || process.env.HORIZON_ALLOW_ROOTLESS_REMOTE === "1";
const authorityProfile = verdict.insecure ? "rootless_dev" : "hardened";
try {
  assertRemoteBindingAllowed({
    authorityProfile,
    publicUrl: remote?.publicUrl ?? null,
    allowRootlessRemote,
  });
} catch (error) {
  fail(
    error instanceof Error ? error.message : String(error),
    "upgrade to a hardened gateway cell (scripts/gateway-setup.ts) or pass --allow-rootless-remote",
  );
}

const rtData = join(cell, "realitytrace", "data");
const rtState = join(cell, "realitytrace", "state");
if (!verdict.insecure && opt("workshop") !== undefined) fail("--workshop is for --unisolated-development cells", "the gateway service account owns a governed cell; configure the workshop's world there");
if (verdict.insecure) {
  if (!server) fail("sea-forge-server not found", "install the SEA-Forge release (docs/IGNITION.md step 2) or set SEA_FORGE_SERVER_BIN");
  const uid = process.getuid(); // unisolated-development only: this account is both Horizon and the gateway
  const UNBOUND_UID = 4_294_967_000; // the operator never connects directly; it acts through the gateway
  let workshop: WorkshopWorld | null = null;
  const checkout = opt("workshop");
  rmSync(join(cell, WORKSHOP_ENV_FILE), { force: true }); // never leave settings for a workshop this cell does not govern
  if (checkout !== undefined) {
    const domainforge = process.env.DOMAINFORGE_BIN?.trim() || which("domainforge");
    if (!domainforge) fail("domainforge not found", "install the DomainForge release or set DOMAINFORGE_BIN");
    try {
      workshop = governWorkshop({ checkout: resolve(checkout), cell, socket, domainforge, realitytrace: rt, rtData, rtState });
      writeFileSync(policyPath, workshopPolicy(readFileSync(policyPath, "utf8")));
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error), "pass --workshop the path of a Workbench checkout");
    }
  }
  const generated = JSON.stringify(
    {
      authority_profile: "rootless_dev",
      socket_path: socket,
      root: cell,
      identity: { bindings: [{ uid, actor_id: "cognate-service", roles: ["service"] }, { uid: UNBOUND_UID, actor_id: "operator", roles: ["operator"] }] },
      gateway: { uid, actor: "cognate-service", delegable_actors: ["operator"] },
      // Same signing block the hardened gateway renders (#190): the dev cell proves verification end to end.
      ledger_signing: { key_dir: join(cell, "ledger-signing"), key_id: LEDGER_SIGNING_KEY_ID },
      // The workshop sends every capability call here, so a page load is a burst well past the default of 4.
      ...(workshop === null ? {} : { max_concurrent_runs: 16 }),
      cep_authority: {
        enabled: true,
        policy: CELL_POLICY,
        worlds: [{ name: "horizon", base: "worlds", entry: "interaction-model.sea", files }, ...(workshop === null ? [] : [workshop])],
        realitytrace: { bin: rt, data_home: rtData, state_home: rtState, require_corroboration: true },
      },
    },
    null,
    2,
  );
  const plan = planConfigWrite(existingServerYaml, generated);
  if (plan.action === "write") writeFileSync(serverYamlPath, generated);
  else if (plan.action === "sidecar") {
    const side = sidecarName(serverYamlPath, new Date());
    writeFileSync(side, generated);
    console.log(`ignite: ${serverYamlPath} is authoritative and differs from this checkout's generated config; kept it.\n  wrote ${side}\n  ${plan.summary.replace(/\n/g, "\n  ")}`);
    // The kept file decides which worlds SEA-Forge knows; without the workshop's, every workshop request is refused.
    if (workshop !== null && !existingServerYaml!.includes(`"${workshop.base}"`)) fail("this cell's configuration does not include the workshop yet", `review ${side}, move it over ${serverYamlPath}, and start again`);
  }
} else if (existingServerYaml === null) {
  fail(`no SEA-Forge configuration at ${serverYamlPath}`, "the gateway service account owns it; see the plan printed by scripts/install-sea-forge-gateway.sh");
}

// 3. SEA-Forge, then the cockpit. Governed mode: the gateway service account runs SEA-Forge; Horizon only connects.
const logPath = join(cell, "sea-forge.log");
const children: ReturnType<typeof spawn>[] = [];
let stopping = 0;
const stopAll = () => {
  stopping ||= Date.now();
  for (const c of children.reverse()) if (c.exitCode === null) c.kill("SIGTERM");
};
process.on("SIGINT", stopAll);
process.on("SIGTERM", stopAll);
if (opt("workshop") !== undefined) console.log("ignite: this cell also governs the workshop; start it with `setup-env.ts --service workbench`");
if (verdict.insecure) {
  if (existsSync(socket)) {
    const probe = spawnSync("sh", ["-c", `command -v ss >/dev/null && ss -xl | grep -qF "${socket}"`]);
    if (probe.status === 0) fail(`a SEA-Forge server is already listening on ${socket}`, "stop the other `bun run ignite`, or pass --cell with a different directory");
    rmSync(socket, { force: true });
  }
  const sf = spawn(server!, [], {
    env: { ...process.env, SEA_FORGE_ROOT: cell, SEA_FORGE_SOCKET: socket },
    stdio: ["ignore", openSync(logPath, "a"), openSync(logPath, "a")],
  });
  children.push(sf);
  sf.on("exit", (code) => {
    if (code !== 0 && code !== null) {
      console.error(`ignite: sea-forge-server exited with code ${code}; see ${logPath}`);
      stopAll();
      process.exit(1);
    }
  });
  // SEA-Forge checks its whole history before it opens, so a long one takes longer. If it dies, the exit above says so.
  const began = Date.now();
  let said = began, late = false;
  // Once asked to stop, it only waits for SEA-Forge to end. A socket that opens late does not start anything.
  while (stopping || !existsSync(socket)) {
    if (sf.exitCode !== null || sf.signalCode !== null) fail(late ? "SEA-Forge did not open its socket within 5 minutes" : stopping ? "stopped while SEA-Forge was starting" : "SEA-Forge ended before it opened its socket", `read ${logPath}`);
    if (stopping && Date.now() - stopping > 5_000) sf.kill("SIGKILL"); // it is only reading its history, and did not listen
    if (!stopping && Date.now() - began > 300_000) { late = true; stopAll(); } // the lines above then see it end before this does
    if (Date.now() - said > 15_000) { said = Date.now(); console.log(`ignite: SEA-Forge is still checking its history (${Math.round((said - began) / 1000)} s)`); }
    await Bun.sleep(100);
  }
}

// Read world_ref without loadConfig, which would also write a launch secret.
const configPath = resolve(repo, process.env.HORIZON_CONFIG ?? "config/horizon.toml");
const configDoc = Bun.TOML.parse(readFileSync(configPath, "utf8")) as { world_ref: string; identity?: { operator_ref?: string } };
const world = loadWorld(configDoc.world_ref);
// The SEA-Forge approver must be the same identity Horizon is configured with (one identity, not two).
const operatorRef = process.env.HORIZON_OPERATOR_REF?.trim() || configDoc.identity?.operator_ref || DEFAULT_OPERATOR_REF;
console.log(`ignite: cell ${cell}`);
console.log(`ignite: SEA-Forge ${server ?? "(run by the gateway service account)"} (log ${logPath})`);
console.log(`ignite: RealityTrace ${rt}`);
if (remote !== null) {
  const cockpitPort = (Bun.TOML.parse(readFileSync(configPath, "utf8")) as { port?: number }).port ?? 4319;
  console.log(`ignite: phone remote available: ${remote.publicUrl ?? `listener 127.0.0.1:${remote.port}, this machine only`}`);
  console.log(`ignite: enter the pairing code at http://127.0.0.1:${cockpitPort}/desk, then start it from http://127.0.0.1:${cockpitPort}/desk/remote`);
}
const cockpit = spawn("bun", ["run", "src/main.ts"], {
  cwd: repo,
  stdio: "inherit",
  env: {
    ...process.env,
    HORIZON_STORE: join(cell, "app.sqlite"),
    HORIZON_SECRET_FILE: join(cell, "local-operator.secret"),
    COGNATE_GOVERNANCE: "sea-forge",
    COGNATE_SEA_FORGE_SOCKET: socket,
    COGNATE_WORLD_REF: world.cognateWorldRef,
    COGNATE_SEA_FORGE_OPERATOR: operatorRef,
    HORIZON_APPROVAL_ASSURANCE: status.approvals,
    HORIZON_AUTHORITY_PROFILE: authorityProfile,
    ...(allowRootlessRemote ? { HORIZON_ALLOW_ROOTLESS_REMOTE: "1" } : {}),
    COGNATE_REALITYTRACE_BIN: rt,
    COGNATE_REALITYTRACE_DATA_HOME: rtData,
    COGNATE_REALITYTRACE_STATE_HOME: rtState,
    ...(remote === null ? {} : { HORIZON_REMOTE_PORT: remote.port, ...(remote.publicUrl === null ? {} : { HORIZON_REMOTE_PUBLIC_URL: remote.publicUrl }) }),
  },
});
children.push(cockpit);
cockpit.on("exit", (code) => {
  stopAll();
  process.exit(code ?? 0);
});
