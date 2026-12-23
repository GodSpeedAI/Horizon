/**
 * Device P2 Decide with a fresh user-verified passkey proof (#141 S4, R1/R2).
 *
 * Two seams, both software-authenticator only (live phone/tailnet legs are NOT_RUN):
 *  - the bare RemoteController rig, with a fake begin/execute decide executor recording every
 *    dispatch: the UV gate itself (fresh proof executes once, UV-clear / other-challenge /
 *    stale / wrong-operation pending all refuse with nothing dispatched, replay is recorded);
 *  - the real application over a scripted case keeper: a lesson and a human case step are
 *    decided from the phone through the shared decide executor (exactly one keeper verb), a
 *    P3 case-task card is refused at start with `wrong_op_class`, and the desk lesson path
 *    keeps its terminal-code gate (covered by desk-decide/pending suites, unchanged here).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createMemoryStore } from "@godspeedai/cognate-store-memory";
import { b64url, newChallenge, verifyRegistration } from "@godspeedai/cognate-identity";
import { addDevice, DEVICE_COLLECTION, updateDevice, type RemoteDevice } from "../src/capabilities/remote-records.ts";
import { addDeviceDecideRequest, DEVICE_DECIDE_OUTCOME_COLLECTION, type DeviceDecideOperation } from "../src/capabilities/remote-decide-records.ts";
import { openAwaitingProof } from "../src/capabilities/pending-confirmations.ts";
import { sessionCookie } from "../src/remote/sessions.ts";
import { FLAGS, SoftwareAuthenticator } from "./support/remote-authenticator.ts";
import { remoteRig, RIG_IDENTITY_TENANT, RIG_OPERATOR, RIG_TENANT, type Rig } from "./support/remote-controller-rig.ts";
import { fakeCaseKeeper, type FakeKeeper } from "./support/fake-case-keeper.ts";
import { startDeskApp, type DeskApp } from "./support/desk-app.ts";
import { seedController } from "./support/controller.ts";
import type { ApprovalAuthority } from "../src/adapters/sea-forge-config.ts";

/** Enrols a rig device through the identity service + ledger, returning its session cookie. */
async function seedRigDevice(rig: Rig, controller: { pairing: { generation: number }; origin: string }, auth: SoftwareAuthenticator, role: "device" | "operator"): Promise<{ cookie: string; device: RemoteDevice }> {
  const challenge = newChallenge();
  const rpId = new URL(controller.origin).hostname;
  const credential = await auth.register({ challenge: b64url(challenge), origin: controller.origin, rpId });
  const registration = verifyRegistration(credential as unknown as Parameters<typeof verifyRegistration>[0], { challenge, origin: controller.origin, rpId });
  const enrolled = await rig.identity.enrolDevice({ tenant: RIG_IDENTITY_TENANT, operatorId: RIG_OPERATOR, label: `rig ${role}`, registration });
  const at = new Date().toISOString();
  const device: RemoteDevice = {
    device_id: enrolled.device.id,
    credential_id: registration.credentialId,
    public_key: registration.publicKey,
    sign_count: registration.signCount,
    label: `rig ${role}`,
    generation: controller.pairing.generation,
    tenant: RIG_TENANT,
    operator: RIG_OPERATOR,
    created_at: at,
    last_seen: at,
    revoked_at: null,
    role,
  };
  await addDevice(rig.store, device);
  return { cookie: sessionCookie(enrolled.session.token), device };
}

describe("device decide UV gate (controller rig, fake executor)", () => {
  let now = 1_700_000_000_000;
  let rig: Rig;
  let origin = "";
  let cookie = "";
  let auth: SoftwareAuthenticator;
  let deviceA: RemoteDevice;
  let controller: ReturnType<Rig["makeController"]> | null = null;
  const executed: { pending_id: string; deviceId: string }[] = [];
  let ttlMs = 600_000;
  /** Fault-injection flags for the wrapped store: device-ledger and outcome commits can be made to fail. */
  const failFlags = { devices: false, outcomes: false };
  let executeLatch: { readonly pendingId: string; readonly promise: Promise<void>; readonly release: () => void } | null = null;
  let markerValue = "marker-0";

  const post = (path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> =>
    fetch(`${origin}${path}`, { method: "POST", redirect: "manual", headers: { origin, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

  beforeAll(async () => {
    const baseStore = createMemoryStore();
    const wrappedStore = new Proxy(baseStore, {
      get(target, prop) {
        if (prop === "commit") {
          return async (input: { records?: readonly { collection: string }[] }) => {
            const collections = (input.records ?? []).map((record) => record.collection);
            if (failFlags.devices && collections.includes(DEVICE_COLLECTION)) throw new Error("test device store failure");
            if (failFlags.outcomes && collections.includes(DEVICE_DECIDE_OUTCOME_COLLECTION)) throw new Error("test outcome store failure");
            return target.commit(input as Parameters<typeof target.commit>[0]);
          };
        }
        const value = Reflect.get(target, prop);
        return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    }) as unknown as Parameters<typeof remoteRig>[0];
    rig = await remoteRig(wrappedStore);
    auth = await new SoftwareAuthenticator().generate();
    controller = rig.makeController({
      clock: () => now,
      decideCardsMarker: async () => markerValue,
      beginDeviceDecide: async (input) => {
        const operation = input.card_id === "p3-card" ? "device.approval.approve" : "device.lesson.decide";
        const opened = await openAwaitingProof(rig.store, {
          tenant: RIG_TENANT,
          operator: RIG_OPERATOR,
          operationId: operation,
          params: { card_id: input.card_id, choice: input.choice, preview_code: input.preview_code, records: input.records, reason: input.reason },
          now: new Date(now),
          ttlMs,
        });
        // Faithful to production begin: the durable request row is written before the
        // pending id is returned, naming the device that owns the ceremony.
        await addDeviceDecideRequest(rig.store, {
          pending_id: opened.pending_id,
          tenant: RIG_TENANT,
          device_id: input.deviceId,
          operation: operation as DeviceDecideOperation,
          card_id: input.card_id,
          choice: input.choice,
          preview_code: input.preview_code,
          records: input.records,
          reason: input.reason,
          created_at: new Date(now).toISOString(),
          expires_at: opened.expires_at,
        });
        return { ok: true, pending_id: opened.pending_id, operation, digest: opened.operation_digest, expires_at: opened.expires_at };
      },
      executeDeviceDecide: async (input) => {
        executed.push(input);
        if (executeLatch !== null && executeLatch.pendingId === input.pending_id) await executeLatch.promise;
        return { ok: true, status: 200, code: "decided", message: "Fake executor decided it.", operation: "device.lesson.decide" };
      },
    });
    await controller.start();
    origin = controller.origin;
    const seeded = await seedRigDevice(rig, controller, auth, "device");
    cookie = seeded.cookie;
    deviceA = seeded.device;
  }, 60_000);

  afterAll(async () => {
    await controller?.stop().catch(() => undefined);
  });

  async function start(cardId = "lesson-1"): Promise<{ pending_id: string; operation: string; options: { challenge: string; rpId: string } }> {
    const response = await post("/m/api/decide/start", { card_id: cardId, choice: "accept", preview_code: "pv-1", records: [], reason: null }, { cookie });
    expect(response.status).toBe(200);
    return (await response.json()) as { pending_id: string; operation: string; options: { challenge: string; rpId: string } };
  }

  const finish = (pendingId: string, credential: unknown, withCookie = cookie): Promise<Response> =>
    post("/m/api/decide/finish", { pending_id: pendingId, credential }, withCookie === "" ? {} : { cookie: withCookie });

  test("a fresh UV proof over the operation digest executes exactly once; replay returns the recorded outcome", async () => {
    const before = executed.length;
    const started = await start();
    expect(started.operation).toBe("device.lesson.decide");
    const proof = await auth.assert({ challenge: started.options.challenge, origin, rpId: started.options.rpId });
    const done = await finish(started.pending_id, proof);
    expect(done.status).toBe(200);
    expect(((await done.clone().json()) as { code: string }).code).toBe("decided");
    expect(executed).toHaveLength(before + 1);
    expect(executed.at(-1)).toEqual({ pending_id: started.pending_id, deviceId: expect.any(String) });
    // Replay with the very same assertion (its sign count is spent now): the recorded outcome
    // answers and the executor is not dispatched a second time.
    const replay = await finish(started.pending_id, proof);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(await done.json());
    expect(executed).toHaveLength(before + 1);
  });

  test("a UV-clear assertion and a proof over another challenge are refused, and nothing is dispatched", async () => {
    const before = executed.length;
    const started = await start();
    const uvClear = await auth.assert({ challenge: started.options.challenge, origin, rpId: started.options.rpId, flags: FLAGS.UP });
    const refusedClear = await finish(started.pending_id, uvClear);
    expect(refusedClear.status).toBe(401);
    expect(((await refusedClear.json()) as { code: string }).code).toBe("passkey_refused");
    const other = await auth.assert({ challenge: b64url(newChallenge()), origin, rpId: started.options.rpId });
    const refusedOther = await finish(started.pending_id, other);
    expect(refusedOther.status).toBe(401);
    expect(((await refusedOther.json()) as { code: string }).code).toBe("passkey_refused");
    expect(executed).toHaveLength(before);
    // Neither refusal consumed the pending record: the correct fresh proof still decides,
    // exactly once.
    const proof = await auth.assert({ challenge: started.options.challenge, origin, rpId: started.options.rpId });
    expect((await finish(started.pending_id, proof)).status).toBe(200);
    expect(executed).toHaveLength(before + 1);
  });

  test("a stale pending proof is refused typed and nothing is dispatched", async () => {
    const before = executed.length;
    ttlMs = 1_000;
    const started = await start();
    ttlMs = 600_000;
    now += 5_000;
    const proof = await auth.assert({ challenge: started.options.challenge, origin, rpId: started.options.rpId });
    const refused = await finish(started.pending_id, proof);
    expect(refused.status).toBe(410);
    expect(((await refused.json()) as { code: string }).code).toBe("decide_expired");
    expect(executed).toHaveLength(before);
  });

  test("a pending record for a P3 operation presented to decide/finish is refused wrong_op_class, nothing dispatched", async () => {
    const before = executed.length;
    const started = await start("p3-card");
    const proof = await auth.assert({ challenge: started.options.challenge, origin, rpId: started.options.rpId });
    const refused = await finish(started.pending_id, proof);
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { code: string }).code).toBe("wrong_op_class");
    expect(executed).toHaveLength(before);
  });

  test("unauthenticated decide start and finish are refused before any pending or dispatch", async () => {
    const before = executed.length;
    const started = await start();
    const proof = await auth.assert({ challenge: started.options.challenge, origin, rpId: started.options.rpId });
    expect((await finish(started.pending_id, proof, "")).status).toBe(401);
    const bareStart = await post("/m/api/decide/start", { card_id: "lesson-1", choice: "accept", preview_code: "pv-1", records: [] });
    expect(bareStart.status).toBe(401);
    expect(executed).toHaveLength(before);
    void randomUUID;
  });

  test("a null credential is a typed proof refusal, and the pending proof remains usable", async () => {
    const before = executed.length;
    const started = await start();
    const refused = await post("/m/api/decide/finish", { pending_id: started.pending_id, credential: null }, { cookie });
    expect(refused.status).toBe(401);
    expect(((await refused.json()) as { code: string }).code).toBe("passkey_refused");
    expect(executed).toHaveLength(before);
    const proof = await auth.assert({ challenge: started.options.challenge, origin, rpId: started.options.rpId });
    expect((await finish(started.pending_id, proof)).status).toBe(200);
    expect(executed).toHaveLength(before + 1);
  });

  test("the passkey challenge is bound to one pending decision, not shared by equal digests", async () => {
    const before = executed.length;
    const first = await start();
    const second = await start();
    expect(second.options.challenge).not.toBe(first.options.challenge);
    const proofForFirst = await auth.assert({ challenge: first.options.challenge, origin, rpId: first.options.rpId });
    const refused = await finish(second.pending_id, proofForFirst);
    expect(refused.status).toBe(401);
    expect(((await refused.json()) as { code: string }).code).toBe("passkey_refused");
    expect(executed).toHaveLength(before);
    const proofForSecond = await auth.assert({ challenge: second.options.challenge, origin, rpId: second.options.rpId });
    expect((await finish(second.pending_id, proofForSecond)).status).toBe(200);
    expect(executed).toHaveLength(before + 1);
  });

  test("expiry is re-checked after waiting in the finish queue", async () => {
    const before = executed.length;
    ttlMs = 600_000;
    const first = await start();
    ttlMs = 1_000;
    const second = await start();
    ttlMs = 600_000;
    let release!: () => void;
    const latch = new Promise<void>((resolve) => (release = resolve));
    executeLatch = { pendingId: first.pending_id, promise: latch, release };
    const proofFirst = await auth.assert({ challenge: first.options.challenge, origin, rpId: first.options.rpId });
    const proofSecond = await auth.assert({ challenge: second.options.challenge, origin, rpId: second.options.rpId });
    const finishingFirst = finish(first.pending_id, proofFirst);
    // Wait until the first finish is inside the fake executor holding the serial queue.
    const deadline = Date.now() + 10_000;
    while (!executed.some((entry) => entry.pending_id === first.pending_id) && Date.now() < deadline) await Bun.sleep(10);
    expect(executed.some((entry) => entry.pending_id === first.pending_id)).toBe(true);
    const finishingSecond = finish(second.pending_id, proofSecond);
    await Bun.sleep(50); // the second finish is now queued behind the first, still pre-expiry
    now += 5_000; // its window (1s) closes while it waits in the queue
    release();
    executeLatch = null;
    expect((await finishingFirst).status).toBe(200);
    const refusedSecond = await finishingSecond;
    expect(refusedSecond.status).toBe(410);
    expect(((await refusedSecond.json()) as { code: string }).code).toBe("decide_expired");
    expect(executed).toHaveLength(before + 1);
  });

  test("a sign-count write failure leaves the verified request resumable, dispatching once", async () => {
    const before = executed.length;
    const started = await start();
    const proof = await auth.assert({ challenge: started.options.challenge, origin, rpId: started.options.rpId });
    failFlags.devices = true;
    const failed = await finish(started.pending_id, proof);
    failFlags.devices = false;
    expect(failed.status).toBe(503);
    expect(((await failed.json()) as { code: string }).code).toBe("decide_unavailable");
    expect(executed).toHaveLength(before);
    const resumed = await finish(started.pending_id, proof);
    expect(resumed.status).toBe(200);
    expect(executed).toHaveLength(before + 1);
    const replay = await finish(started.pending_id, proof);
    expect(replay.status).toBe(200);
    expect(executed).toHaveLength(before + 1);
  });

  test("an outcome that cannot be recorded is not reported durable, and a retry reconciles it", async () => {
    const before = executed.length;
    const started = await start();
    const proof = await auth.assert({ challenge: started.options.challenge, origin, rpId: started.options.rpId });
    failFlags.outcomes = true;
    const failed = await finish(started.pending_id, proof);
    failFlags.outcomes = false;
    expect(failed.status).toBe(503);
    expect(((await failed.json()) as { code: string }).code).toBe("decide_unavailable");
    expect(executed).toHaveLength(before + 1);
    const retried = await finish(started.pending_id, proof);
    expect(retried.status).toBe(200);
    const replay = await finish(started.pending_id, proof);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(await retried.json());
    // The fake executor is called again on the reconcile retry (the production executor
    // reconciles idempotently instead); the recorded replay dispatches nothing further.
    expect(executed).toHaveLength(before + 2);
  });

  test("the event stream signals a decide-card change marker without rereading cards", async () => {
    const response = await fetch(`${origin}/m/api/events`, { headers: { cookie, origin } });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    void (async () => {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value);
      }
    })();
    const readUntil = async (needle: string): Promise<boolean> => {
      const deadline = Date.now() + 8_000;
      while (!buffer.includes(needle) && Date.now() < deadline) await Bun.sleep(50);
      return buffer.includes(needle);
    };
    expect(await readUntil("retry:")).toBe(true);
    expect(await readUntil("event: state")).toBe(true); // the initial state event on connect
    buffer = "";
    markerValue = "marker-changed";
    expect(await readUntil("event: state")).toBe(true);
    await reader.cancel();
  });

  test("a replacement phone cannot replay or prove its predecessor's decision", async () => {
    const before = executed.length;
    const decided = await start();
    const proofDecided = await auth.assert({ challenge: decided.options.challenge, origin, rpId: decided.options.rpId });
    expect((await finish(decided.pending_id, proofDecided)).status).toBe(200);
    const waiting = await start();
    const authB = await new SoftwareAuthenticator().generate();
    const seededB = await seedRigDevice(rig, controller!, authB, "device");
    await updateDevice(rig.store, deviceA.device_id, { revoked_at: new Date(now).toISOString() });
    const replayAsB = await authB.assert({ challenge: decided.options.challenge, origin, rpId: decided.options.rpId });
    const refusedReplay = await post("/m/api/decide/finish", { pending_id: decided.pending_id, credential: replayAsB }, { cookie: seededB.cookie });
    expect(refusedReplay.status).toBe(403);
    expect(((await refusedReplay.json()) as { code: string }).code).toBe("decide_device_mismatch");
    const proofAsB = await authB.assert({ challenge: waiting.options.challenge, origin, rpId: waiting.options.rpId });
    const refusedProof = await post("/m/api/decide/finish", { pending_id: waiting.pending_id, credential: proofAsB }, { cookie: seededB.cookie });
    expect(refusedProof.status).toBe(403);
    expect(((await refusedProof.json()) as { code: string }).code).toBe("decide_device_mismatch");
    expect(executed).toHaveLength(before + 1);
    // The owning device (re-seeded as live) can still replay its own recorded outcome.
    await updateDevice(rig.store, seededB.device.device_id, { revoked_at: new Date(now).toISOString() });
    await updateDevice(rig.store, deviceA.device_id, { revoked_at: null });
    const replayAsA = await finish(decided.pending_id, proofDecided);
    expect(replayAsA.status).toBe(200);
    expect(executed).toHaveLength(before + 1);
  });
});

// ---- The real application: shared executor over a scripted case keeper ----

const taskRow = (id: string, digest: string) => ({
  approval_id: id,
  case_id: "case_1",
  plan_item_id: "step_a",
  requested_at: "2026-11-07T10:00:00Z",
  expires_at: "2026-11-09T10:00:00Z",
  expired: false,
  digest: { ref: `approval:${id}`, expected_digest: digest },
});

describe("device decide through the application (shared executor, fake keeper)", () => {
  let keeper: FakeKeeper;
  let app: DeskApp;
  let phoneAuth: SoftwareAuthenticator;
  let phoneCookie = "";
  let savedPort: string | undefined;
  /** When armed, human_task_complete replies wait on this latch (serialization race test). */
  let keeperLatch: Promise<void> | null = null;

  const remoteOrigin = (): string => app.application.remote.origin;
  const phonePost = (path: string, body: unknown): Promise<Response> =>
    fetch(`${remoteOrigin()}${path}`, { method: "POST", redirect: "manual", headers: { origin: remoteOrigin(), cookie: phoneCookie, "content-type": "application/json" }, body: JSON.stringify(body) });
  const lessons = async (): Promise<{ lesson_id: string; status: string; decided_by: string | null; decided_at: string | null }[]> =>
    ((await app.get("/desk/lessons.json")) as { lessons: { lesson_id: string; status: string; decided_by: string | null; decided_at: string | null }[] }).lessons;
  const keeperVerbs = (verb: string): Record<string, unknown>[] => keeper.received.filter((r) => r.verb === verb);

  beforeAll(async () => {
    savedPort = process.env.HORIZON_REMOTE_PORT;
    process.env.HORIZON_REMOTE_PORT = "0";
    keeper = fakeCaseKeeper(async (request) => {
      switch (request.verb) {
        case "authority_approvals":
          return { json: { ok: true, approvals: [] } };
        case "approval_list":
          return { json: { approvals: [taskRow("ap1", "sha256:d1")], unreadable: null } };
        case "case_list":
          return { json: { cases: [{ case_id: "case_1", case_state: "active", summary: "Case one", created_at: "2026-11-07T09:00:00Z", closed_at: null }], unreadable: [] } };
        case "case_get_horizon":
          return {
            json: {
              case_id: "case_1",
              case_state: "active",
              items: [{ plan_item_id: "s1", name: "Sign off", item_kind: "human_task", execution: "active", settlement: "unsettled", last_event_at: null, run_ids: [] }],
            },
          };
        case "case_get_overview":
          return { json: { case_id: "case_1", case_state: "active", template_ref: "t@1", digest: { ref: "case:case_1", expected_digest: "sha256:d1" } } };
        case "human_task_complete":
          if (keeperLatch !== null) await keeperLatch;
          return { json: { ok: true } };
        default:
          return { json: { ok: false, error_class: "unscripted_verb" } };
      }
    });
    const authority = (socketPath: string): ApprovalAuthority => ({ socketPath, service: { actor_id: "cognate-service", role: "service" }, operator: { actor_id: "actor:operator", role: "operator" }, timeoutMs: 1_500 });
    app = await startDeskApp({ approvals: authority(keeper.socketPath), now: () => new Date() });
    await app.application.remote.start();
    phoneAuth = await new SoftwareAuthenticator().generate();
    await seedController(app.application, phoneAuth, "decide phone");
    const optionsResponse = await fetch(`${remoteOrigin()}/m/api/auth/options`, { method: "POST", headers: { origin: remoteOrigin(), "content-type": "application/json" }, body: "{}" });
    const { ticket, options } = (await optionsResponse.json()) as { ticket: string; options: { challenge: string; rpId: string } };
    const credential = await phoneAuth.assert({ challenge: options.challenge, origin: remoteOrigin(), rpId: options.rpId });
    const finished = await fetch(`${remoteOrigin()}/m/api/auth/finish`, { method: "POST", headers: { origin: remoteOrigin(), "content-type": "application/json" }, body: JSON.stringify({ ticket, credential }) });
    expect(finished.status).toBe(200);
    phoneCookie = /__Host-hz_remote=[^;]+/.exec(finished.headers.get("set-cookie") ?? "")?.[0] ?? "";
    expect(phoneCookie).not.toBe("");
  }, 60_000);

  afterAll(async () => {
    await app?.application.remote.stop().catch(() => undefined);
    await app?.stop();
    keeper?.stop();
    if (savedPort === undefined) delete process.env.HORIZON_REMOTE_PORT;
    else process.env.HORIZON_REMOTE_PORT = savedPort;
  });

  async function decideByPhone(card: { id: string; preview: { code: string; records: readonly { ref: string; expected_digest: string }[] } }, extra: Record<string, unknown> = {}): Promise<{ started: Record<string, any>; proof: unknown }> {
    const startedResponse = await phonePost("/m/api/decide/start", { card_id: card.id, choice: "accept", preview_code: card.preview.code, records: card.preview.records, ...extra });
    expect(startedResponse.status).toBe(200);
    const started = (await startedResponse.json()) as Record<string, any>;
    const proof = await phoneAuth.assert({ challenge: started.options.challenge, origin: remoteOrigin(), rpId: started.options.rpId });
    return { started, proof };
  }

  test("a lesson is decided from the phone with a fresh UV proof, exactly once", async () => {
    const proposed = (await (await app.post("/desk/lesson", { text: "Check the rollback note before release." })).json()) as { lesson_id: string };
    const card = ((await app.state()).decide.cards as { id: string; kind: string; preview: { code: string; records: { ref: string; expected_digest: string }[] } }[]).find((c) => c.id === proposed.lesson_id);
    expect(card?.kind).toBe("lesson");
    // The phone snapshot offers this P2 card (and no P3 card) for a device decision.
    const phoneState = (await (await fetch(`${remoteOrigin()}/m/api/state`, { headers: { cookie: phoneCookie } })).json()) as { decide_cards: { card_id: string; kind: string }[] };
    expect(phoneState.decide_cards.some((c) => c.card_id === proposed.lesson_id && c.kind === "lesson")).toBe(true);
    expect(phoneState.decide_cards.some((c) => c.kind === "case_task")).toBe(false);
    const page = await (await fetch(`${remoteOrigin()}/m`)).text();
    expect(page).toContain("/m/api/decide/start");
    expect(page).toContain("userVerification");
    expect(page).toContain("Outcome unknown");
    expect(page).toContain("not_signed_in");
    const { started, proof } = await decideByPhone(card!);
    expect(started.operation).toBe("device.lesson.decide");
    // A UV-clear assertion first: refused, the lesson stays proposed, nothing dispatched.
    const uvClear = await phoneAuth.assert({ challenge: started.options.challenge, origin: remoteOrigin(), rpId: started.options.rpId, flags: FLAGS.UP });
    const refused = await phonePost("/m/api/decide/finish", { pending_id: started.pending_id, credential: uvClear });
    expect(refused.status).toBe(401);
    expect((await lessons()).find((l) => l.lesson_id === proposed.lesson_id)?.status).toBe("proposed");
    // The fresh UV proof decides it.
    const done = await phonePost("/m/api/decide/finish", { pending_id: started.pending_id, credential: proof });
    expect(done.status).toBe(200);
    const [after] = [(await lessons()).find((l) => l.lesson_id === proposed.lesson_id)!];
    expect(after.status).toBe("active");
    expect(after.decided_by).toBeTruthy();
    // Replay returns the recorded outcome without deciding again.
    const replay = await phonePost("/m/api/decide/finish", { pending_id: started.pending_id, credential: proof });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(await done.json());
    expect((await lessons()).find((l) => l.lesson_id === proposed.lesson_id)?.decided_at).toBe(after.decided_at);
  });

  test("a human step start with missing or mismatched record pins is refused before any proof opens", async () => {
    const card = ((await app.state()).decide.cards as { id: string; kind: string; preview: { code: string; records: { ref: string; expected_digest: string }[] } }[]).find((c) => c.id === "human:case_1:s1");
    expect(card?.kind).toBe("human_step");
    const before = keeperVerbs("human_task_complete").length;
    const empty = await phonePost("/m/api/decide/start", { card_id: card!.id, choice: "accept", preview_code: card!.preview.code, records: [], reason: "done" });
    expect(empty.status).toBe(409);
    expect(((await empty.json()) as { code: string }).code).toBe("preview_out_of_date");
    const wrongRef = await phonePost("/m/api/decide/start", {
      card_id: card!.id,
      choice: "accept",
      preview_code: card!.preview.code,
      records: [{ ref: "case:other", expected_digest: card!.preview.records[0]!.expected_digest }],
      reason: "done",
    });
    expect(wrongRef.status).toBe(409);
    expect(((await wrongRef.json()) as { code: string }).code).toBe("preview_out_of_date");
    expect(keeperVerbs("human_task_complete")).toHaveLength(before);
  });

  test("a human case step completes serialized with desk holds: exactly one human_task_complete reaches the keeper", async () => {
    const card = ((await app.state()).decide.cards as { id: string; kind: string; preview: { code: string; records: { ref: string; expected_digest: string }[] } }[]).find((c) => c.id === "human:case_1:s1");
    expect(card?.kind).toBe("human_step");
    const before = keeperVerbs("human_task_complete").length;
    const { started, proof } = await decideByPhone(card!, { reason: "done from the phone" });
    expect(started.operation).toBe("device.case.task.complete");
    // Hold the keeper completion open while a desk hold is attempted: with completion
    // serialized on the desk's panel queue the hold cannot commit mid-completion.
    let releaseKeeper!: () => void;
    keeperLatch = new Promise<void>((resolve) => (releaseKeeper = resolve));
    const finishing = phonePost("/m/api/decide/finish", { pending_id: started.pending_id, credential: proof });
    const deadline = Date.now() + 10_000;
    while (keeperVerbs("human_task_complete").length <= before && Date.now() < deadline) await Bun.sleep(25);
    expect(keeperVerbs("human_task_complete").length).toBeGreaterThan(before);
    let holdSettled = false;
    const holding = app
      .post("/desk/decide", { card_id: card!.id, choice: "hold", preview_code: card!.preview.code, records: card!.preview.records, reason: "hold during phone completion" })
      .then((response) => {
        holdSettled = true;
        return response;
      });
    await Bun.sleep(400);
    expect(holdSettled).toBe(false);
    keeperLatch = null;
    releaseKeeper();
    const done = await finishing;
    expect(done.status).toBe(200);
    await holding;
    expect(keeperVerbs("human_task_complete")).toHaveLength(before + 1);
    const sent = keeperVerbs("human_task_complete").at(-1)!;
    expect(sent.case_id).toBe("case_1");
    expect(sent.item_id).toBe("s1");
    expect(sent.justification).toBe("done from the phone");
    expect(sent.preconditions).toEqual({ records: [card!.preview.records[0]!] });
    expect(typeof sent.request_id).toBe("string");
    // Replay: recorded outcome, no second keeper verb.
    const replay = await phonePost("/m/api/decide/finish", { pending_id: started.pending_id, credential: proof });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(await done.json());
    expect(keeperVerbs("human_task_complete")).toHaveLength(before + 1);
  });

  test("a lesson outcome that cannot be recorded is reported honestly and reconciles on retry", async () => {
    const proposed = (await (await app.post("/desk/lesson", { text: "Record the outcome failure case." })).json()) as { lesson_id: string };
    const card = ((await app.state()).decide.cards as { id: string; kind: string; preview: { code: string; records: { ref: string; expected_digest: string }[] } }[]).find((c) => c.id === proposed.lesson_id);
    expect(card?.kind).toBe("lesson");
    const { started, proof } = await decideByPhone(card!);
    const store = app.application.runtime.runtime.store as unknown as { commit: (input: { records?: readonly { collection: string }[] }) => Promise<unknown> };
    const originalCommit = store.commit.bind(store);
    let failOutcomes = true;
    store.commit = async (input: { records?: readonly { collection: string }[] }) => {
      if (failOutcomes && (input.records ?? []).some((record) => record.collection === "horizon-remote-decide-outcomes")) throw new Error("test outcome store failure");
      return originalCommit(input as never);
    };
    try {
      const failed = await phonePost("/m/api/decide/finish", { pending_id: started.pending_id, credential: proof });
      expect(failed.status).toBe(503);
      expect(((await failed.json()) as { code: string }).code).toBe("decide_unavailable");
      const afterFailure = (await lessons()).find((l) => l.lesson_id === proposed.lesson_id)!;
      expect(afterFailure.status).toBe("active");
      failOutcomes = false;
      const resumed = await phonePost("/m/api/decide/finish", { pending_id: started.pending_id, credential: proof });
      expect(resumed.status).toBe(200);
      const replay = await phonePost("/m/api/decide/finish", { pending_id: started.pending_id, credential: proof });
      expect(replay.status).toBe(200);
      expect(await replay.json()).toEqual(await resumed.json());
      expect((await lessons()).find((l) => l.lesson_id === proposed.lesson_id)?.decided_at).toBe(afterFailure.decided_at);
    } finally {
      store.commit = originalCommit;
    }
  });

  test("a P3 case-task card is refused at decide start with wrong_op_class and nothing reaches the keeper", async () => {
    const card = ((await app.state()).decide.cards as { id: string; kind: string; preview: { code: string; records: { ref: string; expected_digest: string }[] } }[]).find((c) => c.id === "case-task:ap1");
    expect(card?.kind).toBe("case_task");
    const before = keeperVerbs("approval_decide").length;
    const refused = await phonePost("/m/api/decide/start", { card_id: card!.id, choice: "accept", preview_code: card!.preview.code, records: card!.preview.records });
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { code: string }).code).toBe("wrong_op_class");
    expect(keeperVerbs("approval_decide")).toHaveLength(before);
    // The existing phone command path stays refused for approvals too (R1: no exceptions).
    const command = await phonePost("/m/api/command", { command_id: randomUUID(), kind: "approve", approval_id: "ap1" });
    expect(command.status).toBe(403);
    expect(keeperVerbs("approval_decide")).toHaveLength(before);
  });
});
