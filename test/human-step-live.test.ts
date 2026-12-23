// A person's "done" on a human step, sent by Horizon's own case client to a real sea-forge-server: it counts only
// for the version of the case they looked at. Servers before 0.9.0 ignore the version and fail this test.
// Opt-in: SEA_FORGE_SERVER_BIN.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { caseDigest, caseSteps, humanTaskComplete, type CaseKeeper } from "../src/adapters/sea-forge-case.ts";
import { seaForgeCall } from "../src/adapters/sea-forge-wire.ts";

const BIN = process.env.SEA_FORGE_SERVER_BIN;
const cleanups: (() => unknown)[] = [];
afterAll(async () => { for (const undo of cleanups.reverse()) await undo(); });

const humanStep = (id: string) => ({
  plan_item_id: id, name: `sign off ${id}`, operations: [], entry_criteria: [], exit_criteria: [], item_kind: "human_task",
  settlement_criteria: { required_artifacts: [], required_declarations: [], require_approval: true },
  markers: { required: true }, max_instances: 1, depends_on: [],
});

(BIN ? test : test.skip)("a human step is only marked done on the version of the case the person saw", async () => {
  const root = mkdtempSync(join(tmpdir(), "hz-step-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const socketPath = join(root, "s.sock");
  const uid = process.getuid!();
  writeFileSync(join(root, "policy.yaml"), 'version: "0.1"\nrules:\n  - name: allow-human-task\n    verdict: allow\n    actor_role: operator\n    operation_kind: human_task_completion\n');
  writeFileSync(join(root, "server.yaml"), JSON.stringify({
    socket_path: socketPath, root,
    identity: { bindings: [{ uid, actor_id: "cognate-service", roles: ["service"] }, { uid: 4_294_967_000, actor_id: "operator", roles: ["operator"] }] },
    gateway: { uid, actor: "cognate-service", delegable_actors: ["operator"] },
  }));
  writeFileSync(join(root, "plan.json"), JSON.stringify({
    version: "0.2", plan_id: "plan_steps", case_id: "case_placeholder", run_id: "run_placeholder", intent_id: "int_steps",
    items: [humanStep("first"), humanStep("second")], template_ref: null, job_contract_ref: null,
  }));
  const log = join(root, "server.log");
  const server = Bun.spawn([BIN!], { env: { ...process.env, SEA_FORGE_ROOT: root, SEA_FORGE_SOCKET: socketPath }, stdout: "ignore", stderr: Bun.file(log) });
  cleanups.push(async () => { server.kill(); await server.exited; });
  for (let i = 0; i < 200 && !existsSync(socketPath); i++) await Bun.sleep(50);
  if (!existsSync(socketPath)) throw new Error(`sea-forge-server did not start: ${readFileSync(log, "utf8").slice(-600)}`);

  const service = { actor_id: "cognate-service", role: "service" }, operator = { actor_id: "operator", role: "operator" };
  const keeper: CaseKeeper = { socketPath, service, operator, timeoutMs: 20_000 };
  const submitted = await seaForgeCall(socketPath, { verb: "submit", plan: "plan.json", policy: "policy.yaml", entity: "operator", process: "test", timeout: 60, request_id: "submit-1", actor: service, on_behalf_of: operator }, 20_000) as { case_id?: string };
  if (!submitted.case_id) throw new Error(`submit: ${JSON.stringify(submitted)}`);
  const case_id = submitted.case_id;

  const look = async () => {
    const seen = await caseDigest(keeper, case_id);
    if (seen.kind !== "ok" || !seen.value.digest) throw new Error(JSON.stringify(seen));
    return { records: [seen.value.digest] };
  };
  const completions = () => readFileSync(join(root, "cases", case_id, "case-events.jsonl"), "utf8").split("\n").filter((line) => line.includes('"human_task_completed"')).length;
  const done = (item_id: string, request_id: string, preconditions: Awaited<ReturnType<typeof look>>) =>
    humanTaskComplete(keeper, { case_id, item_id, justification: "I checked it", request_id, preconditions });

  const seen = await look();
  expect((await done("first", "done-first", seen)).kind).toBe("ok");
  expect(completions()).toBe(1);
  // The case moved on since `seen`: the second step stays open, and the person is told to look again.
  const stale = await done("second", "done-second-old", seen);
  expect(stale.kind).toBe("stale");
  expect(completions()).toBe(1);
  const steps = await caseSteps(keeper, case_id);
  if (steps.kind !== "ok") throw new Error(JSON.stringify(steps));
  const standing = Object.fromEntries(steps.value.steps.map((step) => [step.plan_item_id, step.execution]));
  expect(standing.first).toBe("completed");
  expect(standing.second).toBe("active");
  // Having looked again it counts, and sending the same request once more does not count twice.
  const again = await look();
  expect((await done("second", "done-second", again)).kind).toBe("ok");
  expect((await done("second", "done-second", again)).kind).toBe("ok");
  expect(completions()).toBe(2);
}, 60_000);
