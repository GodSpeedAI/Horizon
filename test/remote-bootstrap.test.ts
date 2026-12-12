/**
 * Headless bootstrap redeem (#141 S3c) against a bare RemoteController: the CLI file seam
 * (`godspeed pair --bootstrap` writes `<cell-root>/horizon-bootstrap.json`, 0600, with
 * `verifier_sha256` = hex SHA-256 of the raw token bytes). Redeem verifies the token by
 * hex-decode → SHA-256 → constant-time compare, refuses expiry and operator/tenant mismatch with
 * typed codes, deletes the file single-use, and the finish enrols the operator passkey.
 * A SOFTWARE AUTHENTICATOR drives the registration; live legs are NOT_RUN.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemoryStore } from "@godspeedai/cognate-store-memory";
import { b64url, newChallenge, verifyRegistration } from "@godspeedai/cognate-identity";
import { addDevice, listDevices } from "../src/capabilities/remote-records.ts";
import { SoftwareAuthenticator } from "./support/remote-authenticator.ts";
import { cookieHeaderOf, postJson, remoteRig, RIG_IDENTITY_TENANT, RIG_OPERATOR, RIG_TENANT, simulateProcessDeath, type Rig } from "./support/remote-controller-rig.ts";

const controllers: { stop(): Promise<void> }[] = [];
const roots: string[] = [];

afterEach(async () => {
  for (const controller of controllers.splice(0)) await controller.stop().catch(() => undefined);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function rigWithBootstrapFile(file: Record<string, unknown> | null, now: number): Promise<{ rig: Rig; path: string; tokenHex: string; origin: () => string }> {
  const root = mkdtempSync(join(tmpdir(), "bootstrap-"));
  roots.push(root);
  const path = join(root, "horizon-bootstrap.json");
  const raw = randomBytes(32);
  const tokenHex = raw.toString("hex");
  if (file !== null) writeFileSync(path, JSON.stringify(file), { mode: 0o600 });
  const rig = await remoteRig(createMemoryStore());
  const controller = rig.makeController({ bootstrapFile: path, clock: () => now });
  controllers.push(controller);
  await controller.start();
  return { rig, path, tokenHex, origin: () => controller.origin };
}

function bootstrapFile(rawTokenHex: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    verifier_sha256: createHash("sha256").update(Buffer.from(rawTokenHex, "hex")).digest("hex"),
    expires_at: new Date(Date.now() + 300_000).toISOString(),
    operator: RIG_OPERATOR,
    tenant: RIG_IDENTITY_TENANT,
    ...overrides,
  };
}

describe("bootstrap redeem (#141 S3c)", () => {
  test("happy path: redeem issues options, finish enrols the operator passkey, the file is deleted, and a replay is refused", async () => {
    const now = Date.now();
    const raw = randomBytes(32).toString("hex");
    const { rig, path, origin } = await rigWithBootstrapFile(bootstrapFile(raw), now);

    const redeemed = await postJson(origin(), "/m/api/bootstrap/redeem", { token: raw });
    expect(redeemed.status).toBe(200);
    const { ticket, options } = (await redeemed.json()) as { ticket: string; options: { challenge: string; rp: { id: string } } };
    expect(options.rp.id).toBe("localhost");
    expect(existsSync(path)).toBe(false);

    const authenticator = await new SoftwareAuthenticator().generate();
    const credential = await authenticator.register({ challenge: options.challenge, origin: origin(), rpId: options.rp.id });
    const finished = await postJson(origin(), "/m/api/bootstrap/finish", { ticket, credential });
    expect(finished.status).toBe(200);
    expect(cookieHeaderOf(finished)).toContain("__Host-hz_remote=");

    const devices = await listDevices(rig.store, RIG_TENANT);
    expect(devices).toHaveLength(1);
    expect(devices[0]?.role).toBe("operator");
    expect(devices[0]?.revoked_at).toBeNull();

    // Replay: the file is gone, so the same token is refused as absent — never enrolled twice.
    const replayed = await postJson(origin(), "/m/api/bootstrap/redeem", { token: raw });
    expect(replayed.status).toBe(409);
    expect(((await replayed.json()) as { code: string }).code).toBe("bootstrap_absent");
    expect(await listDevices(rig.store, RIG_TENANT)).toHaveLength(1);
  });

  test("a wrong token is refused typed and the file stays for the real redeem", async () => {
    const now = Date.now();
    const raw = randomBytes(32).toString("hex");
    const { path, origin } = await rigWithBootstrapFile(bootstrapFile(raw), now);
    const wrong = await postJson(origin(), "/m/api/bootstrap/redeem", { token: randomBytes(32).toString("hex") });
    expect(wrong.status).toBe(401);
    expect(((await wrong.json()) as { code: string }).code).toBe("bootstrap_invalid");
    expect(existsSync(path)).toBe(true);
    const right = await postJson(origin(), "/m/api/bootstrap/redeem", { token: raw });
    expect(right.status).toBe(200);
  });

  test("an expired token is refused typed, ahead of any enrolment", async () => {
    const now = Date.now();
    const raw = randomBytes(32).toString("hex");
    const { rig, path, origin } = await rigWithBootstrapFile(bootstrapFile(raw, { expires_at: new Date(now - 1000).toISOString() }), now);
    const redeemed = await postJson(origin(), "/m/api/bootstrap/redeem", { token: raw });
    expect(redeemed.status).toBe(410);
    expect(((await redeemed.json()) as { code: string }).code).toBe("bootstrap_expired");
    expect(existsSync(path)).toBe(true);
    expect(await listDevices(rig.store, RIG_TENANT)).toHaveLength(0);
  });

  test("an operator mismatch and a tenant mismatch are refused typed, never adopted from the file", async () => {
    const now = Date.now();
    for (const overrides of [{ operator: "mallory" }, { tenant: "other-tenant" }]) {
      const raw = randomBytes(32).toString("hex");
      const { rig, origin } = await rigWithBootstrapFile(bootstrapFile(raw, overrides), now);
      const redeemed = await postJson(origin(), "/m/api/bootstrap/redeem", { token: raw });
      expect(redeemed.status).toBe(403);
      expect(((await redeemed.json()) as { code: string }).code).toBe("bootstrap_mismatch");
      expect(await listDevices(rig.store, RIG_TENANT)).toHaveLength(0);
      expect(await rig.identity.listDevices(RIG_IDENTITY_TENANT, RIG_OPERATOR)).toHaveLength(0);
    }
  });

  test("the runtime-tenant spelling of the file tenant also matches the configured mapping", async () => {
    const now = Date.now();
    const raw = randomBytes(32).toString("hex");
    const { origin } = await rigWithBootstrapFile(bootstrapFile(raw, { tenant: RIG_TENANT }), now);
    const redeemed = await postJson(origin(), "/m/api/bootstrap/redeem", { token: raw });
    expect(redeemed.status).toBe(200);
  });

  test("no file on disk is refused as absent, and a malformed file cannot be redeemed against", async () => {
    const now = Date.now();
    const absent = await rigWithBootstrapFile(null, now);
    const noFile = await postJson(absent.origin(), "/m/api/bootstrap/redeem", { token: randomBytes(32).toString("hex") });
    expect(noFile.status).toBe(409);
    expect(((await noFile.json()) as { code: string }).code).toBe("bootstrap_absent");

    const raw = randomBytes(32).toString("hex");
    const malformed = await rigWithBootstrapFile({ verifier_sha256: "not-hex", expires_at: "soon", operator: RIG_OPERATOR, tenant: RIG_IDENTITY_TENANT }, now);
    const refused = await postJson(malformed.origin(), "/m/api/bootstrap/redeem", { token: raw });
    expect(refused.status).toBe(401);
    expect(((await refused.json()) as { code: string }).code).toBe("bootstrap_invalid");
    expect(readFileSync(malformed.path, "utf8")).toContain("not-hex");
  });

  test("the bootstrap page is served with a nonce CSP", async () => {
    const now = Date.now();
    const { origin } = await rigWithBootstrapFile(null, now);
    const page = await fetch(`${origin()}/m/pair-bootstrap`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy") ?? "").toContain("script-src 'nonce-");
    expect(await page.text()).toContain("Enrol as operator");
  });
});

describe("restart generation restore (#141 S2/R6)", () => {
  test("a new controller over the same store restores the generation: the old cookie resolves and re-authentication needs no new pairing", async () => {
    const rig = await remoteRig(createMemoryStore());
    const first = rig.makeController();
    controllers.push(first);
    await first.start();
    const generationAtPairing = first.pairing.generation;

    const phone = await new SoftwareAuthenticator().generate();
    const origin1 = first.origin;
    const challenge = newChallenge();
    const credential = await phone.register({ challenge: b64url(challenge), origin: origin1, rpId: "localhost" });
    const registration = verifyRegistration(credential as Parameters<typeof verifyRegistration>[0], { challenge, origin: origin1, rpId: "localhost" });
    const enrolled = await rig.identity.replaceDevices({ tenant: RIG_IDENTITY_TENANT, operatorId: RIG_OPERATOR, label: "rig phone", registration });
    await addDevice(rig.store, {
      device_id: enrolled.device.id,
      credential_id: registration.credentialId,
      public_key: registration.publicKey,
      sign_count: registration.signCount,
      label: "rig phone",
      generation: generationAtPairing,
      tenant: RIG_TENANT,
      operator: RIG_OPERATOR,
      created_at: new Date().toISOString(),
      last_seen: new Date().toISOString(),
      revoked_at: null,
      role: "device",
    });

    const optionsResponse = await postJson(origin1, "/m/api/auth/options", {});
    expect(optionsResponse.status).toBe(200);
    const { ticket, options } = (await optionsResponse.json()) as { ticket: string; options: { challenge: string; rpId: string } };
    const assertion = await phone.assert({ challenge: options.challenge, origin: origin1, rpId: options.rpId });
    const signedIn = await postJson(origin1, "/m/api/auth/finish", { ticket, credential: assertion });
    expect(signedIn.status).toBe(200);
    const cookie = cookieHeaderOf(signedIn);
    expect((await fetch(`${origin1}/m/api/state`, { headers: { cookie } })).status).toBe(200);

    // Daemon restart: the listener dies with the process; nothing is revoked.
    simulateProcessDeath(first);
    const second = rig.makeController();
    controllers.push(second);
    await second.start();
    expect(second.pairing.generation).toBe(generationAtPairing);
    expect(second.pairingLink()).not.toBeNull();

    // The pre-restart cookie still resolves, and the phone can also re-authenticate by passkey.
    expect((await fetch(`${second.origin}/m/api/state`, { headers: { cookie } })).status).toBe(200);
    const again = await postJson(second.origin, "/m/api/auth/options", {});
    expect(again.status).toBe(200);
    const secondOptions = (await again.json()) as { ticket: string; options: { challenge: string; rpId: string } };
    const secondAssertion = await phone.assert({ challenge: secondOptions.options.challenge, origin: second.origin, rpId: secondOptions.options.rpId });
    const reSigned = await postJson(second.origin, "/m/api/auth/finish", { ticket: secondOptions.ticket, credential: secondAssertion });
    expect(reSigned.status).toBe(200);
    expect((await fetch(`${second.origin}/m/api/state`, { headers: { cookie: cookieHeaderOf(reSigned) } })).status).toBe(200);
  });

  test("after a refresh revoked the phone, a restart does not resurrect it", async () => {
    const rig = await remoteRig(createMemoryStore());
    const first = rig.makeController();
    controllers.push(first);
    await first.start();
    const phone = await new SoftwareAuthenticator().generate();
    const origin1 = first.origin;
    const challenge = newChallenge();
    const credential = await phone.register({ challenge: b64url(challenge), origin: origin1, rpId: "localhost" });
    const registration = verifyRegistration(credential as Parameters<typeof verifyRegistration>[0], { challenge, origin: origin1, rpId: "localhost" });
    const enrolled = await rig.identity.replaceDevices({ tenant: RIG_IDENTITY_TENANT, operatorId: RIG_OPERATOR, label: "rig phone", registration });
    await addDevice(rig.store, {
      device_id: enrolled.device.id,
      credential_id: registration.credentialId,
      public_key: registration.publicKey,
      sign_count: registration.signCount,
      label: "rig phone",
      generation: first.pairing.generation,
      tenant: RIG_TENANT,
      operator: RIG_OPERATOR,
      created_at: new Date().toISOString(),
      last_seen: new Date().toISOString(),
      revoked_at: null,
      role: "device",
    });
    await first.refresh();
    const afterRefresh = await listDevices(rig.store, RIG_TENANT);
    expect(afterRefresh.every((device) => device.revoked_at !== null)).toBe(true);

    simulateProcessDeath(first);
    const second = rig.makeController();
    controllers.push(second);
    await second.start();
    expect(second.pairing.generation).toBeGreaterThan(afterRefresh[0]!.generation);
    const options = await postJson(second.origin, "/m/api/auth/options", {});
    expect(options.status).toBe(404);
  });
});
