/**
 * The same questions, put to a real sea-forge-server under real policies. Runs where SEA_FORGE_SERVER_BIN names one that
 * knows `device_enrollment`; an older one refuses every enrolment.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SeaForgeAuthority } from "@godspeedai/cognate-runtime-bun";
import { createMemoryStore } from "@godspeedai/cognate-store-memory";
import { ENROLMENT_RESOURCE, enrolmentRequest, seaForgeEnrolment } from "../src/adapters/sea-forge-enrolment.ts";
import { ENROLMENTS_COLLECTION, EnrollmentAuthority, type EnrolmentRequest } from "../src/remote/enrollment.ts";
import { createApplication } from "../src/app.ts";
import { horizonDocument, writeConfig } from "./support/config.ts";
import { internals } from "./support/controller.ts";
import { closeDesks, seaForgeDesk } from "./support/sea-forge-desk.ts";

const BIN = process.env.SEA_FORGE_SERVER_BIN;
const between: Server[] = [];
afterAll(() => { for (const b of between) b.close(); closeDesks(); });

const BROAD = `  - { name: capabilities, verdict: allow, actor_role: service, operation_kind: cognate_capability }
  - { name: actions, verdict: allow, actor_role: service, operation_kind: cognate_action }
`;
const phones = (operator: string) => `  - { name: phones, verdict: allow, actor_role: service, operation_kind: device_enrollment, subjects: ["actor:t/${operator}"], resources: ["${ENROLMENT_RESOURCE}"] }\n`;

async function desk(rules: string) {
  const d = await seaForgeDesk(BIN!, rules), store = createMemoryStore();
  const enrol = async (by: Pick<SeaForgeAuthority, "requestDecision"> = d.client) => {
    const outcome = await new EnrollmentAuthority(store, undefined, seaForgeEnrolment(by, d.world)).request({ tenant: "t", operator: "sam", generation: 1, label: "Phone", registration: { credentialId: "c", publicKey: "k", counter: 0 }, replaces: [], permissions: [], requested_at: new Date().toISOString() } as unknown as EnrolmentRequest);
    return { outcome, held: (await store.listRecords(ENROLMENTS_COLLECTION, {})).length };
  };
  return { ...d, enrol };
}
// Why it was refused is part of the test: a server that knows nothing of this world refuses everything too.
const refused = (why: RegExp) => ({ outcome: { ok: false, code: "authority_unavailable", reason: expect.stringMatching(why), message: "This phone was not allowed. Horizon's log on the computer says why." }, held: 0 });

describe.skipIf(!BIN)("a real SEA-Forge decides", () => {
  test("rules that allow everything else do not allow a phone", async () => expect(await (await desk(BROAD)).enrol()).toMatchObject(refused(/no matching|default|deny/i)), 60_000);
  test("a rule for another operator does not", async () => expect(await (await desk(BROAD + phones("kim"))).enrol()).toMatchObject(refused(/no matching|default|deny/i)), 60_000);
  test("its own rule does, and the answer is verified", async () => expect(await (await desk(BROAD + phones("sam"))).enrol()).toMatchObject({ outcome: { ok: true }, held: 1 }), 60_000);

  test("the app itself asks it: refused until the rule is added, allowed after, with nothing restarted", async () => {
    const root = mkdtempSync(join(tmpdir(), "enrol-app-")), d = await seaForgeDesk(BIN!, BROAD);
    const configPath = await writeConfig(join(root, "horizon.toml"), horizonDocument({ storePath: join(root, "e.sqlite"), secretPath: join(root, "launch.secret") }));
    const app = await createApplication({ configPath, seaForgeSocket: d.socket, governance: { mode: "sea-forge", authority: d.client, worldRef: d.world } });
    try {
      const { tenant, operator, enrollment, store } = internals(app).deps, held = async () => (await store.listRecords(ENROLMENTS_COLLECTION, {})).length;
      const ask = (credentialId: string) => enrollment.request({ tenant, operator, generation: 1, label: "Phone", registration: { credentialId, publicKey: "k", counter: 0 }, replaces: [] } as unknown as EnrolmentRequest);
      expect(await ask("c1")).toMatchObject(refused(/no matching|default|deny/i).outcome);
      expect(await held()).toBe(0);
      const rule = phones("OPERATOR").replace("actor:t/OPERATOR", `actor:${tenant}/${operator}`);
      writeFileSync(join(d.root, "policy.yaml"), `version: "0.1"\nrules:\n${BROAD}${rule}`);
      expect(await ask("c2")).toMatchObject({ ok: true });
      expect(await held()).toBe(1);
    } finally { await app.close(); rmSync(root, { recursive: true, force: true }); }
  }, 90_000);

  test("another tenant or operator is refused, and nobody enrols while the server is gone", async () => {
    const d = await desk(BROAD + phones("sam"));
    const ask = (tenant: string, operator: string) => d.client.requestDecision(enrolmentRequest({ tenant, operator, operationId: "device.pair", operationDigest: Buffer.alloc(32, 9).toString("base64url"), pendingId: "other" }, d.world, new Date()));
    expect((await ask("t", "sam")).disposition).toBe("allow");
    for (const [tenant, operator] of [["elsewhere", "sam"], ["t", "kim"]] as const) expect((await ask(tenant, operator)).disposition).toBe("deny");
    d.server.kill();
    await d.server.exited;
    expect(await d.enrol()).toMatchObject(refused(/unreachable/));
  }, 60_000);

  test("a real yes about one phone, played back for the next, enrols nothing", async () => {
    const d = await desk(BROAD + phones("sam")), path = join(d.root, "between.sock");
    let kept: Buffer | undefined;
    between.push(createServer((near) => {
      const again = kept;
      if (again) return void near.once("data", () => near.end(again));
      const far = connect(d.socket), heard: Uint8Array[] = [];
      near.pipe(far);
      far.on("data", (part: Buffer) => { heard.push(part); near.write(part); });
      for (const end of [near, far]) end.on("close", () => { if (heard.length) kept = Buffer.concat(heard); far.destroy(); near.destroy(); }).on("error", () => {});
    }).listen(path));
    expect(await d.enrol(d.at(path))).toMatchObject({ outcome: { ok: true }, held: 1 });
    await Bun.sleep(100);
    expect(kept).toBeDefined();
    const played = await d.enrol(d.at(path));
    expect(played).toMatchObject({ outcome: { ok: false, code: "authority_unavailable", reason: expect.stringContaining("decision is not for this request") }, held: 1 });
  }, 60_000);
});
