/**
 * SEA-Forge #226 Route A, L3 (Horizon): delegated handoff under the managed case identity.
 *
 * Fake seams only: the stateful fake keeper speaks `assignment_delegate_admit` /
 * `assignment_binding_get` over a socket, and the workshop fake records every
 * `session.caseAssignment.admit` invoke and every assigned start so a refusal can
 * prove nothing reached the workshop (not merely that words came back).
 */
import { agentAnswer, readRows } from "./workshop-reads.ts";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assign, assignmentApprovalOf, handOffDelegatedStep, verifyAssignmentBinding, type Access } from "../src/adapters/workshop.ts";
import {
  assignmentBindingGet,
  assignmentDelegateAdmit,
  type AssignmentBindingView,
  type AssignmentApproval,
  type CaseKeeper,
  type DelegateAdmissionView,
  type Outcome,
} from "../src/adapters/sea-forge-case.ts";
import { startFakeKeeper, type FakeKeeper } from "./support/fake-case-keeper-stateful.ts";
import { configFromDocument } from "../src/config/load.ts";
import { horizonDocument } from "./support/config.ts";
import { settlementEnvelope, assignmentPinnedRef } from "../src/ui/desk/settlement-surface.ts";
import { assignmentReferenceReader, keeperAssignmentReferenceReader } from "../src/adapters/sea-evidence-reader.ts";
import { resolveReference } from "../src/ui/desk/shared-surface.ts";
import { tidyRow } from "../src/ui/desk/conversation-model.ts";
import { readSurface } from "../src/ui/desk/shared-surface.ts";
import { startDeskApp, type DeskApp } from "./support/desk-app.ts";
import { fakeCaseKeeper, type FakeKeeper as ScriptedKeeper } from "./support/fake-case-keeper.ts";
import { createAssignmentBindingFake, type AssignmentBindingFake } from "./support/assignment-binding-fake.ts";

const CASE = "case_managed_1";
const STEP = "handoff_step1";
const EPISODE = `episode:${CASE}:${STEP}:1@sha256:${"cd".repeat(32)}`;
const ASSIGNMENT = `assign:${CASE}:${STEP}:1:1`;
const DIGEST = "e".repeat(64);
const DELEGATE = "wb-delegate-1";
const NOW = new Date("2026-12-11T12:00:00Z");
const farFuture = new Date(NOW.getTime() + 8 * 3600_000).toISOString();

const approval: AssignmentApproval = {
  domain_meaning: "The step's own words name the work.",
  context_refs: [],
  budget: [
    { currency: "time", limit: 14400, unit: "seconds" },
    { currency: "attention", limit: "unknown", unit: "operator_minutes" },
    { currency: "money", limit: 5, unit: "USD" },
    { currency: "risk", limit: "unknown", unit: "class" },
    { currency: "recovery", limit: 1, unit: "revert_steps" },
  ],
};

const keeperFor = (socketPath: string): CaseKeeper => ({
  socketPath,
  service: { actor_id: "cognate-service", role: "service" },
  operator: { actor_id: "actor:operator", role: "operator" },
  timeoutMs: 1_500,
});

let keeper: FakeKeeper;
beforeAll(() => {
  keeper = startFakeKeeper();
  keeper.addCase(CASE, "Managed case");
});
afterAll(() => keeper.close());

const admitRequest = (over: Record<string, unknown> = {}) => ({
  case_id: CASE,
  episode_ref: { case_id: CASE, plan_item_id: STEP, n: 1, kind: "evaluated" as const },
  assignment_id: ASSIGNMENT,
  assignment: approval,
  instruction: "Fix the checkout total",
  delegate_principal: DELEGATE,
  request_id: "req-admit-1",
  ...over,
});

describe("#226 keeper client: record-only admission and the joined binding read", () => {
  test("admit records a binding the read then serves, with four distinct identities", async () => {
    const k = keeperFor(keeper.socketPath);
    const admitted = await assignmentDelegateAdmit(k, admitRequest());
    expect(admitted.kind).toBe("ok");
    if (admitted.kind !== "ok") return;
    expect(admitted.value).toMatchObject({
      outcome: "admitted",
      case_id: CASE,
      assignment_id: ASSIGNMENT,
      reused: false,
    });
    expect(admitted.value.episode_ref).toMatch(/^episode:[^:@\s]+:[^:@\s]+:1@sha256:[0-9a-f]{64}$/);
    expect(admitted.value.binding_digest).toMatch(/^[0-9a-f]{64}$/);
    expect(admitted.value.link_id).toBeTruthy();

    const read = await assignmentBindingGet(k, CASE, ASSIGNMENT);
    expect(read.kind).toBe("ok");
    if (read.kind !== "ok") return;
    const binding = read.value.binding;
    expect(read.value.case_id).toBe(CASE);
    expect(binding.binding_digest).toBe(admitted.value.binding_digest);
    expect(binding.assignment).toMatchObject({
      assignment_id: ASSIGNMENT,
      case_id: CASE,
      step_id: STEP,
      episode_ref: admitted.value.episode_ref,
    });
    expect(binding.assignment.brief.instruction).toBe("Fix the checkout total");
    expect(binding.episode_kind).toBe("evaluated");
    expect(binding.link).toMatchObject({ link_id: admitted.value.link_id, delegate: DELEGATE });
    expect(binding.link!.expires_at > NOW.toISOString()).toBe(true);
    // The SEA run identity is its own fact, never the assignment id.
    expect(binding.run_id).not.toBe(ASSIGNMENT);
  });

  test("binding read presents the delegator: a service-only read is refused, the operator read succeeds", async () => {
    const k = keeperFor(keeper.socketPath);
    const admitted = await assignmentDelegateAdmit(k, admitRequest({ request_id: "req-binding-read-1" }));
    expect(admitted.kind).toBe("ok");

    // SEA serves `assignment_binding_get` only to the link's delegate or delegator (the
    // effective actor, `on_behalf_of` resolved), so the service identity alone is hidden.
    const serviceOnly: CaseKeeper = { socketPath: keeper.socketPath, service: { actor_id: "cognate-service", role: "service" }, timeoutMs: 1_500 };
    const hidden = await assignmentBindingGet(serviceOnly, CASE, ASSIGNMENT);
    expect(hidden.kind).toBe("refused");

    const read = await assignmentBindingGet(k, CASE, ASSIGNMENT);
    expect(read.kind).toBe("ok");
    const reads = keeper.verbs.filter((v) => v.verb === "assignment_binding_get");
    expect(reads.at(-2)).not.toHaveProperty("on_behalf_of");
    expect(reads.at(-1)).toMatchObject({ on_behalf_of: { actor_id: "actor:operator", role: "operator" } });
  });

  test("re-admission with the identical approval reuses the binding; a changed one is refused", async () => {
    const k = keeperFor(keeper.socketPath);
    // Self-contained: running this test alone (name filter) must not depend on the first-admission test.
    const first = await assignmentDelegateAdmit(k, admitRequest({ request_id: "req-readmit-1" }));
    expect(first.kind).toBe("ok");
    const again = await assignmentDelegateAdmit(k, admitRequest({ request_id: "req-admit-2" }));
    expect(again.kind).toBe("ok");
    if (again.kind === "ok") expect(again.value.reused).toBe(true);

    const changed = await assignmentDelegateAdmit(
      k,
      admitRequest({ request_id: "req-admit-3", assignment: { ...approval, domain_meaning: "Something else." } }),
    );
    expect(changed.kind).toBe("refused");
    if (changed.kind === "refused") expect(changed.error_class).toContain("ASSIGNMENT_APPROVAL_MISMATCH");
  });

  test("the fake keeper records both verbs on its verb log", async () => {
    // Self-contained: admit and read here so a name-filtered run still records both verbs.
    const k = keeperFor(keeper.socketPath);
    expect((await assignmentDelegateAdmit(k, admitRequest({ request_id: "req-verbs-1" }))).kind).toBe("ok");
    expect((await assignmentBindingGet(k, CASE, ASSIGNMENT)).kind).toBe("ok");
    expect(keeper.verbs.some((v) => v.verb === "assignment_delegate_admit")).toBe(true);
    expect(keeper.verbs.some((v) => v.verb === "assignment_binding_get")).toBe(true);
  });
});

// ---- the desk evaluated path, driven through injected seams ----

function bindingView(over: {
  case_id?: string;
  assignment_id?: string;
  episode_ref?: string;
  instruction?: string;
  delegate?: string;
  expires_at?: string;
  episode_kind?: string;
  digest?: string;
} = {}): AssignmentBindingView {
  const assignmentId = over.assignment_id ?? ASSIGNMENT;
  const parts = assignmentId.split(":");
  return {
    case_id: over.case_id ?? CASE,
    binding: {
      version: 1,
      assignment: {
        assignment_id: assignmentId,
        case_id: parts[1] ?? CASE,
        step_id: parts[2] ?? STEP,
        n: Number(parts[3] ?? 1),
        k: Number(parts[4] ?? 1),
        episode_ref: over.episode_ref ?? EPISODE,
        brief: {
          instruction: over.instruction ?? "Fix the checkout total",
          adoptable_problem: "Why the total is wrong.",
          domain_meaning: approval.domain_meaning,
          context_refs: [],
        },
        budget: approval.budget,
        issued_at: NOW.toISOString(),
      },
      link_id: "link-1",
      run_id: "sea-run-1",
      world_ref: `world:horizon@sha256:${"a".repeat(64)}`,
      episode_kind: over.episode_kind ?? "evaluated",
      binding_digest: over.digest ?? DIGEST,
      recorded_at: NOW.toISOString(),
      link: {
        link_id: "link-1",
        case_id: over.case_id ?? CASE,
        episode_ref: over.episode_ref ?? EPISODE,
        assignment_id: assignmentId,
        delegator: "actor:operator",
        delegate: over.delegate ?? DELEGATE,
        issued_at: NOW.toISOString(),
        expires_at: over.expires_at ?? farFuture,
      },
      run: { run_id: "sea-run-1", case_id: CASE, episode_ref: over.episode_ref ?? EPISODE, verb: "assignment_delegate_admit", link_id: "link-1" },
    },
  } as AssignmentBindingView;
}

function admissionView(binding: AssignmentBindingView): DelegateAdmissionView {
  return {
    outcome: "admitted",
    case_id: CASE,
    assignment_id: ASSIGNMENT,
    episode_ref: EPISODE,
    binding: binding.binding,
    link_id: "link-1",
    run_id: "sea-run-1",
    binding_digest: DIGEST,
    reused: false,
  };
}

/** A workshop fake that records every call, so refusals prove nothing was invoked. */
function recordingWorkshop() {
  const invokes: { capability: string; input: Record<string, unknown>; traceparent?: string }[] = [];
  const starts: Record<string, unknown>[] = [];
  const access: Access = {
    kind: "ready",
    client: {
      readRows: readRows(),
      async invoke(capability, input, options) {
      const told = agentAnswer(capability, input);
      if (told) return told as never;
        invokes.push({ capability, input: input as Record<string, unknown>, ...(options?.traceparent === undefined ? {} : { traceparent: options.traceparent }) });
        return { sessionId: "session-1", assignmentId: ASSIGNMENT, alreadyAdmitted: false };
      },
      async startAssignedRun(request) {
        starts.push(request as unknown as Record<string, unknown>);
        return { runId: "wb-run-1" } as never;
      },
    },
  };
  return { access, invokes, starts };
}

const delegatedInput = {
  caseId: CASE,
  planItemId: STEP,
  instruction: "Fix the checkout total",
  assignment: approval,
  delegatePrincipal: DELEGATE,
  delegateSessionId: "session-1",
  requestId: "req-desk-1",
};

function depsFor(binding: AssignmentBindingView, workshop: ReturnType<typeof recordingWorkshop>, admitOverride?: () => Promise<Outcome<DelegateAdmissionView>>) {
  return {
    access: workshop.access,
    now: () => NOW,
    admit: admitOverride ?? (async (): Promise<Outcome<DelegateAdmissionView>> => ({ kind: "ok", value: admissionView(binding) })),
    readBinding: async (): Promise<Outcome<AssignmentBindingView>> => ({ kind: "ok", value: binding }),
  };
}

describe("#226 desk evaluated path: admit -> verify -> workshop admit -> assigned start", () => {
  test("no answer after the start was asked for is not a refusal: it is not known yet", async () => {
    for (const [hang, stage] of [["start", "start"], ["admit", "workshop-admit"]] as const) {
      const w = recordingWorkshop();
      const client = (w.access as Extract<Access, { kind: "ready" }>).client;
      const silent = async () => { throw new Error("__slow__"); };
      if (hang === "start") client.startAssignedRun = silent;
      else client.invoke = silent;
      const result = await handOffDelegatedStep(depsFor(bindingView(), w), delegatedInput);
      expect(result).toMatchObject({ kind: "unknown", stage });
    }
  });

  test("happy path starts the assigned run and returns four distinct evidence identities", async () => {
    const w = recordingWorkshop();
    const result = await handOffDelegatedStep(depsFor(bindingView(), w), delegatedInput);
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.value).toMatchObject({
      caseAssignmentId: ASSIGNMENT,
      episodeRef: EPISODE,
      linkId: "link-1",
      bindingDigest: DIGEST,
      caseStepCorrelation: `assign:${CASE}:${STEP}`,
    });
    // Workshop admit happened exactly once, presenting only the ref + session addressing.
    expect(w.invokes).toHaveLength(1);
    expect(w.invokes[0]!.capability).toBe("session.caseAssignment.admit");
    expect(w.invokes[0]!.input).toEqual({
      assignmentRef: { caseId: CASE, assignmentId: ASSIGNMENT, episodeRef: EPISODE, linkId: "link-1" },
      sessionId: "session-1",
    });
    // Then the assigned start, as the configured agent-kind delegate, once for this assignment.
    expect(w.starts).toHaveLength(1);
    expect(w.starts[0]).toMatchObject({
      caller: { actor: { id: DELEGATE, kind: "agent" }, tenant: "local" },
      assignmentRef: { caseId: CASE, assignmentId: ASSIGNMENT, episodeRef: EPISODE, linkId: "link-1" },
      idempotencyKey: ASSIGNMENT,
    });
    // No expert.converse on the evaluated path.
    expect(w.invokes.some((i) => i.capability === "expert.converse")).toBe(false);
  });

  test("an expired binding (inside the 300s margin) refuses before any workshop invoke", async () => {
    const w = recordingWorkshop();
    const soon = new Date(NOW.getTime() + 60_000).toISOString();
    const result = await handOffDelegatedStep(depsFor(bindingView({ expires_at: soon }), w), delegatedInput);
    expect(result.kind).toBe("refused");
    if (result.kind === "refused") {
      expect(result.stage).toBe("verify");
      expect(result.code).toBe("binding_expired");
      expect(result.words).toContain("check");
    }
    expect(w.invokes).toEqual([]);
    expect(w.starts).toEqual([]);
  });

  test("a tampered binding (mutated between admit and read) refuses before any workshop invoke", async () => {
    const w = recordingWorkshop();
    const admitted = bindingView();
    const tampered = bindingView({ episode_ref: `episode:${CASE}:other_step:1@sha256:${"cd".repeat(32)}` });
    const result = await handOffDelegatedStep(
      { ...depsFor(admitted, w), readBinding: async () => ({ kind: "ok", value: tampered }) },
      delegatedInput,
    );
    expect(result.kind).toBe("refused");
    if (result.kind === "refused") {
      expect(result.stage).toBe("verify");
      expect(result.code).toBe("episode_mismatch");
    }
    expect(w.invokes).toEqual([]);
    expect(w.starts).toEqual([]);
  });

  test("case, scope and delegate mismatches each refuse before any workshop invoke", async () => {
    const cases: { name: string; binding: AssignmentBindingView; code: string }[] = [
      { name: "case mismatch", binding: bindingView({ case_id: "case_other" }), code: "binding_case_mismatch" },
      { name: "episode mismatch", binding: bindingView({ episode_ref: `episode:${CASE}:${STEP}:2@sha256:${"cd".repeat(32)}` }), code: "episode_mismatch" },
      { name: "delegate mismatch", binding: bindingView({ delegate: "wb-delegate-2" }), code: "delegate_mismatch" },
      { name: "kind mismatch", binding: bindingView({ episode_kind: "exploratory" }), code: "episode_kind_mismatch" },
      { name: "instruction mismatch", binding: bindingView({ instruction: "Do something else" }), code: "instruction_mismatch" },
      { name: "assignment scope mismatch", binding: bindingView({ assignment_id: `assign:${CASE}:other_step:1:1` }), code: "assignment_scope_mismatch" },
    ];
    for (const c of cases) {
      const w = recordingWorkshop();
      // Admission returns the correct binding; the read comes back tampered/out-of-scope.
      const result = await handOffDelegatedStep({ ...depsFor(bindingView(), w), readBinding: async () => ({ kind: "ok", value: c.binding }) }, delegatedInput);
      expect(result.kind, c.name).toBe("refused");
      if (result.kind === "refused") expect(result.code, c.name).toBe(c.code);
      expect(w.invokes, c.name).toEqual([]);
      expect(w.starts, c.name).toEqual([]);
    }
  });

  test("an admit refusal (SEA mismatch) refuses at the admission stage and never reaches the workshop", async () => {
    const w = recordingWorkshop();
    const refused: Outcome<DelegateAdmissionView> = {
      kind: "refused",
      error_class: "ASSIGNMENT_APPROVAL_MISMATCH",
      words: "The case keeper refused this. Nothing was changed.",
      details: "ASSIGNMENT_APPROVAL_MISMATCH: the re-admission's approval differs",
      reason: "the re-admission's approval differs",
    };
    const result = await handOffDelegatedStep(depsFor(bindingView(), w, async () => refused), delegatedInput);
    expect(result.kind).toBe("refused");
    if (result.kind === "refused") {
      expect(result.stage).toBe("admit");
      expect(result.words).toContain("admission");
    }
    expect(w.invokes).toEqual([]);
    expect(w.starts).toEqual([]);
  });

  test("verifyAssignmentBinding is the pure checklist the orchestration runs", () => {
    const expected = {
      caseId: CASE,
      planItemId: STEP,
      assignmentId: ASSIGNMENT,
      episodeRef: EPISODE,
      kind: "evaluated" as const,
      delegatePrincipal: DELEGATE,
      instruction: "Fix the checkout total",
      now: NOW,
    };
    expect(verifyAssignmentBinding(bindingView(), expected).kind).toBe("ok");
    expect(verifyAssignmentBinding(bindingView({ expires_at: NOW.toISOString() }), expected)).toMatchObject({ kind: "refused", code: "binding_expired" });
  });
});

describe("#142 S1 trace correlation: a bad or missing traceparent is never fabricated", () => {
  test("assign() sends no traceparent option when the value is absent or malformed", async () => {
    const options: ({ readonly traceparent?: string } | undefined)[] = [];
    const access: Access = {
      kind: "ready",
      client: {
        async invoke(_capability, _input, opts) {
          options.push(opts);
          return {};
        },
      },
    };
    const base = { caseId: CASE, stepId: STEP, expertId: "builder", workspaceId: "ws", message: "Do it." };
    expect((await assign(access, base)).kind).toBe("ok");
    expect((await assign(access, { ...base, traceparent: "not-a-traceparent" })).kind).toBe("ok");
    expect((await assign(access, { ...base, traceparent: "" })).kind).toBe("ok");
    expect(options).toEqual([undefined, undefined, undefined]);
  });

  test("the evaluated path adds no traceparent field when the value is absent or malformed", async () => {
    for (const traceparent of [undefined, "malformed", ""]) {
      const w = recordingWorkshop();
      expect((await handOffDelegatedStep(depsFor(bindingView(), w), { ...delegatedInput, ...(traceparent === undefined ? {} : { traceparent }) })).kind).toBe("ok");
      expect(w.invokes[0]!.traceparent, String(traceparent)).toBeUndefined();
      expect("traceparent" in w.starts[0]!, String(traceparent)).toBe(false);
    }
  });
});

describe("#226 evidence: assignment pinned ref resolves through the binding read, never run_get", () => {
  const decision = {
    decision_id: "d1",
    outcome: "accepted",
    reasons: [],
    task: { owner: "cognate-workbench", kind: "task", identity: "task:t1", revision: "r1" },
    contract: { owner: "cognate-workbench", kind: "contract", identity: "c1", revision: "r2" },
    criterion: { owner: "cognate-workbench", kind: "criterion", identity: "crit:c1", revision: "r1" },
    attempt_id: "attempt-1",
    measured_material: { identity: "material:m1", revision: "r1" },
    observation: { owner: "realitytrace", kind: "observation", identity: "obs:1", revision: "r1" },
    operation_receipts: [],
  };

  test("the envelope mints an assignment ref only from a verified binding digest, owner sea-forge", () => {
    const ref = assignmentPinnedRef({ assignmentId: ASSIGNMENT, bindingDigest: DIGEST });
    expect(ref).toMatchObject({
      namespace: "cognate-workbench",
      materialKind: "assignment",
      materialId: ASSIGNMENT,
      selector: { mode: "pinned", revision: DIGEST },
    });
    expect(assignmentPinnedRef({ assignmentId: ASSIGNMENT, bindingDigest: undefined })).toBeUndefined();
    expect(assignmentPinnedRef({ assignmentId: ASSIGNMENT, bindingDigest: "not-hex" })).toBeUndefined();

    const envelope = settlementEnvelope({ runId: "run-1", decision, assignment: { assignment_id: ASSIGNMENT, binding_digest: DIGEST, episode_ref: EPISODE } });
    expect(readSurface(envelope).status).toBe("ok");
    const assignmentRef = envelope.references.find((r) => r.materialKind === "assignment");
    expect(assignmentRef).toBeDefined();
    const kv = Object.fromEntries(envelope.blocks.flatMap((b) => (b.kind === "keyValues" ? b.entries.map((e) => [e.key, e.value] as const) : [])));
    // Four identities stay lexically distinct keys.
    expect(kv.caseAssignment).toBe(ASSIGNMENT);
    expect(kv.episode).toBe(EPISODE);
  });

  test("the assignment ref resolves via the binding read; a wrong digest or identity is unavailable", async () => {
    const reader = assignmentReferenceReader(async () => bindingView());
    const ref = assignmentPinnedRef({ assignmentId: ASSIGNMENT, bindingDigest: DIGEST })!;
    const resolved = await resolveReference(ref, reader);
    expect(resolved).toMatchObject({
      status: "resolved",
      revision: DIGEST,
      value: { owner: "sea-forge", kind: "case_assignment", identity: ASSIGNMENT, revision: DIGEST },
    });
    const wrong = { ...ref, selector: { mode: "pinned", revision: "f".repeat(64) } as const };
    expect(await resolveReference(wrong, reader)).toMatchObject({ status: "unavailable" });
  });

  test("the keeper-backed assignment reader reads the binding the fake keeper admitted", async () => {
    // Self-contained: admit the prerequisite binding here so a name-filtered run does not
    // depend on the keeper-client describe having admitted it first.
    expect((await assignmentDelegateAdmit(keeperFor(keeper.socketPath), admitRequest({ request_id: "req-reader-1" }))).kind).toBe("ok");
    const reader = keeperAssignmentReferenceReader(keeperFor(keeper.socketPath), CASE, ASSIGNMENT);
    const binding = await assignmentBindingGet(keeperFor(keeper.socketPath), CASE, ASSIGNMENT);
    expect(binding.kind).toBe("ok");
    if (binding.kind !== "ok") return;
    const ref = assignmentPinnedRef({ assignmentId: ASSIGNMENT, bindingDigest: binding.value.binding.binding_digest })!;
    expect(await resolveReference(ref, reader)).toMatchObject({ status: "resolved", revision: binding.value.binding.binding_digest });
  });

  test("desk rows keep sea_assignment_id / episode_ref / link_id beside the step correlation", () => {
    const row = tidyRow({
      row_id: "row-1",
      at: NOW.toISOString(),
      source: "you",
      kind: "handoff",
      words: "Fix it",
      outcome: "done",
      status: "done",
      refs: {
        case_id: CASE,
        step_id: STEP,
        sea_assignment_id: ASSIGNMENT,
        episode_ref: EPISODE,
        link_id: "link-1",
      },
    });
    expect(row.refs).toMatchObject({ sea_assignment_id: ASSIGNMENT, episode_ref: EPISODE, link_id: "link-1", case_id: CASE, step_id: STEP });
    expect(new Set([row.refs.sea_assignment_id, row.refs.episode_ref, row.refs.link_id]).size).toBe(3);
  });
});

describe("#226 exploratory path is byte-unchanged", () => {
  test("assign() with no caseContext sends exactly today's expert.converse shape", async () => {
    const calls: Record<string, unknown>[] = [];
    const access: Access = {
      kind: "ready",
      client: {
        async invoke(capability, input) {
          calls.push({ capability, ...(input as Record<string, unknown>) });
          return {};
        },
      },
    };
    const result = await assign(access, { caseId: CASE, stepId: STEP, expertId: "builder", workspaceId: "ws", message: "Do it." });
    expect(result.kind).toBe("ok");
    expect(calls).toEqual([
      {
        capability: "expert.converse",
        id: `assign:${CASE}:${STEP}`,
        requestId: `assign:${CASE}:${STEP}`,
        expertId: "builder",
        workspaceId: "ws",
        message: "Do it.",
      },
    ]);
  });
});

describe("#226 config: the delegate credential and approval are configured, never self-issued", () => {
  const doc = () => {
    const base = horizonDocument({ storePath: "/tmp/h.sqlite", secretPath: "/tmp/h.secret" }) as Record<string, unknown>;
    return {
      ...base,
      workshop: {
        url: "http://127.0.0.1:4310",
        key_path: "/tmp/workbench.key",
        expert_id: "builder",
        workspace_id: "ws-1",
        delegate_principal: DELEGATE,
        delegate_session_id: "session-1",
        delegate_task_id: "task-1",
        delegate_key_path: "/tmp/workbench-delegate.key",
        assignment_domain_meaning: "The step's own words name the work.",
        assignment_budget: approval.budget as unknown,
      },
    };
  };

  test("delegate fields load", () => {
    const config = configFromDocument(doc());
    expect(config.workshop).toMatchObject({
      delegate_principal: DELEGATE,
      delegate_session_id: "session-1",
      delegate_task_id: "task-1",
      delegate_key_path: "/tmp/workbench-delegate.key",
      assignment_domain_meaning: "The step's own words name the work.",
    });
    expect(config.workshop?.assignment_budget as unknown).toEqual(approval.budget);
  });

  test("a delegate principal outside provisionable actorId form is a config error", () => {
    const bad = doc();
    (bad.workshop as Record<string, unknown>).delegate_principal = "agent:http://127.0.0.1:8099/agent";
    expect(() => configFromDocument(bad)).toThrow(/delegate_principal/);
  });

  test("a non-USD money unit is preserved, not replaced by the default", () => {
    const eur = doc();
    (eur.workshop as Record<string, unknown>).assignment_budget = (approval.budget as unknown[]).map((entry) =>
      (entry as { currency: string }).currency === "money" ? { ...(entry as Record<string, unknown>), unit: "EUR" } : entry,
    );
    const config = configFromDocument(eur);
    expect(config.workshop?.assignment_budget?.find((entry) => entry.currency === "money")?.unit).toBe("EUR");
    expect(assignmentApprovalOf(config.workshop)?.budget.find((entry) => entry.currency === "money")?.unit).toBe("EUR");
  });

  test("a budget that is not exactly the five currencies is a config error", () => {
    const bad = doc();
    (bad.workshop as Record<string, unknown>).assignment_budget = approval.budget.slice(0, 4);
    expect(() => configFromDocument(bad)).toThrow(/assignment_budget/);
  });
});

let caseKind = "fde.field_case@1";
describe("#226 desk preview: the approval an agent hand-off would be admitted under is operator-visible", () => {
  let scripted: ScriptedKeeper;
  let app: DeskApp;
  const w = recordingWorkshop();

  beforeAll(async () => {
    scripted = fakeCaseKeeper((r) => {
      switch (r.verb) {
        case "authority_approvals":
          return { json: { ok: true, approvals: [] } };
        case "approval_list":
          return { json: { approvals: [] } };
        case "case_list":
          return { json: { cases: [{ case_id: CASE, case_state: "active", summary: "Ship the checkout fix", created_at: "2026-11-07T06:13:12.793Z" }], unreadable: [] } };
        case "case_get_overview":
          return { json: { case_id: CASE, case_state: "active", template_ref: caseKind } };
        case "case_get_horizon":
          return { json: { case_id: CASE, case_state: "active", items: [] } };
        case "case_entry_options":
          return { json: { templates: [{ template_ref: "tpl@1", description: "x", parameters: {} }] } };
        case "case_add_item": {
          const item = r.item as { plan_item_id: string };
          return { json: { ok: true, dry_run: true, case_id: CASE, plan_item_id: item.plan_item_id, proposed_by: "operator_local", plan_precondition: { ref: `plan:${CASE}`, expected_digest: "sha256:preview" } } };
        }
        default:
          return { json: { ok: false, error_class: "unscripted_verb" } };
      }
    });
    app = await startDeskApp({
      approvals: { socketPath: scripted.socketPath, service: { actor_id: "cognate-service", role: "service" }, operator: { actor_id: "actor:operator", role: "operator" }, timeoutMs: 1_500 },
      workshop: () => w.access,
      workshopConfig: {
        expert_id: "builder",
        workspace_id: "ws-1",
        delegate_principal: DELEGATE,
        delegate_session_id: "session-1",
        assignment_domain_meaning: approval.domain_meaning,
        assignment_budget: approval.budget,
      },
    });
  });
  afterAll(async () => {
    await app.stop();
    scripted.stop();
  });

  test("preview shows the configured approval and admits nothing", async () => {
    const { draftId } = await app.get("/desk/draft");
    const response = await app.post("/desk/handoff/preview", { draft_id: draftId, text: "Fix the checkout total" });
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, any>;
    expect(body.preview.assignment).toMatchObject({
      delegate_principal: DELEGATE,
      domain_meaning: approval.domain_meaning,
      delegate_session_id: "session-1",
    });
    expect(body.preview.assignment.budget).toHaveLength(5);
    // Admission happens at send, never at preview.
    expect(scripted.received.some((r) => r.verb === "assignment_delegate_admit")).toBe(false);
    expect(w.invokes).toEqual([]);
    expect(w.starts).toEqual([]);
  });

  test("a case the keeper would not admit a delegate on says so before anything is sent", async () => {
    caseKind = "seed-triage@0.1.0";
    try {
      const { draftId } = await app.get("/desk/draft");
      const response = await app.post("/desk/handoff/preview", { draft_id: draftId, text: "Fix the checkout total" });
      const body = (await response.json()) as Record<string, any>;
      expect(body.preview.agent).toMatchObject({ offered: false });
      expect(body.preview.agent.words).toContain("only admits one on a Field Case");
      expect(body.preview.assignment ?? null).toBeNull();
    } finally {
      caseKind = "fde.field_case@1";
    }
  });
});

describe("#226 desk offer: delegated work is offered only when delegate access is ready", () => {
  let scripted: ScriptedKeeper;
  let missingDelegateApp: DeskApp;
  let readyDelegateApp: DeskApp;

  const writeKey = (path: string): void => {
    writeFileSync(path, "test-access-key\n", { mode: 0o600 });
    writeFileSync(`${path}.json`, JSON.stringify({ sessionId: "session-test", expiresAt: "2027-06-01T00:00:00Z" }));
  };
  const scriptedKeeper = (): ScriptedKeeper =>
    fakeCaseKeeper((r) => {
      switch (r.verb) {
        case "authority_approvals":
          return { json: { ok: true, approvals: [] } };
        case "approval_list":
          return { json: { approvals: [] } };
        case "case_list":
          return { json: { cases: [{ case_id: CASE, case_state: "active", summary: "Ship the checkout fix", created_at: "2026-11-07T06:13:12.793Z" }], unreadable: [] } };
        case "case_get_horizon":
          return { json: { case_id: CASE, case_state: "active", items: [] } };
        case "case_add_item": {
          const item = r.item as { plan_item_id: string };
          return { json: { ok: true, dry_run: true, case_id: CASE, plan_item_id: item.plan_item_id, proposed_by: "operator_local", plan_precondition: { ref: `plan:${CASE}`, expected_digest: "sha256:preview" } } };
        }
        default:
          return { json: { ok: false, error_class: "unscripted_verb" } };
      }
    });

  beforeAll(async () => {
    scripted = scriptedKeeper();
    const approvals = { socketPath: scripted.socketPath, service: { actor_id: "cognate-service", role: "service" as const }, operator: { actor_id: "actor:operator", role: "operator" as const }, timeoutMs: 1_500 };
    const delegatedConfig = (root: string) => ({
      expert_id: "builder",
      workspace_id: "ws-1",
      task_id: "task-1",
      delegate_principal: DELEGATE,
      delegate_session_id: "session-1",
      delegate_key_path: join(root, "delegate.key"),
      assignment_domain_meaning: approval.domain_meaning,
      assignment_budget: approval.budget,
    });
    // Classic operator key ready, delegate key absent: the evaluated offer must not be made.
    const missingRoot = mkdtempSync(join(tmpdir(), "horizon226-missing-"));
    writeKey(join(missingRoot, "workbench.key"));
    missingDelegateApp = await startDeskApp({ root: missingRoot, approvals, workshopConfig: delegatedConfig(missingRoot) });
    // Both keys ready: the evaluated offer stands.
    const readyRoot = mkdtempSync(join(tmpdir(), "horizon226-ready-"));
    writeKey(join(readyRoot, "workbench.key"));
    writeKey(join(readyRoot, "delegate.key"));
    readyDelegateApp = await startDeskApp({ root: readyRoot, approvals, workshopConfig: delegatedConfig(readyRoot) });
  });
  afterAll(async () => {
    await missingDelegateApp.stop();
    await readyDelegateApp.stop();
    scripted.stop();
  });

  test("a valid operator key with a missing delegate key does not offer delegated work", async () => {
    const draft = await missingDelegateApp.get("/desk/draft");
    expect(draft.agent.offered).toBe(false);
    expect(draft.agent.words).toContain("Not connected");
    const response = await missingDelegateApp.post("/desk/handoff/preview", { draft_id: draft.draftId, text: "Fix the checkout total" });
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, any>;
    expect(body.preview.agent.offered).toBe(false);
    expect(body.preview.agent.words).toContain("Not connected");
  });

  test("a review preview keeps the classic offer even when delegate access is missing", async () => {
    const draft = await missingDelegateApp.get("/desk/draft");
    const response = await missingDelegateApp.post("/desk/handoff/preview", { draft_id: draft.draftId, text: "Check the finished work", review: {} });
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, any>;
    expect(body.preview.agent.offered).toBe(true);
    expect(body.preview.agent.words).toContain("An agent can take this step.");
    expect(body.preview.agent.words).not.toContain("case assignment");
  });

  test("with both keys ready the delegated offer stands", async () => {
    const draft = await readyDelegateApp.get("/desk/draft");
    expect(draft.agent.offered).toBe(true);
    expect(draft.agent.words).toContain("case assignment");
  });
});

// ---- the gate lift: the evaluated branch reached end-to-end over HTTP ----

describe("#226 HTTP evaluated send: POST /desk/handoff assign:true admits, verifies, then starts assigned", () => {
  let scripted: ScriptedKeeper;
  let app: DeskApp;
  let plan: string[] = [];
  let advanceFails = false;
  const replies = new Map<string, unknown>();
  const adds: Record<string, unknown>[] = [];
  const bindings: AssignmentBindingFake = createAssignmentBindingFake();
  const w = recordingWorkshop();
  const digestOf = (ids: string[]): string => `sha256:${ids.join(",")}`;
  const resulting = (id: string): string[] => (plan.includes(id) ? plan : [...plan, id]);
  const proposerOf = (r: Record<string, unknown>): string => String((r.on_behalf_of as { actor_id?: string } | undefined)?.actor_id ?? (r.actor as { actor_id?: string } | undefined)?.actor_id ?? "");
  const planDigest = (r: Record<string, unknown>, id: string): string => digestOf([...resulting(id), `proposed_by:${proposerOf(r)}`]);

  beforeAll(async () => {
    scripted = fakeCaseKeeper((r) => {
      switch (r.verb) {
        case "authority_approvals":
          return { json: { ok: true, approvals: [] } };
        case "approval_list":
          return { json: { approvals: [] } };
        case "case_list":
          return { json: { cases: [{ case_id: CASE, case_state: "active", summary: "Managed case", created_at: "2026-11-07T06:13:12.793Z" }], unreadable: [] } };
        case "case_get_horizon":
          return { json: { case_id: CASE, case_state: "active", items: plan.map((id) => ({ plan_item_id: id, name: `Step ${id}`, item_kind: "human_task", execution: "pending", settlement: "unsettled" })) } };
        case "case_entry_options":
          return { json: { templates: [{ template_ref: "tpl@1", description: "x", parameters: {} }] } };
        case "case_add_item": {
          const item = r.item as { plan_item_id: string };
          if (r.dry_run === true) return { json: { ok: true, dry_run: true, outcome: "would_add", case_id: CASE, plan_item_id: item.plan_item_id, proposed_by: "operator_local", item, plan_precondition: { ref: `plan:${CASE}`, expected_digest: planDigest(r, item.plan_item_id) } } };
          const requestId = String(r.request_id);
          if (replies.has(requestId)) return { json: replies.get(requestId) };
          const pre = (r.preconditions as { records: { expected_digest: string }[] } | undefined)?.records[0];
          if (pre === undefined || pre.expected_digest !== planDigest(r, item.plan_item_id)) {
            const stale = { outcome: "rejected_as_stale", code: "precondition_failed", changed_records: [{ ref: `plan:${CASE}`, expected_digest: pre?.expected_digest ?? "", current_digest: planDigest(r, item.plan_item_id) }] };
            replies.set(requestId, stale);
            return { json: stale };
          }
          plan = resulting(item.plan_item_id);
          adds.push(r);
          const reply = { ok: true, case_id: CASE, plan_item_id: item.plan_item_id, proposed_by: "operator_local" };
          replies.set(requestId, reply);
          return { json: reply };
        }
        case "case_get_overview":
          return { json: { case_id: CASE, case_state: "active", digest: { ref: `case:${CASE}`, expected_digest: plan.join(",") } } };
        case "case_advance":
          return advanceFails ? { json: { ok: false, error_class: "advance_failed", error: "the case keeper could not start it" } } : { json: { ok: true } };
        case "assignment_delegate_admit":
          return { json: bindings.admit(r as Record<string, any>) };
        case "assignment_binding_get":
          return { json: bindings.get(r as Record<string, any>) };
        default:
          return { json: { ok: false, error_class: "unscripted_verb" } };
      }
    });
    app = await startDeskApp({
      approvals: { socketPath: scripted.socketPath, service: { actor_id: "cognate-service", role: "service" }, operator: { actor_id: "actor:operator", role: "operator" }, timeoutMs: 1_500 },
      workshop: () => w.access,
      workshopConfig: {
        expert_id: "builder",
        workspace_id: "ws-1",
        delegate_principal: DELEGATE,
        delegate_session_id: "session-1",
        assignment_domain_meaning: approval.domain_meaning,
        assignment_budget: approval.budget,
      },
      now: () => new Date(),
    });
  });
  afterAll(async () => {
    await app.stop();
    scripted.stop();
  });

  const resetHttp = (): void => {
    plan = [];
    advanceFails = false;
    replies.clear();
    adds.length = 0;
    w.invokes.length = 0;
    w.starts.length = 0;
    bindings.refusal = null;
  };
  const previewAndSend = async (text: string) => {
    const { draftId } = await app.get("/desk/draft");
    const previewResponse = await app.post("/desk/handoff/preview", { draft_id: draftId, text });
    expect(previewResponse.status).toBe(200);
    const preview = (await previewResponse.json()) as Record<string, any>;
    const request = { draft_id: draftId, text, plan_precondition: preview.preview.plan_precondition, assign: true, preview_id: preview.preview.preview_id };
    const sent = await app.post("/desk/handoff", request);
    return { status: sent.status, body: (await sent.json()) as Record<string, any>, request };
  };
  const sendAgain = async (request: Record<string, unknown>) => {
    const sent = await app.post("/desk/handoff", request);
    return { status: sent.status, body: (await sent.json()) as Record<string, any> };
  };

  test("assign:true over HTTP runs keeper admit, verified binding read, workshop admit and assigned start", async () => {
    resetHttp();
    const { status, body } = await previewAndSend("Fix the checkout total");
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.assigned).toEqual({ done: true, words: "Given to an agent under its verified case assignment." });
    expect(plan).toHaveLength(1);
    expect(adds).toHaveLength(1);
    const stepId = body.step_id as string;
    expect(plan[0]).toBe(stepId);
    const assignmentId = `assign:${CASE}:${stepId}:1:1`;
    expect(body.sea_assignment_id).toBe(assignmentId);
    expect(body.episode_ref).toMatch(/^episode:[^:@\s]+:[^:@\s]+:1@sha256:[0-9a-f]{64}$/);
    expect(body.link_id).toBeTruthy();
    expect(body.binding_digest).toMatch(/^[0-9a-f]{64}$/);
    expect(body.case_step_correlation).toBe(`assign:${CASE}:${stepId}`);
    // Keeper order: the record-only admission landed before the joined binding read that verifies it.
    const verbs = scripted.received.map((r) => r.verb);
    const admitAt = verbs.indexOf("assignment_delegate_admit");
    const readAt = verbs.indexOf("assignment_binding_get");
    expect(admitAt).toBeGreaterThanOrEqual(0);
    expect(readAt).toBeGreaterThan(admitAt);
    // Then the workshop stages, in order, presenting only the ref + session addressing.
    expect(w.invokes).toHaveLength(1);
    expect(w.invokes[0]).toMatchObject({
      capability: "session.caseAssignment.admit",
      input: {
        assignmentRef: { caseId: CASE, assignmentId, episodeRef: body.episode_ref, linkId: body.link_id },
        sessionId: "session-1",
        expectedDefinition: expect.any(String),
      },
    });
    expect(w.starts).toHaveLength(1);
    expect(w.starts[0]).toMatchObject({
      caller: { actor: { id: DELEGATE, kind: "agent" }, tenant: "local" },
      assignmentRef: { caseId: CASE, assignmentId, episodeRef: body.episode_ref, linkId: body.link_id },
      idempotencyKey: assignmentId,
    });
    // SEA-Forge#142 R2/R7: the draft's trace line crosses the admit and the assigned start alike,
    // the WB run id is no longer dropped, and both land on the desk row.
    expect(body.trace_id).toMatch(/^[0-9a-f]{32}$/);
    expect(body.run_id).toBe("wb-run-1");
    const traceparent = `00-${body.trace_id}-`;
    expect(w.invokes[0]!.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    expect(w.invokes[0]!.traceparent!.startsWith(traceparent)).toBe(true);
    expect(w.starts[0]!.traceparent).toBe(w.invokes[0]!.traceparent);
    const rows = ((await app.get("/desk/conversation")).rows as any[]).filter((r) => r.kind === "handoff" && r.refs.step_id === stepId);
    const row = rows.at(-1);
    expect(row.refs).toMatchObject({ trace_id: body.trace_id, run_id: "wb-run-1", sea_assignment_id: assignmentId });
    expect(w.invokes.some((i) => i.capability === "expert.converse")).toBe(false);
  });

  test("an admission refusal over HTTP keeps the step, names its stage, and reaches no workshop verb", async () => {
    resetHttp();
    bindings.refusal = { error_class: "ASSIGNMENT_APPROVAL_MISMATCH", error: "the re-admission's approval differs" };
    try {
      const readsBefore = scripted.received.filter((r) => r.verb === "assignment_binding_get").length;
      const { status, body } = await previewAndSend("Fix the other total");
      expect(status).toBe(200);
      expect(body.ok).toBe(true);
      expect(body.assigned.done).toBe(false);
      expect(body.assigned.words).toContain("Assignment admission refused");
      expect(body.sea_assignment_id).toBeUndefined();
      // The step was still added and started; only the assignment was refused.
      expect(plan).toHaveLength(1);
      expect(adds).toHaveLength(1);
      expect(w.invokes).toEqual([]);
      expect(w.starts).toEqual([]);
      expect(scripted.received.filter((r) => r.verb === "assignment_binding_get")).toHaveLength(readsBefore);
    } finally {
      bindings.refusal = null;
    }
  });

  test("a failed start over HTTP is retryable before any workshop call, and the same-send retry completes the evaluated send", async () => {
    resetHttp();
    advanceFails = true;
    try {
      const admitsBefore = scripted.received.filter((r) => r.verb === "assignment_delegate_admit").length;
      const { status, body, request } = await previewAndSend("Fix the started total");
      expect(status).toBe(502);
      expect(body).toMatchObject({ ok: false, outcome: "not_started", draft_id: request.draft_id, assigned: null });
      expect(body.message).toContain("Press Confirm again");
      expect(body.message).not.toContain("Start it under Work");
      expect(body.started.ok).toBe(false);
      // The step is added; nothing was admitted and no workshop verb was invoked.
      expect(plan).toHaveLength(1);
      expect(adds).toHaveLength(1);
      expect(w.invokes).toEqual([]);
      expect(w.starts).toEqual([]);
      expect(scripted.received.filter((r) => r.verb === "assignment_delegate_admit")).toHaveLength(admitsBefore);
      expect((await app.get("/desk/draft")).draftId).toBe(request.draft_id);
      // The keeper recovers: the identical send resumes (the step is in the case, so it is not asked for again), then
      // the evaluated chain runs exactly once.
      advanceFails = false;
      const retried = await sendAgain(request);
      expect(retried.status).toBe(200);
      expect(retried.body.ok).toBe(true);
      expect(retried.body.assigned).toEqual({ done: true, words: "Given to an agent under its verified case assignment." });
      expect(plan).toHaveLength(1);
      expect(adds).toHaveLength(1);
      const realAdds = scripted.received.filter((r) => r.verb === "case_add_item" && r.dry_run !== true && (r.item as { plan_item_id?: string }).plan_item_id === plan[0]);
      expect(realAdds).toHaveLength(1);
      expect(scripted.received.filter((r) => r.verb === "assignment_delegate_admit")).toHaveLength(admitsBefore + 1);
      expect(w.invokes).toHaveLength(1);
      expect(w.invokes[0]!.capability).toBe("session.caseAssignment.admit");
      expect(w.starts).toHaveLength(1);
      expect(retried.body.sea_assignment_id).toBe(`assign:${CASE}:${plan[0]}:1:1`);
    } finally {
      advanceFails = false;
    }
  });
});
