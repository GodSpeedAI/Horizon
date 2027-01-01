// A paired, same-origin request with no agent label is not proof that a person is there: script in the page can send it. Hand
// offs, decisions and authorizations need a desk passkey assertion bound to exactly what was shown, or, with no passkey, the
// code on the terminal. Enrolling a passkey always needs the terminal code.
import { agentAnswer, readRows } from "./workshop-reads.ts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Access } from "../src/adapters/workshop.ts";
import { setConfirmationCodeSink } from "../src/capabilities/pending-confirmations.ts";
import { startDeskApp, type DeskApp } from "./support/desk-app.ts";
import { fakeCaseKeeper, type FakeKeeper } from "./support/fake-case-keeper.ts";
import { SoftwareAuthenticator } from "./support/remote-authenticator.ts";

const CASE = "case_20261107T061312Z_820737";
const PROOF = "x-horizon-person-proof";
let keeper: FakeKeeper;
let app: DeskApp;
let port: string;
let plan: string[] = [];
let writes: string[] = [];
let runState: Record<string, unknown> = { state: "not-found" };
let skew = 0;
const replies = new Map<string, unknown>();

const workshop = (): Access => ({
  kind: "ready",
  client: {
    async invoke(capability, input) {
      const told = agentAnswer(capability, input);
      if (told) return told as never;
      const asked = input as Record<string, any>;
      if (capability === "case.handoff.status") return { handoffs: (asked.handoffs as object[]).map((h) => ({ ...h, link: "#handoffs/c/s", ...runState })) } as never;
      writes.push(capability);
      return { assignmentId: asked.id } as never;
    },
    readRows: readRows(),
  },
});

beforeAll(async () => {
  keeper = fakeCaseKeeper((r) => {
    switch (r.verb) {
      case "authority_approvals": return { json: { ok: true, approvals: [] } };
      case "approval_list": return { json: { approvals: [] } };
      case "case_list": return { json: { cases: [{ case_id: CASE, case_state: "active", summary: "Ship the checkout fix", created_at: "2026-11-07T06:13:12.793Z" }], unreadable: [] } };
      case "case_get_overview": return { json: { case_id: CASE, case_state: "active", template_ref: "t@1", digest: { ref: `case:${CASE}`, expected_digest: `sha256:${plan.join(",")}` } } };
      case "case_add_item": {
        const item = r.item as { plan_item_id: string };
        if (r.dry_run === true) return { json: { ok: true, dry_run: true, outcome: "would_add", case_id: r.case_id, plan_item_id: item.plan_item_id, proposed_by: "operator_local", item, plan_precondition: { ref: `plan:${CASE}`, expected_digest: "sha256:p" } } };
        const id = String(r.request_id);
        if (replies.has(id)) return { json: replies.get(id) };
        writes.push("case_add_item");
        plan = [...plan, item.plan_item_id];
        const reply = { ok: true, case_id: r.case_id, plan_item_id: item.plan_item_id, proposed_by: "operator_local" };
        replies.set(id, reply);
        return { json: reply };
      }
      case "case_advance": return { json: { ok: true } };
      case "case_get_horizon": return { json: { case_id: CASE, case_state: "active", items: plan.map((id) => ({ plan_item_id: id, name: `Step ${id}`, item_kind: "human_task", execution: "pending", settlement: "unsettled" })) } };
      default: return { json: { ok: false, error_class: "unscripted_verb" } };
    }
  });
});
beforeEach(async () => {
  plan = [];
  writes = [];
  replies.clear();
  skew = 0;
  runState = { state: "not-found" };
  app = await startDeskApp({ approvals: { socketPath: keeper.socketPath, service: { actor_id: "cognate-service", role: "service" }, operator: { actor_id: "actor:operator", role: "operator" }, timeoutMs: 1_500 }, workshop, now: () => new Date(Date.now() + skew) });
  port = new URL(app.base).port;
});
afterEach(async () => {
  setConfirmationCodeSink(() => undefined);
  await app.stop();
});
afterAll(() => keeper.stop());

/** No terminal code reaches the test client: what a script in the page can do. */
const unattended = (): void => setConfirmationCodeSink(null);

/** A desk request as the browser at localhost sends it: paired, same origin, no agent label. */
async function call(path: string, body: unknown, proof?: string, headers: Record<string, string> = {}) {
  const response = await fetch(`${app.base}${path}`, { method: "POST", headers: { host: `localhost:${port}`, "content-type": "application/json", ...(proof === undefined ? {} : { [PROOF]: proof }), ...headers }, body: JSON.stringify(body) });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as Record<string, any> };
}

const ceremony = (challenge: string) => ({ challenge, origin: `http://localhost:${port}`, rpId: "localhost" });

/** The person enrols a desk passkey: the ceremony, then the code on the terminal (the test sink types it). */
async function enrol(): Promise<SoftwareAuthenticator> {
  const authenticator = await new SoftwareAuthenticator().generate();
  const options = (await call("/desk/passkey/enroll/options", {})).body;
  const finished = await call("/desk/passkey/enroll/finish", { ticket: options.ticket, credential: await authenticator.register(ceremony(options.options.challenge)) });
  expect(finished.status).toBe(200);
  return authenticator;
}

async function sign(authenticator: SoftwareAuthenticator, asked: Record<string, any>): Promise<string> {
  return JSON.stringify({ pending_id: asked.pending_id, credential: await authenticator.assert(ceremony(asked.options.challenge)) });
}

async function previewed(text: string, assign = false) {
  const { draftId } = await app.get("/desk/draft");
  const look = (await call("/desk/handoff/preview", { draft_id: draftId, text })).body;
  return { draft_id: draftId, text, plan_precondition: look.preview.plan_precondition, assign, ...(assign ? { preview_id: look.preview.preview_id } : {}) };
}

async function lessonCard(text: string) {
  expect((await call("/desk/lesson", { text })).status).toBe(200);
  const decide = await app.get("/desk/decide.json");
  const card = (decide.cards as any[]).find((c) => c.kind === "lesson" && JSON.stringify(c).includes(text));
  return { card_id: card.id as string, choice: "accept", preview_code: card.preview.code as string, records: card.preview.records, reason: "agreed" };
}
const proposed = async (): Promise<number> => ((await app.get("/desk/lessons.json")).lessons as any[]).filter((l) => l.status === "proposed").length;

describe("with no passkey, the terminal code is needed", () => {
  test("a paired request with no label and no proof sends nothing and decides nothing", async () => {
    unattended();
    const handoff = await previewed("Fix the checkout total");
    const sent = await call("/desk/handoff", handoff);
    expect([sent.status, sent.body.code]).toEqual([409, "no_terminal"]);
    const card = await lessonCard("Always run the checks");
    for (const choice of ["accept", "reject"]) {
      const decided = await call("/desk/decide", { ...card, choice });
      expect([decided.status, decided.body.code]).toEqual([409, "no_terminal"]);
    }
    expect([writes, await proposed()]).toEqual([[], 1]);
  });

  test("passkey enrolment is refused without the code, and without a session", async () => {
    unattended();
    const authenticator = await new SoftwareAuthenticator().generate();
    const options = (await call("/desk/passkey/enroll/options", {})).body;
    const credential = await authenticator.register(ceremony(options.options.challenge));
    const finished = await call("/desk/passkey/enroll/finish", { ticket: options.ticket, credential });
    expect([finished.status, finished.body.code]).toEqual([409, "no_terminal"]);
    const unpaired = await call("/desk/passkey/enroll/finish", { ticket: options.ticket, credential }, undefined, { "x-test-no-session": "1" });
    expect(unpaired.status).toBe(403);
    // Nothing was enrolled: a send still asks for the terminal, not for a passkey.
    expect((await call("/desk/handoff", await previewed("Still nothing"))).body.code).toBe("no_terminal");
  });
});

describe("with a passkey enrolled", () => {
  test("each action without a proof is refused, and the proof lets exactly it through", async () => {
    const authenticator = await enrol();
    const handoff = await previewed("Fix the checkout total", true);
    const asked = await call("/desk/handoff", handoff);
    expect([asked.status, asked.body.code]).toEqual([409, "passkey_required"]);
    expect(writes).toEqual([]);
    const sent = await call("/desk/handoff", handoff, await sign(authenticator, asked.body));
    expect(sent.status).toBe(200);
    expect(writes).toEqual(["case_add_item", "expert.converse"].slice(0, writes.length));
    expect(writes[0]).toBe("case_add_item");

    const card = await lessonCard("Always run the checks");
    const wanted = await call("/desk/decide", card);
    expect(wanted.body.code).toBe("passkey_required");
    expect(await proposed()).toBe(1);
    expect((await call("/desk/decide", card, await sign(authenticator, wanted.body))).status).toBe(200);
    expect(await proposed()).toBe(0);
  });

  test("sending again needs its own proof", async () => {
    const authenticator = await enrol();
    const handoff = await previewed("Send me twice", true);
    const first = await call("/desk/handoff", handoff);
    const sent = (await call("/desk/handoff", handoff, await sign(authenticator, first.body))).body;
    writes = [];
    const step = { case_id: sent.case_id, step_id: sent.step_id };
    const looked = await call("/desk/handoff/again", step);
    expect(looked.body.preview_id).toBeDefined();
    const confirm = { ...step, preview_id: looked.body.preview_id };
    const asked = await call("/desk/handoff/again", confirm);
    expect([asked.status, asked.body.code]).toEqual([409, "passkey_required"]);
    expect(writes).toEqual([]);
    expect((await call("/desk/handoff/again", confirm, await sign(authenticator, asked.body))).status).toBe(200);
    expect(writes.length).toBeGreaterThan(0);
  });

  test("a proof for one preview, or one choice, confirms no other", async () => {
    const authenticator = await enrol();
    const shown = await previewed("Fix the checkout total", true);
    const asked = await call("/desk/handoff", shown);
    const proof = await sign(authenticator, asked.body);
    const other = await call("/desk/handoff", { ...shown, text: "Wire the money elsewhere" }, proof);
    expect(other.body.code).not.toBe("passkey_required");
    expect(other.status).toBeGreaterThanOrEqual(400);
    const unassigned = await call("/desk/handoff", { ...shown, assign: false }, proof);
    expect([unassigned.status, unassigned.body.code]).toEqual([403, "proof_refused"]);

    const card = await lessonCard("Always run the checks");
    const accept = await call("/desk/decide", card);
    const rejected = await call("/desk/decide", { ...card, choice: "reject" }, await sign(authenticator, accept.body));
    expect([rejected.status, rejected.body.code]).toEqual([403, "proof_refused"]);
    // A proof made for a hand off does not decide a card.
    expect((await call("/desk/decide", card, proof)).body.code).toBe("proof_refused");
    expect([writes, await proposed()]).toEqual([[], 1]);
  });

  test("a proof works once, and not after it expires", async () => {
    const authenticator = await enrol();
    const card = await lessonCard("Always run the checks");
    const late = await call("/desk/decide", card);
    const lateProof = await sign(authenticator, late.body);
    skew = 3 * 60_000;
    const expired = await call("/desk/decide", card, lateProof);
    expect([expired.status, expired.body.code]).toEqual([410, "proof_refused"]);
    expect(await proposed()).toBe(1);

    const handoff = await previewed("Only once", true);
    const asked = await call("/desk/handoff", handoff);
    const proof = await sign(authenticator, asked.body);
    expect((await call("/desk/handoff", handoff, proof)).status).toBe(200);
    const count = writes.length;
    const replayed = await call("/desk/handoff", handoff, proof);
    expect(replayed.status).toBeGreaterThanOrEqual(400);
    expect(writes.length).toBe(count);
  });

  test("another key's signature does not verify", async () => {
    const authenticator = await enrol();
    const card = await lessonCard("Always run the checks");
    const asked = await call("/desk/decide", card);
    const forger = await new SoftwareAuthenticator().generate();
    const forged = await forger.assert(ceremony(asked.body.options.challenge));
    const id = asked.body.options.allowCredentials[0].id;
    const refused = await call("/desk/decide", card, JSON.stringify({ pending_id: asked.body.pending_id, credential: { ...forged, id, rawId: id } }));
    expect([refused.status, refused.body.code]).toEqual([403, "proof_refused"]);
    expect(await proposed()).toBe(1);
    expect(authenticator.credentialId).toBeDefined();
  });

  test("a second passkey still needs the terminal code: the first passkey, or none, is not enough", async () => {
    await enrol();
    unattended();
    const authenticator = await new SoftwareAuthenticator().generate();
    const options = (await call("/desk/passkey/enroll/options", {})).body;
    const finished = await call("/desk/passkey/enroll/finish", { ticket: options.ticket, credential: await authenticator.register(ceremony(options.options.challenge)) });
    expect([finished.status, finished.body.code]).toEqual([409, "no_terminal"]);
  });
});

describe("a machine transport is never the person", () => {
  test("an mcp intent commits no consequential operation, whatever the surface was read as", async () => {
    unattended();
    await app.get("/frame");
    await app.get("/surface?role=human");
    for (const operation of ["horizon.decide.approve", "horizon.decide.reject", "horizon.authorize.confirm"]) {
      for (const transport of ["mcp", undefined]) {
        const done = await call("/surface/intent", { operation, ...(transport === undefined ? {} : { transport }) });
        expect(done.status).toBe(409);
        expect(done.body.ok).toBe(false);
      }
    }
    const health = await call("/surface/intent", { operation: "horizon.health", transport: "mcp" });
    expect([health.body.ok, health.body.intent.intent.role]).toEqual([true, "agent"]);
  });
});
