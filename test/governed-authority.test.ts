/**
 * Governed start after the authority-decision publication (#190 slice 3):
 * - the trust paths Horizon derives (published beside the socket, pin beside the store);
 * - the real Cognate client, wired with those paths exactly as app.ts wires it, against a fake gateway
 *   socket: a verified granting decision proceeds (`decisionVerified: true` and the pin is written 0600),
 *   an unverified granting decision and a tampered proof both become `unknown`;
 * - governed mode starts against the published contract without the test bypass, and a read-only open
 *   in governed mode is refused (it cannot pin) without creating the pin directory.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson, hashCanonical, SeaForgeAuthority, type GovernanceAuthority, type GovernedOperation } from "@godspeedai/cognate-runtime-bun";
import { createApplication, seaForgeLedgerTrustPaths } from "../src/app.ts";
import { loadConfig } from "../src/config/load.ts";
import { approvalAuthority } from "../src/adapters/sea-forge-config.ts";
import { loadWorld } from "../src/adapters/semantic.ts";
import { startDeskApp } from "./support/desk-app.ts";
import { horizonDocument, PINNED_WORLD_REF, writeConfig } from "./support/config.ts";

type Obj = Record<string, unknown>;
const roots: string[] = [];
const tempRoot = (label: string) => {
  const d = mkdtempSync(join(tmpdir(), `govauth-${label}-`));
  roots.push(d);
  return d;
};
afterAll(() => {
  for (const d of roots) rmSync(d, { recursive: true, force: true });
});

const SERVICE = { actor_id: "cognate-service", role: "service" } as const;
const WORLD = "world:x";
const OPERATION: GovernedOperation = { kind: "action", action: "thread.state.read" as never, caller: { tenant: "t", actor: { id: "operator", kind: "user" } }, resource: "r" };

const sha256Domain = (domain: string, canonical: string): string =>
  `sha256:${createHash("sha256").update(Buffer.concat([Buffer.from(domain, "utf8"), Buffer.from([0]), Buffer.from(canonical, "utf8")])).digest("hex")}`;

/** A fake SEA-Forge gateway: answers one `authority_request` per connection with a committed, signed proof. */
function fakeGateway(root: string) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const publicHex = Buffer.from(publicKey.export({ format: "der", type: "spki" })).subarray(-32).toString("hex");
  const trust = { key_id: "horizon-gateway-1", algorithm: "ed25519", public_key: publicHex };
  const socketPath = join(root, "sea-forge.sock");
  let mode: "verified" | "unverified" | "tampered" = "verified";
  const server = Bun.listen({
    unix: socketPath,
    socket: {
      data(socket, chunk) {
        const request = JSON.parse(new TextDecoder().decode(chunk).trim()) as { envelope: Obj; request_id: string };
        const sent = request.envelope;
        const operationId = request.request_id;
        const sentExt = (sent.extensions as Obj)["godspeed.authority_request"] as Obj;
        void sentExt;
        const subject = ((sent.authority as Obj[])[0] ?? {}).subject_actor_ref as string;
        const ext: Obj = {
          decision: "allow",
          operation_id: operationId,
          request_ref: sent.envelope_id,
          decision_id: `dec-${operationId}`,
          ledger_entry: `entry-${operationId}`,
          policy_bundle_hash: `sha256:${"0".repeat(64)}`,
          action_request_hash: hashCanonical(sent),
          identity_binding_hash: null,
        };
        const envelope: Obj = {
          envelope_id: `env-authority_decision-${operationId}`,
          cep_version: "1.0.0",
          envelope_version: "1.0",
          envelope_kind: "authority_decision",
          created_at: new Date().toISOString(),
          created_by: "sea-forge-authority",
          scope: { ...(sent.scope as Obj) },
          lineage_refs: [sent.envelope_id],
          authority: [{ authority_id: ext.decision_id, subject_actor_ref: subject }],
          extensions: {
            "cep.profile": { profile_id: "godspeed.authority_decision", profile_version: "1.0.0" },
            "godspeed.authority_decision": ext,
          },
        };
        if (mode === "unverified") {
          socket.write(`${JSON.stringify({ ok: true, envelope, decision_id: ext.decision_id, ledger_entry: ext.ledger_entry, proof_unavailable: "ledger_signing_not_configured" })}\n`);
          socket.end();
          return;
        }
        const entryBody: Obj = {
          version: 1,
          ledger_id: "ledger-test",
          entry_ulid: "01TESTENTRY000000000000",
          record_ulid: "01TESTRECORD00000000000",
          append_ordinal: 0,
          record_kind: "authority_decision_envelope",
          idempotency_key: `authority_decision_envelope:${ext.ledger_entry}`,
          subject_refs: [operationId, String(ext.ledger_entry)],
          canonicalization: "jcs-nfc-v1",
          hash_algorithm: "sha256-v1",
          payload_hash: sha256Domain("sea-forge/payload/v1", canonicalJson(envelope)),
          payload: envelope,
          previous_entry_hash: null,
          mmr_leaf_index: 0,
          committed_at: new Date().toISOString(),
          writer_identity_ref: "sea-forge-authority",
          authority_refs: [],
        };
        const entryHash = sha256Domain("sea-forge/ledger-entry/v1", canonicalJson(entryBody));
        const entry = { ...entryBody, entry_hash: entryHash };
        const mmr: Obj = { leaf_count: 1, peaks: [entryHash] };
        const mmrRoot = sha256Domain("sea-forge/mmr-root/v1", canonicalJson(mmr));
        const checkpointBody: Obj = {
          version: "0.2",
          from_ordinal: 0,
          to_ordinal: 0,
          mmr_root: mmrRoot,
          previous_checkpoint_hash: null,
          signing_algorithm: "ed25519",
          signing_key_id: trust.key_id,
          created_at: new Date().toISOString(),
        };
        const checkpointBytes = Buffer.from(canonicalJson(checkpointBody), "utf8");
        const checkpoint = {
          ...checkpointBody,
          checkpoint_hash: sha256Domain("sea-forge/checkpoint/v1", checkpointBytes.toString("utf8")),
          signature: `ed25519:${sign(null, checkpointBytes, privateKey).toString("base64")}`,
        };
        const proofEntry = mode === "tampered" ? { ...entry, payload: { ...envelope, envelope_id: "env-tampered" } } : entry;
        socket.write(
          `${JSON.stringify({
            ok: true,
            authority_profile: "hardened",
            envelope,
            decision_id: ext.decision_id,
            ledger_entry: ext.ledger_entry,
            proof: { entry: proofEntry, checkpoint, inclusion: { leaf_index: 0, proof_hashes: [] }, mmr },
          })}\n`,
        );
        socket.end();
      },
    },
  });
  return {
    socketPath,
    trust,
    server,
    setMode: (m: typeof mode) => void (mode = m),
    stop: () => server.stop(true),
  };
}

describe("seaForgeLedgerTrustPaths (#190 R2)", () => {
  test("published is <socket dir>/<socket basename>.ledger-trust.json; pin is <store dir>/trust/sea-forge.json", () => {
    expect(seaForgeLedgerTrustPaths("/run/godspeed-sea-forge/sea-forge.sock", "/var/lib/godspeed-horizon/app.sqlite")).toEqual({
      publishedPath: "/run/godspeed-sea-forge/sea-forge.sock.ledger-trust.json",
      pinPath: "/var/lib/godspeed-horizon/trust/sea-forge.json",
    });
    expect(seaForgeLedgerTrustPaths("", "/var/lib/godspeed-horizon/app.sqlite")).toBeUndefined();
    expect(seaForgeLedgerTrustPaths("  ", "/var/lib/godspeed-horizon/app.sqlite")).toBeUndefined();
  });

  test("the pin follows the store the application opens, even with an empty HORIZON_STORE", async () => {
    // loadConfig ignores an empty HORIZON_STORE (its `store ? … : config` test), so the opened store is the
    // configured one. The pin derivation must use that same resolved path — never the raw env value, which
    // `??` would retain as "" and resolve against the process cwd's parent instead.
    const root = tempRoot("emptystore");
    const configPath = await writeConfig(join(root, "horizon.toml"), horizonDocument({ storePath: join(root, "s.sqlite"), secretPath: join(root, "launch.secret") }));
    const saved = { store: process.env.HORIZON_STORE, agentKey: process.env.HORIZON_AGENT_KEY_FILE, secret: process.env.HORIZON_SECRET_FILE };
    process.env.HORIZON_STORE = "";
    process.env.HORIZON_AGENT_KEY_FILE = join(root, "agent.key");
    process.env.HORIZON_SECRET_FILE = join(root, "launch.secret");
    try {
      const loaded = loadConfig(configPath);
      expect(loaded.config.runtime_store).toBe(join(root, "s.sqlite"));
      expect(seaForgeLedgerTrustPaths("/run/godspeed-sea-forge/sea-forge.sock", loaded.config.runtime_store)?.pinPath).toBe(join(root, "trust", "sea-forge.json"));
      const appSource = readFileSync(join(import.meta.dir, "..", "src", "app.ts"), "utf8");
      expect(appSource.includes("process.env.HORIZON_STORE ??")).toBe(false);
      expect(appSource.includes("openedStorePath")).toBe(true);
    } finally {
      if (saved.store === undefined) delete process.env.HORIZON_STORE;
      else process.env.HORIZON_STORE = saved.store;
      if (saved.agentKey === undefined) delete process.env.HORIZON_AGENT_KEY_FILE;
      else process.env.HORIZON_AGENT_KEY_FILE = saved.agentKey;
      if (saved.secret === undefined) delete process.env.HORIZON_SECRET_FILE;
      else process.env.HORIZON_SECRET_FILE = saved.secret;
    }
  });
});

describe("the verified client against a fake gateway (app.ts wiring)", () => {
  test("a verified granting decision proceeds and pins the published key 0600", async () => {
    const root = tempRoot("verified");
    const gateway = fakeGateway(root);
    try {
      const paths = seaForgeLedgerTrustPaths(gateway.socketPath, join(root, "app.sqlite"))!;
      writeFileSync(paths.publishedPath, `${JSON.stringify(gateway.trust, null, 2)}\n`);
      const client = new SeaForgeAuthority({ socketPath: gateway.socketPath, actor: SERVICE, requestIdPrefix: "horizon", timeoutMs: 3_000, ledgerTrust: paths });
      const decision = await client.decide(OPERATION, WORLD);
      expect(decision.disposition).toBe("allow");
      expect(decision.decisionVerified).toBe(true);
      const pin = JSON.parse(readFileSync(paths.pinPath, "utf8")) as Obj;
      expect(pin).toEqual(gateway.trust);
      expect(statSync(paths.pinPath).mode & 0o777).toBe(0o600);
    } finally {
      gateway.stop();
    }
  });

  test("an unverified granting decision becomes unknown (never silently accepted)", async () => {
    const root = tempRoot("unverified");
    const gateway = fakeGateway(root);
    gateway.setMode("unverified");
    try {
      const paths = seaForgeLedgerTrustPaths(gateway.socketPath, join(root, "app.sqlite"))!;
      writeFileSync(paths.publishedPath, `${JSON.stringify(gateway.trust, null, 2)}\n`);
      const client = new SeaForgeAuthority({ socketPath: gateway.socketPath, actor: SERVICE, requestIdPrefix: "horizon", timeoutMs: 3_000, ledgerTrust: paths });
      const decision = await client.decide(OPERATION, WORLD);
      expect(decision.disposition).toBe("unknown");
      expect(decision.reason).toMatch(/not verified|proof/);
    } finally {
      gateway.stop();
    }
  });

  test("a tampered proof becomes unknown", async () => {
    const root = tempRoot("tampered");
    const gateway = fakeGateway(root);
    gateway.setMode("tampered");
    try {
      const paths = seaForgeLedgerTrustPaths(gateway.socketPath, join(root, "app.sqlite"))!;
      writeFileSync(paths.publishedPath, `${JSON.stringify(gateway.trust, null, 2)}\n`);
      const client = new SeaForgeAuthority({ socketPath: gateway.socketPath, actor: SERVICE, requestIdPrefix: "horizon", timeoutMs: 3_000, ledgerTrust: paths });
      const decision = await client.decide(OPERATION, WORLD);
      expect(decision.disposition).toBe("unknown");
      expect(decision.reason).toMatch(/not verified/);
    } finally {
      gateway.stop();
    }
  });

  test("no published trust and no pin: a granting decision becomes unknown, not accepted", async () => {
    const root = tempRoot("notrust");
    const gateway = fakeGateway(root);
    try {
      const paths = seaForgeLedgerTrustPaths(gateway.socketPath, join(root, "app.sqlite"))!;
      const client = new SeaForgeAuthority({ socketPath: gateway.socketPath, actor: SERVICE, requestIdPrefix: "horizon", timeoutMs: 3_000, ledgerTrust: paths });
      const decision = await client.decide(OPERATION, WORLD);
      expect(decision.disposition).toBe("unknown");
    } finally {
      gateway.stop();
    }
  });
});

describe("governed start (fake delegation client seam)", () => {
  const fakeAuthority = (): GovernanceAuthority => ({ decide: async () => ({ disposition: "allow", reason: "scripted test double" }) });

  // The agent key and launch secret a start generates belong to the test root, never the checkout's
  // `.cognate/` (the desk-app.ts isolation pattern): restored afterwards, including when startup fails.
  async function withIsolatedKeys<T>(root: string, run: () => Promise<T>): Promise<T> {
    const saved = { agentKey: process.env.HORIZON_AGENT_KEY_FILE, secret: process.env.HORIZON_SECRET_FILE };
    process.env.HORIZON_AGENT_KEY_FILE = join(root, "agent.key");
    process.env.HORIZON_SECRET_FILE = join(root, "launch.secret");
    try {
      return await run();
    } finally {
      if (saved.agentKey === undefined) delete process.env.HORIZON_AGENT_KEY_FILE;
      else process.env.HORIZON_AGENT_KEY_FILE = saved.agentKey;
      if (saved.secret === undefined) delete process.env.HORIZON_SECRET_FILE;
      else process.env.HORIZON_SECRET_FILE = saved.secret;
    }
  }

  test("governed mode starts against the published contract with no test bypass", async () => {
    const root = tempRoot("start");
    mkdirSync(root, { recursive: true });
    const configPath = await writeConfig(join(root, "horizon.toml"), horizonDocument({ storePath: join(root, "s.sqlite"), secretPath: join(root, "launch.secret") }));
    const app = await withIsolatedKeys(root, () =>
      createApplication({
        configPath,
        governance: { mode: "sea-forge", authority: fakeAuthority(), worldRef: loadWorld(PINNED_WORLD_REF).cognateWorldRef },
        approvals: approvalAuthority({ socketPath: join(root, "none.sock"), operatorId: "actor:operator" }),
        realityTrace: null,
        operators: { desktop_operator: "operator", delegable_actors: ["sea-actor-alice", "operator"], actors: { operator: "sea-actor-alice" } },
        delegationClient: { decide: async () => ({ disposition: "allow", reason: "scripted test double", decisionVerified: true }) },
      }),
    );
    try {
      expect(app.caller.actor.id).toBeTruthy();
    } finally {
      await app.close();
    }
  });

  test("the unpublishedAuthorityForTests bypass still starts governed mode with a scripted wire", async () => {
    const root = tempRoot("bypass");
    const configPath = await writeConfig(join(root, "horizon.toml"), horizonDocument({ storePath: join(root, "s.sqlite"), secretPath: join(root, "launch.secret") }));
    const app = await withIsolatedKeys(root, () =>
      createApplication({
        configPath,
        governance: { mode: "sea-forge", authority: fakeAuthority(), worldRef: loadWorld(PINNED_WORLD_REF).cognateWorldRef },
        approvals: approvalAuthority({ socketPath: join(root, "none.sock"), operatorId: "actor:operator" }),
        realityTrace: null,
        delegationClient: { decide: async () => ({ disposition: "allow", reason: "scripted test double" }) },
        unpublishedAuthorityForTests: true,
      }),
    );
    try {
      expect(app.caller.actor.id).toBeTruthy();
    } finally {
      await app.close();
    }
  });

  test("a read-only open in governed mode is refused and pins nothing", async () => {
    const desk = await startDeskApp({});
    const root = desk.root;
    roots.push(root);
    await desk.stop();
    const savedAgentKey = process.env.HORIZON_AGENT_KEY_FILE;
    process.env.HORIZON_AGENT_KEY_FILE = join(root, "agent.key");
    try {
      await expect(
        createApplication({
          configPath: join(root, "horizon.toml"),
          readOnly: true,
          governance: { mode: "sea-forge", authority: fakeAuthority(), worldRef: loadWorld(PINNED_WORLD_REF).cognateWorldRef },
          realityTrace: null,
        }),
      ).rejects.toThrow(/read-only/);
      expect(existsSync(join(root, "trust"))).toBe(false);
    } finally {
      if (savedAgentKey === undefined) delete process.env.HORIZON_AGENT_KEY_FILE;
      else process.env.HORIZON_AGENT_KEY_FILE = savedAgentKey;
    }
  });
});
