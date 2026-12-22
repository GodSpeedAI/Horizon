// What was confirmed is one record: who takes the step and which model. Confirming sends exactly that, a repeat of the
// same draft sends it again, and the way back to the case names the case.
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
const rows: Record<string, unknown[]> = {
  experts: [{ key: "current", value: { experts: { builder: { name: "Builder" } } } }],
  workspaces: [],
  workbench: [],
};
const workshop = (): Access => ({
  kind: "ready",
  client: {
    async invoke(_c, input) { invoked.push(input as Record<string, any>); return { assignmentId: (input as { id: string }).id }; },
    async readRows(name: string) { return name === "model-config" ? [{ key: "current", value: { providerId: "p", baseURL: "http://m", model } }] : rows[name] ?? []; },
  },
});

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
  app = await startDeskApp({ approvals: { socketPath: keeper.socketPath, service: { actor_id: "cognate-service", role: "service" }, operator: { actor_id: "actor:operator", role: "operator" }, timeoutMs: 1_500 }, workshop, workshopConfig: { expert_id: "builder", workspace_id: "ws-1", task_id: "t-1" } });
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
  const body = (await (await app.post("/desk/handoff/preview", { draft_id: draftId, text })).json()) as Record<string, any>;
  const send = async () => {
    const reply = await app.post("/desk/handoff", { draft_id: draftId, text, plan_precondition: body.preview.plan_precondition, assign: true });
    return { status: reply.status, body: (await reply.json()) as Record<string, any> };
  };
  return { body, send };
}

test("a model that changed after the preview sends nothing", async () => {
  model = "model-a";
  const { body, send } = await preview("Model changes under me");
  expect(body.preview.agent_choice.model).toBe("model-a");
  model = "model-b";
  const sent = await send();
  expect(sent.status).toBe(409);
  expect(sent.body.outcome).toBe("preview_out_of_date");
  expect(plan).toEqual([]);
  expect(invoked).toEqual([]);
});

test("confirming sends the confirmed model, and the way back names the case", async () => {
  model = "model-a";
  const { send } = await preview("Send what I saw");
  expect((await send()).status).toBe(200);
  expect(invoked[0]!.expectedRoute).toEqual({ providerId: "p", baseURL: "http://m", model: "model-a" });
  expect(new URL(invoked[0]!.origin.returnUrl).searchParams.get("case")).toBe(CASE);
});

test("the same draft sent again goes to the recorded model, not the one set now", async () => {
  model = "model-a";
  const { send } = await preview("Retry me");
  advanceFails = true;
  expect((await send()).body.outcome).toBe("not_started");
  advanceFails = false;
  model = "model-b";
  const again = await send();
  expect(again.status).toBe(200);
  expect(invoked[0]!.expectedRoute.model).toBe("model-a");
});
