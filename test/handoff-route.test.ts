// What was confirmed is one record: who takes the step and which model. Confirming sends exactly that, a repeat of the
// same draft sends it again, and the way back to the case names the case.
import { agentAnswer, definitionFor, readRows } from "./workshop-reads.ts";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Access } from "../src/adapters/workshop.ts";
import { startDeskApp, type DeskApp } from "./support/desk-app.ts";
import { fakeCaseKeeper, type FakeKeeper } from "./support/fake-case-keeper.ts";

const CASE = "case_20261107T061312Z_820737";
let keeper: FakeKeeper;
let app: DeskApp;
let plan: string[] = [];
let advanceFails = false;
let finished = false;
const replies = new Map<string, unknown>();
const digestOf = (ids: string[]): string => `sha256:${ids.join(",")}`;
const resulting = (id: string): string[] => (plan.includes(id) ? plan : [...plan, id]);
const proposerOf = (r: Record<string, unknown>): string => String((r.on_behalf_of as { actor_id?: string } | undefined)?.actor_id ?? (r.actor as { actor_id?: string } | undefined)?.actor_id ?? "");
const planDigest = (r: Record<string, unknown>, id: string): string => digestOf([...resulting(id), `proposed_by:${proposerOf(r)}`]);
let model = "model-a";
let invoked: Record<string, any>[] = [];
let status: Record<string, unknown> = { state: "not-found" };
/** Which reads fail, the model in force, and what a fake Workbench does with a retry. */
let unreadable = false;
let missingFolder = false;
let refuseStart = false;
let dropAnswer = false;
let started: string[] = [];
const receipts = new Map<string, number>();
const reads = readRows(() => model, ["ws-1"]);
const workshop = (): Access => ({
  kind: "ready",
  client: {
    async invoke(capability, input) {
      if (unreadable && capability === "case.handoff.status") throw new Error("down");
      const told = agentAnswer(capability, input, model);
      if (told) { onAgentRead?.(); return told as never; }
      const asked = input as Record<string, any>;
      if (capability === "case.handoff.status") return { handoffs: (asked.handoffs as { caseId: string; planItemId: string }[]).map((h) => ({ ...h, link: "#handoffs/c/s", ...status })) } as never;
      invoked.push({ capability, ...asked });
      if (capability === "team.retry") {
        let attempt = receipts.get(asked.requestId);
        if (attempt === undefined) {
          attempt = Number(status.attempt) + 1;
          receipts.set(asked.requestId, attempt);
          if (refuseStart) status = { ...status, state: "failed", attempt, runId: undefined, reason: "The start was refused: the folder is gone." };
          else {
            started.push(`run-${attempt}`);
            status = { ...status, state: "working", attempt, runId: `run-${attempt}` };
          }
        }
        if (dropAnswer) throw new Error("The socket connection was closed unexpectedly.");
        return { attempt } as never;
      }
      return { assignmentId: asked.id } as never;
    },
    async readRows(name: string) {
      if (unreadable) throw new Error("down");
      return name === "workspaces" && missingFolder ? [] : reads(name);
    },
  },
});

/** Runs while the desk is looking again, between reading a preview and confirming it. */
let onAgentRead: (() => void) | undefined;
/** How far the desk's clock runs ahead. */
let skew = 0;
let deskOptions: Parameters<typeof startDeskApp>[0];

beforeAll(async () => {
  keeper = fakeCaseKeeper((r) => {
    switch (r.verb) {
      case "authority_approvals": return { json: { ok: true, approvals: [] } };
      case "approval_list": return { json: { approvals: [] } };
      case "case_list": return { json: { cases: [{ case_id: CASE, case_state: "active", summary: "Ship the checkout fix", created_at: "2026-11-07T06:13:12.793Z" }], unreadable: [] } };
      case "case_get_overview": return { json: { case_id: CASE, case_state: "active", template_ref: "t@1", digest: { ref: `case:${CASE}`, expected_digest: digestOf(plan) } } };
      case "case_add_item": {
        const item = r.item as { plan_item_id: string };
        if (r.dry_run === true) return { json: { ok: true, dry_run: true, outcome: "would_add", case_id: r.case_id, plan_item_id: item.plan_item_id, proposed_by: "operator_local", item, plan_precondition: { ref: `plan:${CASE}`, expected_digest: planDigest(r, item.plan_item_id) } } };
        const id = String(r.request_id);
        if (replies.has(id)) return { json: replies.get(id) };
        plan = resulting(item.plan_item_id);
        const reply = { ok: true, case_id: r.case_id, plan_item_id: item.plan_item_id, proposed_by: "operator_local" };
        replies.set(id, reply);
        return { json: reply };
      }
      case "case_advance": return advanceFails ? { json: { ok: false, error_class: "advance_failed", error: "the case keeper could not start it" } } : { json: { ok: true } };
      case "case_get_horizon": return { json: { case_id: CASE, case_state: "active", items: plan.map((id) => ({ plan_item_id: id, name: `Step ${id}`, item_kind: "human_task", execution: finished ? "completed" : "pending", settlement: "unsettled" })) } };
      default: return { json: { ok: false, error_class: "unscripted_verb" } };
    }
  });
  deskOptions = { now: () => new Date(Date.now() + skew), approvals: { socketPath: keeper.socketPath, service: { actor_id: "cognate-service", role: "service" }, operator: { actor_id: "actor:operator", role: "operator" }, timeoutMs: 1_500 }, workshop, workshopConfig: { expert_id: "builder", workspace_id: "ws-1", task_id: "t-1" } };
  app = await startDeskApp(deskOptions);
});
afterAll(async () => {
  await app.stop();
  keeper.stop();
});

async function preview(text: string) {
  plan = [];
  replies.clear();
  invoked = [];
  const { draftId } = await app.get("/desk/draft");
  const look = async (extra: Record<string, unknown> = {}) => (await (await app.post("/desk/handoff/preview", { draft_id: draftId, text, ...extra })).json()) as Record<string, any>;
  const body = await look();
  const confirm = async (seen: Record<string, any>, extra: Record<string, unknown> = {}) => {
    const reply = await app.post("/desk/handoff", { draft_id: draftId, text, plan_precondition: seen.preview.plan_precondition, assign: true, preview_id: seen.preview.preview_id, tab: "a-tab", ...extra });
    return { status: reply.status, body: (await reply.json()) as Record<string, any> };
  };
  return { body, look, confirm, send: () => confirm(body) };
}

test("two tabs: each confirmation gets exactly what its own preview showed, never the other's", async () => {
  model = "model-a";
  const { body: first, look, confirm } = await preview("Two tabs");
  model = "model-b";
  const second = await look({ tab: "other" });
  expect([first.preview.agent_choice.model, second.preview.agent_choice.model]).toEqual(["model-a", "model-b"]);
  // The first tab confirms what it saw. The model is now b, so nothing goes: it is not quietly sent with b.
  const stale = await confirm(first);
  expect(stale.status).toBe(409);
  expect(invoked).toEqual([]);
  model = "model-a";
  expect((await confirm(second)).status).toBe(409);
  expect((await confirm(first)).status).toBe(200);
  expect(invoked[0]!.expectedDefinition).toBe(definitionFor("model-a").digest);
  expect(new URL(invoked[0]!.origin.returnUrl).searchParams.get("case")).toBe(CASE);
});

test("a model changed between preview and confirm sends nothing", async () => {
  model = "model-a";
  const { send } = await preview("Model changes under me");
  model = "model-b";
  const sent = await send();
  expect(sent.status).toBe(409);
  expect(sent.body.outcome).toBe("preview_out_of_date");
  expect([plan, invoked]).toEqual([[], []]);
});

test("what could not be read cannot be confirmed: at preview, at confirm, both, and replayed", async () => {
  model = "model-a";
  unreadable = true;
  const { body, look, confirm } = await preview("Unreadable");
  expect(body.preview.preview_id).toBeUndefined();
  expect(body.preview.agent_unconfirmable).toContain("Workbench could not be read");
  // Unread at preview and at confirm, then replayed, then with Workbench back: never a way through.
  for (const readable of [false, false, true]) {
    unreadable = !readable;
    expect((await confirm(body)).status).toBe(409);
    expect((await confirm(body, { preview_id: "made-up" })).status).toBe(409);
  }
  // Unread only at preview.
  unreadable = false;
  expect((await confirm(body)).status).toBe(409);
  // Unread only at confirm.
  const good = await look();
  unreadable = true;
  const sent = await confirm(good);
  expect(sent.body.message).toContain("Workbench did not answer");
  unreadable = false;
  // A folder Workbench does not name is as unconfirmable as no answer.
  missingFolder = true;
  expect((await look()).preview.preview_id).toBeUndefined();
  missingFolder = false;
  expect([plan, invoked]).toEqual([[], []]);
});

test("the same confirmation after a failed start carries what was shown, so Workbench refuses a changed agent", async () => {
  model = "model-a";
  const { send } = await preview("Retry me");
  advanceFails = true;
  expect((await send()).body.outcome).toBe("not_started");
  advanceFails = false;
  model = "model-b";
  await send();
  expect(invoked[0]!.expectedDefinition).toBe(definitionFor("model-a").digest);
});

async function handedOff(text: string) {
  model = "model-a";
  const { send } = await preview(text);
  const sent = (await send()).body;
  const step = { case_id: sent.case_id, step_id: sent.step_id };
  const again = async (previewId?: string) => {
    const reply = await app.post("/desk/handoff/again", { ...step, tab: "a-tab", ...(previewId === undefined ? {} : { preview_id: previewId }) });
    return { status: reply.status, body: (await reply.json()) as Record<string, any> };
  };
  return { first: invoked[0]!, again };
}

test("a step that never arrived is sent again under the same identity, on the model shown", async () => {
  status = { state: "not-found" };
  const { first, again } = await handedOff("Send me twice");
  invoked = [];
  const looked = await again();
  expect(looked.body.message).toContain("never arrived");
  expect(looked.body.message).toContain("model-a");
  expect(invoked).toEqual([]);
  model = "model-b";
  expect((await again(looked.body.preview_id)).status).toBe(409);
  expect(invoked).toEqual([]);
  model = "model-a";
  expect((await again(looked.body.preview_id)).status).toBe(200);
  expect(invoked).toEqual([first]);
});

const ended = { state: "failed", retry: true, attempt: 1, model: "model-a", agent: "Builder", workspace: "web", reason: "The model did not answer.", definition: { ...definitionFor("model-a"), changed: false } };

test("each confirmed retry is its own attempt, and only a run made for it is reported", async () => {
  status = { state: "not-found" };
  const { again } = await handedOff("Refused starts");
  receipts.clear();
  status = { ...ended };
  invoked = [];
  started = [];
  refuseStart = true;
  const one = await again((await again()).body.preview_id);
  expect(one.body.message).toContain("could not: The start was refused");
  const two = await again((await again()).body.preview_id);
  expect(two.body.message).toContain("could not");
  refuseStart = false;
  const third = (await again()).body.preview_id;
  // A double click is one run.
  const both = await Promise.all([again(third), again(third)]);
  expect(both.map((r) => r.body.message)).toContain("A new run was started.");
  expect(started).toEqual(["run-4"]);
  expect(new Set(invoked.map((i) => i.requestId)).size).toBe(3);
});

test("a retry whose answer was lost is confirmed again and starts one run", async () => {
  status = { state: "not-found" };
  const { again } = await handedOff("Dropped answer");
  receipts.clear();
  status = { ...ended, runId: "run-1" };
  started = [];
  const looked = (await again()).body.preview_id;
  dropAnswer = true;
  const lost = await again(looked);
  expect(lost.body.message).toContain("not known whether");
  expect(lost.body.preview_id).toBe(looked);
  dropAnswer = false;
  expect((await again(looked)).body.message).toBe("A new run was started.");
  expect(started).toEqual(["run-2"]);
});

test("a run that changed since the person looked sends nothing", async () => {
  status = { state: "not-found" };
  const { again } = await handedOff("Changed since");
  status = { ...ended, runId: "run-1" };
  const looked = (await again()).body.preview_id;
  status = { ...ended, attempt: 2, runId: "run-2" };
  invoked = [];
  expect((await again(looked)).status).toBe(409);
  status = { state: "working", runId: "run-3" };
  expect((await again()).status).toBe(409);
  expect(invoked).toEqual([]);
  status = { state: "not-found" };
});

test("an answer lost, the desk restarted, and the same confirmation more than an hour later: the first outcome", async () => {
  status = { state: "not-found" };
  const { again } = await handedOff("Lost and late");
  receipts.clear();
  status = { ...ended, runId: "run-1" };
  started = [];
  invoked = [];
  const unconfirmed = (await again()).body.preview_id;
  skew = 2 * 60 * 60 * 1000;
  expect((await again(unconfirmed)).body.message).toContain("too old");
  const looked = (await again()).body.preview_id;
  dropAnswer = true;
  expect((await again(looked)).body.message).toContain("not known whether");
  dropAnswer = false;
  await app.stop();
  skew += 2 * 60 * 60 * 1000;
  app = await startDeskApp({ ...deskOptions, root: app.root });
  expect((await again(looked)).body.message).toBe("A new run was started.");
  expect(started).toEqual(["run-2"]);
  expect(new Set(invoked.map((i) => i.requestId)).size).toBe(1);
  skew = 0;
});

test("a hand off confirmed again hours later, after a restart, is the same hand off and not an expired preview", async () => {
  status = { state: "not-found" };
  model = "model-a";
  const { send } = await preview("Sent once");
  const first = (await send()).body;
  skew = 3 * 60 * 60 * 1000;
  await app.stop();
  app = await startDeskApp({ ...deskOptions, root: app.root });
  const again = await send();
  expect(again.body.message ?? "").not.toContain("too old");
  expect([again.status, again.body.step_id]).toEqual([200, first.step_id]);
  expect(new Set(invoked.map((i) => i.requestId)).size).toBe(1);
  skew = 0;
});

test("a preview that runs out while it is being checked sends nothing", async () => {
  status = { state: "not-found" };
  const { again } = await handedOff("Expires under the check");
  // The step never arrived, so it is sent again, and the desk asks about the agent once more before it claims the preview.
  receipts.clear();
  const looked = (await again()).body.preview_id;
  invoked = [];
  skew = 60 * 60 * 1000 - 2_000;
  onAgentRead = () => { skew = 60 * 60 * 1000 + 2_000; };
  const late = await again(looked);
  onAgentRead = undefined;
  expect([late.status, late.body.message]).toEqual([409, "This preview is too old: open it again. Nothing was sent."]);
  expect(invoked).toEqual([]);
  skew = 0;
});
