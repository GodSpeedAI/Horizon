/**
 * Hand off (stage 4): words become one step in a case, previewed first with a dry run, sent with the preview's plan digest and a
 * request number made from the draft. Run against a stand-in case keeper that replays a request number and refuses a changed plan.
 */
import { agentAnswer, readRows } from "./workshop-reads.ts";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createMemoryStore } from "@godspeedai/cognate-store-memory";
import type { Access } from "../src/adapters/workshop.ts";
import { currentDraft, handoffItem, mintTraceparent, nextDraft, saveDraft } from "../src/capabilities/handoff.ts";
import { frozenRefusal } from "../src/contracts/identity/enforcement.ts";
import { loadOperationManifest } from "../src/contracts/identity/manifest.ts";
import { startDeskApp, type DeskApp } from "./support/desk-app.ts";
import { fakeCaseKeeper, type FakeKeeper } from "./support/fake-case-keeper.ts";

const CASE = "case_20261107T061312Z_820737";
let keeper: FakeKeeper;
let app: DeskApp;
let plan: string[] = [];
const names = new Map<string, string>();
const replies = new Map<string, unknown>();
const adds: Record<string, unknown>[] = [];
const assignments = new Map<string, string>();
const invokeOptions: ({ readonly traceparent?: string } | undefined)[] = [];
let assignCalls = 0;
let connected = true;
let hangNextAdd = false;
let landsAnyway = false;
let advanceFails = false;
let changesMeanwhile = false;
let caseVersion = "";
const advances: Record<string, unknown>[] = [];

const digestOf = (ids: string[]): string => `sha256:${ids.join(",")}`;
const resulting = (id: string): string[] => (plan.includes(id) ? plan : [...plan, id]);
// Like the real case keeper: the step records who proposed it (the operator a write is made for, else the caller), and that is part of the digest.
const proposerOf = (r: Record<string, unknown>): string => String((r.on_behalf_of as { actor_id?: string } | undefined)?.actor_id ?? (r.actor as { actor_id?: string } | undefined)?.actor_id ?? "");
const planDigest = (r: Record<string, unknown>, id: string): string => digestOf([...resulting(id), `proposed_by:${proposerOf(r)}`]);

const workshop = (): Access =>
  connected
    ? {
        kind: "ready",
        client: {
    readRows: readRows(),
          async invoke(_capability, input, options) {
      const told = agentAnswer(_capability, input);
      if (told) return told as never;
            assignCalls += 1;
            invokeOptions.push(options);
            const i = input as { id: string; requestId: string };
            const known = assignments.get(i.id);
            if (known !== undefined && known !== i.requestId) throw new Error("Assignment identity already exists");
            assignments.set(i.id, i.requestId);
            return { assignmentId: i.id };
          },
        },
      }
    : { kind: "not_connected", why: "missing", words: "Agent work is not connected: there is no access key yet. Make one in the workshop settings." };

beforeAll(async () => {
  keeper = fakeCaseKeeper((r) => {
    switch (r.verb) {
      case "authority_approvals":
        return { json: { ok: true, approvals: [] } };
      case "approval_list":
        return { json: { approvals: [] } };
      case "case_list":
        return { json: { cases: [{ case_id: CASE, case_state: "active", summary: "Ship the checkout fix", created_at: "2026-11-07T06:13:12.793Z" }], unreadable: [] } };
      case "case_add_item": {
        const item = r.item as { plan_item_id: string; name: string };
        // Like the real case keeper: a step that is already in the plan cannot be added again, dry run or not.
        if (plan.includes(item.plan_item_id) && !replies.has(String(r.request_id))) return { json: { ok: false, error_class: "plan_schema_error", error: "plan item IDs must be unique and canonical" } };
        if (r.dry_run === true) return { json: { ok: true, dry_run: true, outcome: "would_add", case_id: r.case_id, plan_item_id: item.plan_item_id, proposed_by: "operator_local", item, plan_precondition: { ref: `plan:${CASE}`, expected_digest: planDigest(r, item.plan_item_id) } } };
        const requestId = String(r.request_id);
        if (replies.has(requestId)) return { json: replies.get(requestId) };
        if (hangNextAdd) {
          hangNextAdd = false;
          if (landsAnyway) {
            plan = resulting(item.plan_item_id);
            names.set(item.plan_item_id, item.name);
          }
          return { hang: true };
        }
        const pre = (r.preconditions as { records: { expected_digest: string }[] } | undefined)?.records[0];
        if (pre === undefined || pre.expected_digest !== planDigest(r, item.plan_item_id)) {
          // Like the real case keeper: a refusal is remembered under its request id and replayed.
          const stale = { outcome: "rejected_as_stale", code: "precondition_failed", changed_records: [{ ref: `plan:${CASE}`, expected_digest: pre?.expected_digest ?? "", current_digest: planDigest(r, item.plan_item_id) }] };
          replies.set(requestId, stale);
          return { json: stale };
        }
        plan = resulting(item.plan_item_id);
        names.set(item.plan_item_id, item.name);
        adds.push(r);
        const reply = { ok: true, case_id: r.case_id, plan_item_id: item.plan_item_id, proposed_by: "operator_local" };
        replies.set(requestId, reply);
        return { json: reply };
      }
      case "case_advance":
        advances.push(r);
        if (changesMeanwhile) caseVersion = "changed by someone else";
        return advanceFails ? { json: { ok: false, error_class: "advance_failed", error: "the case keeper could not start it" } } : { json: { ok: true } };
      case "case_get_overview":
        return { json: { case_id: CASE, case_state: "active", digest: { ref: `case:${CASE}`, expected_digest: digestOf([...plan, caseVersion]) } } };
      case "case_get_horizon":
        return { json: { case_id: CASE, case_state: "active", items: plan.map((id) => ({ plan_item_id: id, name: names.get(id) ?? `Step ${id}`, item_kind: "human_task", execution: "pending", settlement: "unsettled" })) } };
      default:
        return { json: { ok: false, error_class: "unscripted_verb" } };
    }
  });
  app = await startDeskApp({ approvals: { socketPath: keeper.socketPath, service: { actor_id: "cognate-service", role: "service" }, operator: { actor_id: "actor:operator", role: "operator" }, timeoutMs: 1_500 }, workshop });
});
afterAll(async () => {
  await app.stop();
  keeper.stop();
});

const reset = (): void => {
  plan = [];
  replies.clear();
  adds.length = 0;
  assignments.clear();
  assignCalls = 0;
  invokeOptions.length = 0;
  connected = true;
  names.clear();
  hangNextAdd = false;
  landsAnyway = false;
  advanceFails = false;
  changesMeanwhile = false;
  caseVersion = "";
  advances.length = 0;
};
const draft = async (): Promise<{ draftId: string; agent: { offered: boolean } }> => app.get("/desk/draft");
const preview = async (draftId: string, text: string) => {
  const response = await app.post("/desk/handoff/preview", { draft_id: draftId, text });
  return { status: response.status, body: (await response.json()) as Record<string, any> };
};
const send = async (body: Record<string, unknown>) => {
  const response = await app.post("/desk/handoff", body);
  return { status: response.status, body: (await response.json()) as Record<string, any> };
};

describe("Hand off", () => {
  test("a save that meets a sent draft's replacement does not bring the sent draft back", async () => {
    const store = createMemoryStore();
    const { draftId } = await currentDraft(store, "t", "o");
    let reads = 0;
    let next = "";
    const late = new Proxy(store, {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        if (key !== "getRecord") return typeof value === "function" ? value.bind(target) : value;
        return async (...args: Parameters<typeof store.getRecord>) => {
          // The draft is sent, and replaced, between the save's look at it and its write.
          if (++reads === 2) next = (await nextDraft(store, "t", "o", draftId)).draftId;
          return store.getRecord(...args);
        };
      },
    });
    expect(await saveDraft(late, "t", "o", { draftId, text: "late words", mode: "write" })).toBe(false);
    expect((await currentDraft(store, "t", "o")).draftId).toBe(next);
    expect(next).not.toBe(draftId);
  });

  test("the catalog row is lifted at the P3 maximum: it runs, is not enforced, and names what is still missing", () => {
    const manifest = loadOperationManifest();
    const row = manifest.manifest.live_enforcement.rows.find((r) => r.id === "handoff.send") as Record<string, unknown>;
    expect(row).toMatchObject({
      enforced_today: false,
      refused_today: false,
      missing: ["evidence_A3_UV", "pending_record"],
      required_stage: "Stage 3",
    });
    expect(row.target_effect).toBeUndefined();
    expect(row.refusal_reason).toBeUndefined();
    expect(row.refusal_audit).toBeUndefined();
    expect((row.enforced_by as string)).toContain("authority_sea_forge");
    expect((row.enforced_by as string)).toContain("durable_principal_binding");
    expect(frozenRefusal(manifest, "handoff.send")).toBeNull();
  });

  test("the preview names the step, the case and the check, and sends nothing", async () => {
    reset();
    const { draftId } = await draft();
    const p = await preview(draftId, "Fix the checkout total");
    expect(p.status).toBe(200);
    expect(p.body.preview).toMatchObject({ step_name: "Fix the checkout total", case_title: "Ship the checkout fix", case_id: CASE, agent: { offered: true } });
    expect(p.body.preview.check).toContain("fits");
    expect(adds).toHaveLength(0);
    expect(keeper.received.filter((r) => r.verb === "case_add_item").every((r) => r.dry_run === true)).toBe(true);
  });

  test("a send adds the step through the case keeper, starts it and gives it to an agent; no refusal is recorded", async () => {
    reset();
    const { draftId } = await draft();
    const p = await preview(draftId, "Fix the checkout total");
    const request = { draft_id: draftId, text: "Fix the checkout total", preview_id: p.body.preview.preview_id, plan_precondition: p.body.preview.plan_precondition, assign: true };
    // The handoff.send catalog gate is lifted (owner ruling 2026-12-11, Slice A): the row now
    // runs (`refused_today:false`) on the paired desk session cookie, pinned to the preview's
    // plan precondition. This app has no delegate configured, so the exploratory path runs.
    const before = (await app.refusals()).filter((r) => r.operation === "handoff.send").length;
    const sent = await send(request);
    expect(sent.status).toBe(200);
    expect(sent.body.ok).toBe(true);
    expect(sent.body.message).toContain("Handed off:");
    expect(sent.body.assigned).toEqual({ done: true, words: "Given to an agent." });
    // The draft's trace line crossed to the workshop and the trace-id part is on the answer
    // (SEA-Forge#142 S1): the exploratory call carries the same traceparent the draft holds.
    expect(sent.body.trace_id).toMatch(/^[0-9a-f]{32}$/);
    expect(invokeOptions[0]?.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    expect(invokeOptions[0]!.traceparent!.split("-")[1]).toBe(sent.body.trace_id);
    expect(sent.body.run_id).toBeUndefined();
    expect(plan).toHaveLength(1);
    expect(adds).toHaveLength(1);
    expect(advances).toHaveLength(1);
    expect(assignCalls).toBe(1);
    expect((await app.refusals()).filter((r) => r.operation === "handoff.send")).toHaveLength(before);
    // Trying again replays the keeper's reply for the same request id: still one step added,
    // and the retry response carries the SAME trace line as the first send (the sent draft's
    // trace stays addressable after rotation — SEA-Forge#142 R2).
    const retried = await send(request);
    expect(retried.status).toBe(200);
    expect(retried.body.trace_id).toBe(sent.body.trace_id);
    expect(adds).toHaveLength(1);
    expect(plan).toHaveLength(1);
    expect((await app.refusals()).filter((r) => r.operation === "handoff.send")).toHaveLength(before);
    // The desk row names the trace line the hand-off crossed with (SEA-Forge#142 R7).
    const row = ((await app.get("/desk/conversation")).rows as any[]).find((r) => r.kind === "handoff" && r.words === "Fix the checkout total");
    expect(row.refs).toMatchObject({ trace_id: sent.body.trace_id, case_id: CASE });
    // The sent draft is rotated, so the person starts fresh words.
    expect((await draft()).draftId).not.toBe(draftId);
  });

  test("a send leaves the preview's own checks in place", async () => {
    reset();
    const { draftId } = await draft();
    const p = await preview(draftId, "Fix the checkout total");
    // Input the person could not have meant is still refused as input, before any effect:
    // a missing plan precondition and a missing draft id never reach the case keeper.
    expect((await send({ draft_id: draftId, text: "Fix the checkout total" })).status).toBe(400);
    expect((await send({ draft_id: "not-a-uuid", text: "x", plan_precondition: p.body.preview.plan_precondition })).status).toBe(400);
    expect((await send({ draft_id: draftId, text: "   ", plan_precondition: p.body.preview.plan_precondition })).body.outcome).toBe("empty");
    // The staleness check the preview carries still runs, and still sends nothing.
    plan = ["someone_elses_step"];
    const stale = await send({ draft_id: draftId, text: "Fix the checkout total", plan_precondition: p.body.preview.plan_precondition, also_starts: ["a_different_set"] });
    expect(stale.status).toBe(409);
    expect(stale.body.outcome).toBe("preview_out_of_date");
    expect(adds).toHaveLength(0);
    expect(plan).toEqual(["someone_elses_step"]);
  });

  test("a plain send writes one step, one start and no assignment, and records no refusal", async () => {
    reset();
    const { draftId } = await draft();
    const p = await preview(draftId, "Fix the checkout total");
    const body = { draft_id: draftId, text: "Fix the checkout total", plan_precondition: p.body.preview.plan_precondition };
    const before = (await app.refusals()).filter((r) => r.operation === "handoff.send").length;
    const [a, b, c] = await Promise.all([send(body), send(body), send(body)]);
    expect([a, b, c].map((r) => [r.status, r.status === 200 ? "" : r.body.message])).toEqual([[200, ""], [200, ""], [200, ""]]);
    // Three attempts under one draft request id: the keeper applies the step once and replays
    // the rest, and no attempt appends a catalog refusal audit.
    expect((await app.refusals()).filter((r) => r.operation === "handoff.send")).toHaveLength(before);
    expect(adds).toHaveLength(1);
    expect(plan).toHaveLength(1);
    expect(advances.length).toBeGreaterThanOrEqual(1);
    expect(assignCalls).toBe(0);
  });

  test("the person's started step under Work shows the step that was sent", async () => {
    reset();
    const { draftId } = await draft();
    const p = await preview(draftId, "Fix the checkout total");
    const done = await send({ draft_id: draftId, text: "Fix the checkout total", plan_precondition: p.body.preview.plan_precondition });
    expect(done.status).toBe(200);
    expect(plan).toHaveLength(1);
    expect(done.body.step_id).toBe(plan[0]);
    const work = await app.get("/desk/work.json");
    expect(work.cases.items[0].waiting.map((w: any) => w.plan_item_id)).toEqual(plan);
  });

  test("a sent hand off asks the case keeper to start the case, while Start it under Work stays refused", async () => {
    reset();
    const { draftId } = await draft();
    const p = await preview(draftId, "Fix the checkout total");
    const done = await send({ draft_id: draftId, text: "Fix the checkout total", plan_precondition: p.body.preview.plan_precondition });
    expect(done.status).toBe(200);
    // The send itself starts the case through the keeper (case_advance), as it always has.
    expect(advances).toHaveLength(1);
    // Start it is still refused: run.start is a sibling row, untouched by this lift, and its
    // dispatcher's targets are not resolved at this freeze (R5-02).
    const start = await app.post("/desk/start", { case_id: CASE, also_starts: [...plan] });
    expect(start.status).toBe(403);
    expect(((await start.json()) as Record<string, any>).message).toContain("refused at this release");
    expect(advances).toHaveLength(1);
    expect((await app.refusals()).some((r) => r.operation === "run.start")).toBe(true);
  });

  test("a step that landed although its answer never came is finished by the same words, and does not block other words", async () => {
    reset();
    const { draftId } = await draft();
    const first = await preview(draftId, "Check the sign-in page");
    hangNextAdd = landsAnyway = true;
    const lost = await send({ draft_id: draftId, text: "Check the sign-in page", preview_id: first.body.preview.preview_id, plan_precondition: first.body.preview.plan_precondition, assign: true });
    expect(lost.status).toBe(502);
    expect(plan).toHaveLength(1);

    // Other words: a new step under a new draft, and the landed step is named among what else would start.
    const other = await preview(draftId, "Call the supplier");
    expect(other.status).toBe(200);
    expect(other.body.preview.draft_id).not.toBe(draftId);
    expect(other.body.preview.also_starts.map((o: any) => o.name)).toEqual(["Check the sign-in page"]);

    // The page that still shows the old draft changes nothing about the new one.
    const { draftId: current } = await draft();
    expect((await preview(draftId, "Order paper")).status).toBe(409);
    expect((await draft()).draftId).toBe(current);

    // Words that differ only after the part shown as the step's name are other words too.
    expect((await send({ draft_id: draftId, text: "Check the sign-in  page", plan_precondition: first.body.preview.plan_precondition })).status).toBe(409);
    expect(advances).toHaveLength(0);

    // The same words: the landed step is started and given to an agent, and nothing is added.
    const again = await preview(draftId, "Check the sign-in page");
    expect(again.body.preview).toMatchObject({ draft_id: draftId, step_id: plan[0], also_starts: [] });
    expect(again.body.preview.check).toContain("already in the case");
    // It is tied to the case as it was shown: a case that changed since is looked at again before anything starts.
    const elsewhere = await send({ draft_id: draftId, text: "Check the sign-in page", plan_precondition: { ref: `case:${CASE}`, expected_digest: "sha256:older" }, assign: true });
    expect([elsewhere.status, elsewhere.body.outcome]).toEqual([409, "preview_out_of_date"]);
    expect(advances).toHaveLength(0);
    const sent = await send({ draft_id: draftId, text: "Check the sign-in page", preview_id: again.body.preview.preview_id, plan_precondition: again.body.preview.plan_precondition, assign: true });
    expect(sent.status).toBe(200);
    expect(sent.body.assigned.done).toBe(true);
    expect(adds).toHaveLength(0);
    expect(plan).toHaveLength(1);
    expect(advances).toHaveLength(1);
  });

  test("a hand off whose start fails is retryable: same draft kept, nothing assigned, and the retry adds no second step", async () => {
    reset();
    const receivedBefore = keeper.received.length;
    advanceFails = true;
    const { draftId } = await draft();
    const p = await preview(draftId, "Fix the checkout total");
    const body = { draft_id: draftId, text: "Fix the checkout total", preview_id: p.body.preview.preview_id, plan_precondition: p.body.preview.plan_precondition, assign: true };
    const failed = await send(body);
    // The step was added but the case did not start: a typed, retryable refusal — not a
    // direction to Start it under Work, whose generic route still refuses (run.start).
    expect(failed.status).toBe(502);
    expect(failed.body).toMatchObject({ ok: false, outcome: "not_started", draft_id: draftId, assigned: null });
    expect(failed.body.started.ok).toBe(false);
    expect(failed.body.message).toContain("Press Confirm again");
    expect(failed.body.message).not.toContain("Start it under Work");
    expect(failed.body.step_id).toBe(plan[0]);
    expect(plan).toHaveLength(1);
    expect(adds).toHaveLength(1);
    expect(advances).toHaveLength(1);
    expect(assignCalls).toBe(0);
    // The draft is kept, so the person's Confirm can send the same hand off again.
    expect((await draft()).draftId).toBe(draftId);
    const rows = ((await app.get("/desk/conversation")).rows as any[]).filter((r) => r.kind === "handoff" && r.words === "Fix the checkout total");
    const partial = rows.at(-1);
    expect(partial.status).toBe("partial");
    expect(partial.refs).toMatchObject({ draft_id: draftId, step_id: plan[0] });
    expect(partial.stages.map((g: any) => [g.name, g.status])).toEqual([["Sent", "done"], ["Started", "refused"], ["Result seen", "unseen"]]);
    // The keeper recovers: the same send resumes — the step is already in the case, so it is
    // not asked for again, the case starts, and only now is the step given to the agent.
    advanceFails = false;
    const retried = await send(body);
    expect(retried.status).toBe(200);
    expect(retried.body.ok).toBe(true);
    expect(retried.body.message).toContain("It has started.");
    expect(retried.body.assigned).toEqual({ done: true, words: "Given to an agent." });
    expect(plan).toHaveLength(1);
    expect(adds).toHaveLength(1);
    const realAdds = keeper.received.slice(receivedBefore).filter((r) => r.verb === "case_add_item" && r.dry_run !== true);
    expect(realAdds).toHaveLength(1);
    expect(advances).toHaveLength(2);
    expect(assignCalls).toBe(1);
    // Only the completed retry rotates the draft.
    expect((await draft()).draftId).not.toBe(draftId);
  });

  test("a retry after a failed start looks again when the case changed since, and starts nothing until then", async () => {
    reset();
    advanceFails = true;
    const { draftId } = await draft();
    const p = await preview(draftId, "Fix the checkout total");
    const body = { draft_id: draftId, text: "Fix the checkout total", plan_precondition: p.body.preview.plan_precondition };
    expect((await send(body)).body.outcome).toBe("not_started");
    advanceFails = false;
    caseVersion = "changed"; // the same steps still wait, but the case is not as it was
    const stale = await send(body);
    expect([stale.status, stale.body.outcome]).toEqual([409, "preview_out_of_date"]);
    expect(advances).toHaveLength(1);
    const again = await preview(draftId, "Fix the checkout total");
    const sent = await send({ ...body, plan_precondition: again.body.preview.plan_precondition });
    expect(sent.status).toBe(200);
    expect(adds).toHaveLength(1);
    expect(advances).toHaveLength(2);
  });

  test("a change that arrives while the start fails is not taken for what the person saw", async () => {
    reset();
    advanceFails = true;
    changesMeanwhile = true;
    const { draftId } = await draft();
    const p = await preview(draftId, "Fix the checkout total");
    const body = { draft_id: draftId, text: "Fix the checkout total", plan_precondition: p.body.preview.plan_precondition };
    expect((await send(body)).body.outcome).toBe("not_started");
    advanceFails = false;
    expect((await send(body)).body.outcome).toBe("preview_out_of_date");
    expect(advances).toHaveLength(1);
  });

  test("two sends of one draft with different words at once: one is kept and the other is told to look again", async () => {
    reset();
    const { draftId } = await draft();
    const p = await preview(draftId, "Fix the checkout total");
    const pre = p.body.preview.plan_precondition;
    const sent = await Promise.all(["Fix the checkout total", "Call the supplier"].map((text) => send({ draft_id: draftId, text, plan_precondition: pre })));
    expect(sent.map((r) => r.status).sort()).toEqual([200, 409]);
    const kept = sent[0]!.status === 200 ? "Fix the checkout total" : "Call the supplier";
    expect((await send({ draft_id: draftId, text: kept, plan_precondition: pre })).status).toBe(200);
    expect(adds).toHaveLength(1);
  });

  test("a plain send does not depend on agent work being connected", async () => {
    reset();
    connected = false;
    const { draftId, agent } = await draft();
    expect(agent.offered).toBe(false);
    const p = await preview(draftId, "Fix it");
    expect(p.body.preview.agent.offered).toBe(false);
    expect(p.body.preview.agent.words).toContain("Not connected");
    // Asking for an agent is refused first, because there is no agent to give it to, and
    // nothing is added; the plain send needs no agent and now runs.
    const refused = await send({ draft_id: draftId, text: "Fix it", preview_id: p.body.preview.preview_id, plan_precondition: p.body.preview.plan_precondition, assign: true });
    expect(refused.status).toBe(409);
    expect(refused.body.outcome).toBe("not_connected");
    expect(adds).toHaveLength(0);
    expect(assignCalls).toBe(0);
    expect((await send({ draft_id: draftId, text: "Fix it", plan_precondition: p.body.preview.plan_precondition })).status).toBe(200);
    expect(adds).toHaveLength(1);
    expect(plan).toHaveLength(1);
  });

  test("bad input is refused in words before anything is sent", async () => {
    reset();
    const { draftId } = await draft();
    const before = keeper.received.filter((r) => r.verb === "case_add_item").length;
    expect((await preview(draftId, "   ")).body.outcome).toBe("empty");
    expect((await preview("not-a-uuid", "x")).status).toBe(400);
    expect((await preview(draftId, "x".repeat(2001))).body.outcome).toBe("too_long");
    expect((await send({ draft_id: draftId, text: "ok" })).status).toBe(400);
    expect(keeper.received.filter((r) => r.verb === "case_add_item")).toHaveLength(before);
  });
});

describe("the draft is kept", () => {
  const TRACEPARENT = /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/;
  test("a trace line is minted from crypto randomness, non-zero and fresh each time", () => {
    const minted = Array.from({ length: 20 }, () => mintTraceparent());
    for (const value of minted) expect(value).toMatch(TRACEPARENT);
    expect(new Set(minted).size).toBe(minted.length);
    // Injected bytes make the all-zero refusal testable: the next draw must replace it.
    const draws = [Buffer.alloc(16), Buffer.from("11".repeat(16), "hex"), Buffer.alloc(8), Buffer.from("22".repeat(8), "hex")];
    expect(mintTraceparent((() => draws.shift()!) as (size: number) => Buffer)).toBe(`00-${"11".repeat(16)}-${"22".repeat(8)}-01`);
  });
  test("a draft keeps its id and text, and only the sent draft starts a new one", async () => {
    const store = createMemoryStore();
    const a = await currentDraft(store, "t", "op");
    expect(await currentDraft(store, "t", "op")).toEqual(a);
    // The trace line is minted with the draft and kept on the row (SEA-Forge#142 R2).
    expect(a.traceparent).toMatch(TRACEPARENT);
    expect(await saveDraft(store, "t", "op", { draftId: a.draftId, text: "half written", mode: "handoff" })).toBe(true);
    const kept = await currentDraft(store, "t", "op");
    expect(kept).toEqual({ draftId: a.draftId, text: "half written", mode: "handoff", traceparent: a.traceparent });
    // Saving the same draft's text never re-mints its trace line: a retry reuses it.
    expect(await saveDraft(store, "t", "op", { draftId: a.draftId, text: "half written again", mode: "handoff" })).toBe(true);
    expect((await currentDraft(store, "t", "op")).traceparent).toBe(a.traceparent);
    expect(await saveDraft(store, "t", "op", { draftId: "some-other-draft", text: "x", mode: "write" })).toBe(false);
    const b = await nextDraft(store, "t", "op", a.draftId);
    expect(b.draftId).not.toBe(a.draftId);
    // A new draft is a new trace line.
    expect(b.traceparent).toMatch(TRACEPARENT);
    expect(b.traceparent).not.toBe(a.traceparent);
    expect((await nextDraft(store, "t", "op", a.draftId)).draftId).toBe(b.draftId);
    expect((await currentDraft(store, "t", "op")).traceparent).toBe(b.traceparent);
    expect(handoffItem(a.draftId, "do it")).toEqual(handoffItem(a.draftId, "do it"));
  });
});
