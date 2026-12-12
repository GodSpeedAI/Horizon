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
import { addDevice, type RemoteDevice } from "../src/capabilities/remote-records.ts";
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
  let controller: ReturnType<Rig["makeController"]> | null = null;
  const executed: { pending_id: string; deviceId: string }[] = [];
  let ttlMs = 600_000;

  const post = (path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> =>
    fetch(`${origin}${path}`, { method: "POST", redirect: "manual", headers: { origin, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

  beforeAll(async () => {
    rig = await remoteRig(createMemoryStore());
    auth = await new SoftwareAuthenticator().generate();
    controller = rig.makeController({
      clock: () => now,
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
        return { ok: true, pending_id: opened.pending_id, operation, digest: opened.operation_digest, expires_at: opened.expires_at };
      },
      executeDeviceDecide: async (input) => {
        executed.push(input);
        return { ok: true, status: 200, code: "decided", message: "Fake executor decided it.", operation: "device.lesson.decide" };
      },
    });
    await controller.start();
    origin = controller.origin;
    cookie = (await seedRigDevice(rig, controller, auth, "device")).cookie;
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
    const started = await start();
    expect(started.operation).toBe("device.lesson.decide");
    const proof = await auth.assert({ challenge: started.options.challenge, origin, rpId: started.options.rpId });
    const done = await finish(started.pending_id, proof);
    expect(done.status).toBe(200);
    expect(((await done.clone().json()) as { code: string }).code).toBe("decided");
    expect(executed).toEqual([{ pending_id: started.pending_id, deviceId: expect.any(String) }]);
    // Replay with the very same assertion (its sign count is spent now): the recorded outcome
    // answers and the executor is not dispatched a second time.
    const replay = await finish(started.pending_id, proof);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(await done.json());
    expect(executed).toHaveLength(1);
  });

  test("a UV-clear assertion and a proof over another challenge are refused, and nothing is dispatched", async () => {
    const started = await start();
    const uvClear = await auth.assert({ challenge: started.options.challenge, origin, rpId: started.options.rpId, flags: FLAGS.UP });
    const refusedClear = await finish(started.pending_id, uvClear);
    expect(refusedClear.status).toBe(401);
    expect(((await refusedClear.json()) as { code: string }).code).toBe("passkey_refused");
    const other = await auth.assert({ challenge: b64url(newChallenge()), origin, rpId: started.options.rpId });
    const refusedOther = await finish(started.pending_id, other);
    expect(refusedOther.status).toBe(401);
    expect(((await refusedOther.json()) as { code: string }).code).toBe("passkey_refused");
    expect(executed).toHaveLength(1);
    // Neither refusal consumed the pending record: the correct fresh proof still decides,
    // exactly once.
    const proof = await auth.assert({ challenge: started.options.challenge, origin, rpId: started.options.rpId });
    expect((await finish(started.pending_id, proof)).status).toBe(200);
    expect(executed).toHaveLength(2);
  });

  test("a stale pending proof is refused typed and nothing is dispatched", async () => {
    ttlMs = 1_000;
    const started = await start();
    ttlMs = 600_000;
    now += 5_000;
    const proof = await auth.assert({ challenge: started.options.challenge, origin, rpId: started.options.rpId });
    const refused = await finish(started.pending_id, proof);
    expect(refused.status).toBe(410);
    expect(((await refused.json()) as { code: string }).code).toBe("decide_expired");
    expect(executed).toHaveLength(2);
  });

  test("a pending record for a P3 operation presented to decide/finish is refused wrong_op_class, nothing dispatched", async () => {
    const started = await start("p3-card");
    const proof = await auth.assert({ challenge: started.options.challenge, origin, rpId: started.options.rpId });
    const refused = await finish(started.pending_id, proof);
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { code: string }).code).toBe("wrong_op_class");
    expect(executed).toHaveLength(2);
  });

  test("unauthenticated decide start and finish are refused before any pending or dispatch", async () => {
    const started = await start();
    const proof = await auth.assert({ challenge: started.options.challenge, origin, rpId: started.options.rpId });
    expect((await finish(started.pending_id, proof, "")).status).toBe(401);
    const bareStart = await post("/m/api/decide/start", { card_id: "lesson-1", choice: "accept", preview_code: "pv-1", records: [] });
    expect(bareStart.status).toBe(401);
    expect(executed).toHaveLength(2);
    void randomUUID;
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

  const remoteOrigin = (): string => app.application.remote.origin;
  const phonePost = (path: string, body: unknown): Promise<Response> =>
    fetch(`${remoteOrigin()}${path}`, { method: "POST", redirect: "manual", headers: { origin: remoteOrigin(), cookie: phoneCookie, "content-type": "application/json" }, body: JSON.stringify(body) });
  const lessons = async (): Promise<{ lesson_id: string; status: string; decided_by: string | null; decided_at: string | null }[]> =>
    ((await app.get("/desk/lessons.json")) as { lessons: { lesson_id: string; status: string; decided_by: string | null; decided_at: string | null }[] }).lessons;
  const keeperVerbs = (verb: string): Record<string, unknown>[] => keeper.received.filter((r) => r.verb === verb);

  beforeAll(async () => {
    savedPort = process.env.HORIZON_REMOTE_PORT;
    process.env.HORIZON_REMOTE_PORT = "0";
    keeper = fakeCaseKeeper((request) => {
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

  test("a human case step is marked done from the phone: exactly one human_task_complete reaches the keeper", async () => {
    const card = ((await app.state()).decide.cards as { id: string; kind: string; preview: { code: string; records: { ref: string; expected_digest: string }[] } }[]).find((c) => c.id === "human:case_1:s1");
    expect(card?.kind).toBe("human_step");
    const before = keeperVerbs("human_task_complete").length;
    const { started, proof } = await decideByPhone(card!, { reason: "done from the phone" });
    expect(started.operation).toBe("device.case.task.complete");
    const done = await phonePost("/m/api/decide/finish", { pending_id: started.pending_id, credential: proof });
    expect(done.status).toBe(200);
    expect(keeperVerbs("human_task_complete")).toHaveLength(before + 1);
    const sent = keeperVerbs("human_task_complete").at(-1)!;
    expect(sent.case_id).toBe("case_1");
    expect(sent.item_id).toBe("s1");
    expect(sent.justification).toBe("done from the phone");
    expect(typeof sent.request_id).toBe("string");
    // Replay: recorded outcome, no second keeper verb.
    const replay = await phonePost("/m/api/decide/finish", { pending_id: started.pending_id, credential: proof });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(await done.json());
    expect(keeperVerbs("human_task_complete")).toHaveLength(before + 1);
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
