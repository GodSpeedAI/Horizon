/**
 * Desk passkey enrolment and the first phone through the operator authorizer (#141 S3a/S3b), over a
 * real application: an unpaired browser is refused the enrolment routes by the desk's central
 * paired-cookie gate; a paired browser enrols the desktop operator's passkey at the localhost rpId
 * and the role is recorded in the ledger; with no phone controller seeded, that operator passkey
 * then authorizes the first phone enrolment end to end — the no_controller deadlock is gone without
 * seeding. A SOFTWARE AUTHENTICATOR drives every ceremony; live legs are NOT_RUN.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApplication, type HorizonApplication } from "../src/app.ts";
import { listDevices, roleOf } from "../src/capabilities/remote-records.ts";
import { APPROVALS_COLLECTION } from "../src/remote/enrollment.ts";
import { seedOperationalFixture } from "./support/operational-fixture.ts";
import { horizonDocument, writeConfig } from "./support/config.ts";
import { SoftwareAuthenticator } from "./support/remote-authenticator.ts";
import { p3AuthorityDouble } from "./support/p3-authority-double.ts";
import { identityDeviceOf } from "./support/controller.ts";

let application: HorizonApplication;
let cockpit: ReturnType<HorizonApplication["startServer"]>;
let base: string;
let savedPort: string | undefined;
/** The operator session cookie the desk enrolment finish sets. */
let operatorCookie = "";
let deskAuthenticator: SoftwareAuthenticator;

const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1";

beforeAll(async () => {
  savedPort = process.env.HORIZON_REMOTE_PORT;
  process.env.HORIZON_REMOTE_PORT = "0";
  const root = mkdtempSync(join(tmpdir(), "operator-enroll-"));
  const configPath = await writeConfig(join(root, "horizon.toml"), horizonDocument({ storePath: join(root, "o.sqlite"), secretPath: join(root, "launch.secret") }));
  application = await createApplication({ configPath, remoteP3Authority: p3AuthorityDouble() });
  await seedOperationalFixture(application.runtime.runtime.store, undefined, application.caller.tenant);
  cockpit = application.startServer(0);
  base = `http://127.0.0.1:${cockpit.port}`;
  await application.remote.start();
}, 60_000);

afterAll(async () => {
  await application?.remote.stop().catch(() => undefined);
  await cockpit?.stop(true);
  await application?.close();
  if (savedPort === undefined) delete process.env.HORIZON_REMOTE_PORT;
  else process.env.HORIZON_REMOTE_PORT = savedPort;
});

function phonePost(path: string, body: unknown, headers: Record<string, string> = {}, origin = application.remote.origin): Promise<Response> {
  return fetch(`${origin}${path}`, {
    method: "POST",
    redirect: "manual",
    headers: { origin, "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function secretOf(link: string): string {
  return new URLSearchParams(link.split("#")[1] ?? "").get("p") ?? "";
}

describe("desk passkey enrolment (paired-cookie gated, localhost rpId)", () => {
  test("an unpaired browser is refused both enrolment routes and nothing is enrolled", async () => {
    const bare = { "x-test-no-session": "1" };
    const options = await fetch(`${base}/desk/passkey/enroll/options`, { method: "POST", headers: { ...bare, "content-type": "application/json" }, body: "{}" });
    expect(options.status).toBe(403);
    expect(((await options.json()) as { code: string }).code).toBe("forbidden_write");
    const finish = await fetch(`${base}/desk/passkey/enroll/finish`, { method: "POST", headers: { ...bare, "content-type": "application/json" }, body: "{}" });
    expect(finish.status).toBe(403);
    expect(await listDevices(application.runtime.runtime.store, application.caller.tenant)).toHaveLength(0);
  });

  test("a paired browser enrols the operator passkey at rpId localhost and the role is recorded", async () => {
    deskAuthenticator = await new SoftwareAuthenticator().generate();
    const deskOrigin = `http://localhost:${cockpit.port}`;
    const optionsResponse = await fetch(`${base}/desk/passkey/enroll/options`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(optionsResponse.status).toBe(200);
    const { ticket, options } = (await optionsResponse.json()) as { ticket: string; options: { challenge: string; rp: { id: string } } };
    expect(options.rp.id).toBe("localhost");
    const credential = await deskAuthenticator.register({ challenge: options.challenge, origin: deskOrigin, rpId: "localhost" });
    const finished = await fetch(`${base}/desk/passkey/enroll/finish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ticket, credential }),
    });
    expect(finished.status).toBe(200);
    const setCookie = finished.headers.get("set-cookie") ?? "";
    expect(setCookie.startsWith("__Host-hz_remote=")).toBe(true);
    operatorCookie = /__Host-hz_remote=[^;]+/.exec(setCookie)?.[0] ?? "";
    expect(operatorCookie).not.toBe("");

    const devices = await listDevices(application.runtime.runtime.store, application.caller.tenant);
    expect(devices).toHaveLength(1);
    expect(devices[0]?.role).toBe("operator");
    expect(roleOf(devices[0]!)).toBe("operator");
    expect(devices[0]?.revoked_at).toBeNull();
  });

  test("the panel offers the enrolment affordance", async () => {
    const markup = await (await fetch(`${base}/desk/remote`)).text();
    expect(markup).toContain("Enrol operator passkey");
    expect(markup).toContain("/desk/passkey/enroll/options");
  });
});

describe("first phone via the operator authorizer (no seeding)", () => {
  const phone = new SoftwareAuthenticator();
  let pendingId = "";

  test("the operator session reaches only the enrolment routes, never phone state", async () => {
    const state = await fetch(`${application.remote.origin}/m/api/state`, { headers: { cookie: operatorCookie } });
    expect(state.status).toBe(401);
  });

  test("the phone pairs, registers, and is held for authorization instead of refused no_controller", async () => {
    await phone.generate();
    const link = application.remote.pairingLink();
    expect(link).not.toBeNull();
    const redeemed = await phonePost("/m/api/pair/redeem", { secret: secretOf(link!) });
    expect(redeemed.status).toBe(200);
    const { ticket, options } = (await redeemed.json()) as { ticket: string; options: { challenge: string; rp: { id: string } } };
    const credential = await phone.register({ challenge: options.challenge, origin: application.remote.origin, rpId: options.rp.id });
    const finished = await phonePost("/m/api/pair/finish", { ticket, credential }, { "user-agent": IPHONE_UA });
    expect(finished.status).toBe(202);
    pendingId = ((await finished.json()) as { pending_id: string }).pending_id;
    expect(pendingId).not.toBe("");
  });

  test("the operator passkey reads the pending enrolment and signs its digest", async () => {
    const pending = await fetch(`${application.remote.origin}/m/api/pair/pending`, { headers: { cookie: operatorCookie } });
    expect(pending.status).toBe(200);
    const body = (await pending.json()) as { pending: { pending_id: string } | null; options: { challenge: string; rpId: string; allowCredentials: { id: string }[] } };
    expect(body.pending?.pending_id).toBe(pendingId);
    expect(body.options.allowCredentials).toHaveLength(1);
    const proof = await deskAuthenticator.assert({ challenge: body.options.challenge, origin: application.remote.origin, rpId: body.options.rpId });
    const authorized = await phonePost("/m/api/pair/authorize", { pending_id: pendingId, credential: proof }, { cookie: operatorCookie });
    expect(authorized.status).toBe(200);
    expect(((await authorized.json()) as { status: string }).status).toBe("authorized");
  });

  test("the recorded approval names the operator authorizer (non-operator assertions unchanged)", async () => {
    // The approval the commit will read must be the operator's proof, recorded with its role; the
    // phone-controller approval path is covered unchanged by the enrollment suites.
    const rows = await application.runtime.runtime.store.listRecords(APPROVALS_COLLECTION, {});
    expect(rows).toHaveLength(1);
    const approval = rows[0]?.value as unknown as { authorizer_role?: string; authorizer_device_id: string };
    expect(approval.authorizer_role).toBe("operator");
    const devices = await listDevices(application.runtime.runtime.store, application.caller.tenant);
    expect(approval.authorizer_device_id).toBe(devices.find((device) => device.role === "operator")!.device_id);
  });

  test("the phone commits: device-role ledger row, operator credential kept, phone state answers", async () => {
    const committed = await phonePost("/m/api/pair/await", { pending_id: pendingId });
    expect(committed.status).toBe(200);
    const cookie = /__Host-hz_remote=[^;]+/.exec(committed.headers.get("set-cookie") ?? "")?.[0] ?? "";
    expect(cookie).not.toBe("");
    expect((await fetch(`${application.remote.origin}/m/api/state`, { headers: { cookie } })).status).toBe(200);

    const devices = await listDevices(application.runtime.runtime.store, application.caller.tenant);
    const phones = devices.filter((device) => device.role !== "operator");
    expect(phones).toHaveLength(1);
    expect(phones[0]?.revoked_at).toBeNull();
    const operators = devices.filter((device) => device.role === "operator");
    expect(operators).toHaveLength(1);
    expect(operators[0]?.revoked_at).toBeNull();

    expect((await identityDeviceOf(application, operators[0]!.credential_id))?.revokedAt).toBeNull();
    expect((await identityDeviceOf(application, phones[0]!.credential_id))?.revokedAt).toBeNull();
  });
});
