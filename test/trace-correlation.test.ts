/**
 * SEA-Forge #142 S1 (Horizon): one draft, one W3C trace.
 *
 * A `traceparent` is minted when the desk draft is created and kept in the draft row (R2), so a
 * retry of the same draft reuses it and a new draft gets a fresh one. Every workshop call made for
 * that draft carries it as the optional `traceparent` request field: Cognate 0.23.0 turns it into
 * the W3C `traceparent` header over Connect and the serving layer extracts it again.
 *
 * Fake seam only: the `serveRuntime` here is Cognate's real server, so the value it records on the
 * service side is one that actually crossed the wire as the header. No live Workbench/SEA needed.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createClient } from "@godspeedai/cognate-client";
import { createRemoteRuntimeService } from "@godspeedai/cognate-protocol-connect";
import { connectTransport, serveRuntime, type RuntimeServer } from "@godspeedai/cognate-protocol-connect-bun";
import { traceIdFromTraceparent, type Assignment, type Caller, type RuntimeService } from "@godspeedai/cognate-runtime-api";
import { createMemoryStore } from "@godspeedai/cognate-store-memory";
import {
  assign,
  deriveCaseHandoff,
  handOffDelegatedStep,
  workshopCallerOf,
  type Access,
  type WorkshopConnection,
} from "../src/adapters/workshop.ts";
import { currentDraft, mintTraceparent, nextDraft, saveDraft } from "../src/capabilities/handoff.ts";
import type {
  AssignmentApproval,
  AssignmentBindingRecord,
  AssignmentBindingView,
  DelegateAdmissionView,
  Outcome,
} from "../src/adapters/sea-forge-case.ts";

const CASE = "case_trace_1";
const STEP = "step_trace_1";
const DELEGATE = "wb-delegate-trace";
const EPISODE = `episode:${CASE}:${STEP}:1@sha256:${"ab".repeat(32)}`;
const ASSIGNMENT = `assign:${CASE}:${STEP}:1:1`;
const DIGEST = "cd".repeat(32);
const WORLD = `world:trace@sha256:${"ef".repeat(32)}`;
const TRACEPARENT_FORM = /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/;
const CALLER: Caller = { actor: { id: "operator", kind: "user" }, tenant: "local" };
const farFuture = (): string => new Date(Date.now() + 8 * 3600_000).toISOString();

const approval: AssignmentApproval = {
  domain_meaning: "The step's own words name the work.",
  context_refs: [],
  budget: [{ currency: "time", limit: 14400, unit: "seconds" }],
};

const bindingRecord = (): AssignmentBindingRecord => ({
  version: 1,
  assignment: {
    assignment_id: ASSIGNMENT,
    case_id: CASE,
    step_id: STEP,
    n: 1,
    k: 1,
    episode_ref: EPISODE,
    brief: { instruction: "Fix the trace", adoptable_problem: "", domain_meaning: "d", context_refs: [] as { readonly ref: string; readonly trust: "untrusted_reference" }[] },
    budget: approval.budget,
    issued_at: new Date().toISOString(),
  },
  link_id: "link-trace-1",
  run_id: "sea-run-trace-1",
  world_ref: WORLD,
  episode_kind: "evaluated",
  binding_digest: DIGEST,
  link: {
    link_id: "link-trace-1",
    case_id: CASE,
    episode_ref: EPISODE,
    assignment_id: ASSIGNMENT,
    delegator: "actor:operator",
    delegate: DELEGATE,
    issued_at: new Date().toISOString(),
    expires_at: farFuture(),
  },
});

/** What the fake Workbench service recorded, by leg of the hand-off. */
const seen = {
  converse: [] as (string | undefined)[],
  admit: [] as (string | undefined)[],
  start: [] as (string | undefined)[],
};

let server: RuntimeServer;

beforeAll(() => {
  const service = {
    async invoke(_caller: Caller, request: { capability: string; traceparent?: string }) {
      if (request.capability === "expert.converse") seen.converse.push(request.traceparent);
      if (request.capability === "session.caseAssignment.admit") seen.admit.push(request.traceparent);
      return { assignmentId: ASSIGNMENT };
    },
    async startRun(_caller: Caller, request: { traceparent?: string }) {
      seen.start.push(request.traceparent);
      // A complete RunView: the Connect handler re-shapes whatever the service returns.
      return { runId: "wb-run-trace-1", agent: "builder", tenant: CALLER.tenant, status: "running", input: null, output: null, error: null, correlationId: `expert:${ASSIGNMENT}:1`, startedBy: CALLER.actor.id, waitingOn: [] };
    },
  } as unknown as RuntimeService;
  server = serveRuntime({
    service,
    authenticate: (headers) => (headers.get("authorization") === null ? undefined : CALLER),
    // The assigned-start route resolves the ref to the authoritative assignment first; the stub
    // runtime need not re-verify it (that is Cognate/WB's own test surface), it only records the
    // traceparent it is handed.
    assignmentAdmission: {
      async lookup(_caller, ref) {
        const record = bindingRecord();
        return {
          // The stub runtime only reads the identity and brief these legs carry; Horizon's view
          // types are narrower than Cognate's wire type, so the fixture is adapted here.
          assignment: {
            ...record.assignment,
            brief: { ...record.assignment.brief, context_refs: [] as { readonly ref: string; readonly trust: "untrusted_reference" }[] },
          } as unknown as Assignment,
          caseContext: {
            worldRef: WORLD,
            semanticRef: "trace::CaseRecord",
            caseId: CASE,
            planItemId: STEP,
            role: "executor",
            kind: "evaluated" as const,
            episodeRef: ref.episodeRef,
            assignmentId: ref.assignmentId,
          },
          agent: "builder",
          input: null,
        };
      },
      async verify(caller, ref) {
        return { ...ref, tenant: caller.tenant, delegate: caller.actor, expiresAt: farFuture(), bindingDigest: DIGEST };
      },
    },
  });
});

afterAll(async () => {
  await server.stop();
});

/** Horizon's real workshop wrapper over a real Connect transport to the fake seam server. */
function accessToFakeWorkshop(url: string): Access {
  const service = createRemoteRuntimeService(connectTransport(url), () => `${CALLER.tenant}:${CALLER.actor.id}`);
  const connection: WorkshopConnection = { service, client: createClient({ service, caller: CALLER }) };
  return { kind: "ready", client: workshopCallerOf(connection) };
}

const delegatedDeps = (url: string) => ({
  access: accessToFakeWorkshop(url),
  admit: async (): Promise<Outcome<DelegateAdmissionView>> => ({
    kind: "ok",
    value: {
      outcome: "admitted",
      case_id: CASE,
      assignment_id: ASSIGNMENT,
      episode_ref: EPISODE,
      binding: bindingRecord(),
      link_id: "link-trace-1",
      run_id: "sea-run-trace-1",
      binding_digest: DIGEST,
      reused: false,
    },
  }),
  readBinding: async (): Promise<Outcome<AssignmentBindingView>> => ({ kind: "ok", value: { case_id: CASE, binding: bindingRecord() } }),
});

const delegatedInput = {
  caseId: CASE,
  planItemId: STEP,
  instruction: "Fix the trace",
  assignment: approval,
  delegatePrincipal: DELEGATE,
  delegateSessionId: "session-trace-1",
  requestId: "req-trace-1",
};

describe("#142 S1 trace mint, persistence and per-call threading", () => {
  test("a traceparent is minted with the draft and kept in the draft row until a new draft starts", async () => {
    const store = createMemoryStore();
    const draft = await currentDraft(store, "t", "op");
    expect(draft.traceparent).toMatch(TRACEPARENT_FORM);
    // The preview's save keeps the same trace: same draft, same trace.
    expect(await saveDraft(store, "t", "op", { draftId: draft.draftId, text: "Fix it", mode: "handoff" })).toBe(true);
    const kept = await currentDraft(store, "t", "op");
    expect(kept.traceparent).toBe(draft.traceparent);
    expect(traceIdFromTraceparent(kept.traceparent)).toMatch(/^[0-9a-f]{32}$/);
    // Starting the next draft starts a new trace.
    const fresh = await nextDraft(store, "t", "op", draft.draftId);
    expect(fresh.traceparent).toMatch(TRACEPARENT_FORM);
    expect(fresh.traceparent).not.toBe(draft.traceparent);
    expect((await currentDraft(store, "t", "op")).traceparent).toBe(fresh.traceparent);
  });

  test("one draft's traceparent reaches expert.converse, session.caseAssignment.admit and the assigned start", async () => {
    seen.converse.length = 0;
    seen.admit.length = 0;
    seen.start.length = 0;
    const store = createMemoryStore();
    const draft = await currentDraft(store, "t", "op");
    const access = accessToFakeWorkshop(server.url);

    const derived = deriveCaseHandoff({
      worldRef: WORLD,
      registryChecked: true,
      semanticRef: "horizon.interaction::CaseRecord",
      caseId: CASE,
      planItemId: STEP,
      role: "executor",
      kind: "exploratory",
      caseStepCorrelation: `assign:${CASE}:${STEP}`,
      assertedBy: "actor:operator",
    });
    if (derived.kind !== "ok") throw new Error(`expected ok, got ${derived.code}`);
    const assigned = await assign(access, {
      caseId: CASE,
      stepId: STEP,
      expertId: "builder",
      workspaceId: "ws",
      message: "Explore.",
      caseContext: derived.caseContext,
      assertedBy: derived.assertedBy,
      worldCorroboration: derived.worldCorroboration,
      caseStepCorrelation: derived.caseStepCorrelation,
      traceparent: draft.traceparent,
    });
    expect(assigned.kind).toBe("ok");

    const delegated = await handOffDelegatedStep(delegatedDeps(server.url), { ...delegatedInput, traceparent: draft.traceparent });
    expect(delegated.kind).toBe("ok");

    // The serving layer saw the same trace, as the header, on every leg — and only the trace-id
    // part is what downstream fields carry.
    expect(seen.converse).toEqual([draft.traceparent]);
    expect(seen.admit).toEqual([draft.traceparent]);
    expect(seen.start).toEqual([draft.traceparent]);
    expect(traceIdFromTraceparent(seen.start[0]!)).toBe(traceIdFromTraceparent(draft.traceparent));
  });

  test("a retry of the same draft reuses the traceparent; a new draft is fresh", async () => {
    seen.admit.length = 0;
    seen.start.length = 0;
    const store = createMemoryStore();
    const draft = await currentDraft(store, "t", "op");
    // The same draft, sent again (the desk keeps the draft when a send fails, so Confirm is a replay).
    await handOffDelegatedStep(delegatedDeps(server.url), { ...delegatedInput, traceparent: draft.traceparent });
    await handOffDelegatedStep(delegatedDeps(server.url), { ...delegatedInput, traceparent: draft.traceparent });
    expect(seen.admit).toEqual([draft.traceparent, draft.traceparent]);
    expect(seen.start).toEqual([draft.traceparent, draft.traceparent]);

    const fresh = await nextDraft(store, "t", "op", draft.draftId);
    seen.admit.length = 0;
    seen.start.length = 0;
    await handOffDelegatedStep(delegatedDeps(server.url), { ...delegatedInput, traceparent: fresh.traceparent });
    expect(seen.admit).toEqual([fresh.traceparent]);
    expect(seen.admit[0]).not.toBe(draft.traceparent);
  });

  test("an absent traceparent sends no field (the pre-#142 call is otherwise unchanged)", async () => {
    seen.converse.length = 0;
    const store = createMemoryStore();
    const draft = await currentDraft(store, "t", "op");
    expect(draft.traceparent).toMatch(TRACEPARENT_FORM);
    const access = accessToFakeWorkshop(server.url);
    const derived = deriveCaseHandoff({
      worldRef: WORLD,
      registryChecked: true,
      semanticRef: "horizon.interaction::CaseRecord",
      caseId: CASE,
      planItemId: STEP,
      role: "executor",
      kind: "exploratory",
      caseStepCorrelation: `assign:${CASE}:${STEP}`,
      assertedBy: "actor:operator",
    });
    if (derived.kind !== "ok") throw new Error(`expected ok, got ${derived.code}`);
    await assign(access, {
      caseId: CASE,
      stepId: STEP,
      expertId: "builder",
      workspaceId: "ws",
      message: "Explore.",
      caseContext: derived.caseContext,
      assertedBy: derived.assertedBy,
      worldCorroboration: derived.worldCorroboration,
      caseStepCorrelation: derived.caseStepCorrelation,
    });
    expect(seen.converse).toEqual([undefined]);
  });

  test("a minted traceparent has the W3C shape and a non-zero trace id", () => {
    const one = mintTraceparent();
    expect(one).toMatch(TRACEPARENT_FORM);
    expect(traceIdFromTraceparent(one)).not.toBe("0".repeat(32));
    expect(mintTraceparent()).not.toBe(one);
  });
});
