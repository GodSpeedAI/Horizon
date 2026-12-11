/** @jsxImportSource react */
/**
 * SEA-Forge #225: the desk inspector shows the same keeper settlement disposition and pinned
 * evidence revisions that the workshop criterion surface shows, through the shared contract.
 *
 * AC map: AC1 same revisions/disposition (builder + inspector, SEA outcome labelled as the
 * settlement disposition, never a review acceptance); AC2 new settlement writes pass shared
 * `readSurface` and historical payloads decode /2, /1, /0, unsupported, malformed; AC3
 * historical local representations still render (legacy case stub unchanged, legacy panel
 * payload read-only through the existing parser); AC4 unsupported version and unavailable
 * referent are explicit; AC5 keeper-down history stays readable with an explicit settlement
 * unavailable state and zero start verbs on the keeper call log.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { readSurface, resolveReference } from "../src/ui/desk/shared-surface.ts";
import { START, type UiState } from "../src/ui/desk/attention.ts";
import { Desk } from "../src/ui/desk/Desk.tsx";
import { Inspector } from "../src/ui/desk/Inspector.tsx";
import type { DeskCase, DeskSettlement } from "../src/ui/desk/model.ts";
import {
  decodeSurfacePayload,
  materialDigestOf,
  settlementEnvelope,
  settlementProjection,
  settlementViewForRun,
} from "../src/ui/desk/settlement-surface.ts";
import { caseOverview, caseSteps, runGet, runList, type CaseKeeper, type Outcome } from "../src/adapters/sea-forge-case.ts";
import { keeperRunReferenceReader, runReferenceReader } from "../src/adapters/sea-evidence-reader.ts";
import { settlementsForCase } from "../src/adapters/sea-settlements.ts";
import { seedLegacyCase } from "./support/legacy-case.ts";
import { saveNote } from "../src/capabilities/notes.ts";
import { buildStructuralFrame } from "../src/domain/frame.ts";
import type { LoadedWorld } from "../src/adapters/semantic.ts";
import { composeSurface } from "../src/ui/surface.ts";
import { startDeskApp, type DeskApp } from "./support/desk-app.ts";
import { deskState } from "./support/desk-fixture.ts";
import { quietIo } from "./support/desk-io.ts";
import { fakeCaseKeeper, type FakeKeeper } from "./support/fake-case-keeper.ts";

const text = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const kvOf = (envelope: { blocks: readonly { kind: string; entries?: readonly { key: string; value: string }[] }[] }): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const block of envelope.blocks) if (block.kind === "keyValues") for (const e of block.entries ?? []) out[e.key] = e.value;
  return out;
};

/** The SEA conformance fixture shape (`conformance_run_views.rs`), run settlement "rejected"
 *  while the criterion decision says accepted: the two facts must stay separate. */
const decision = (over: Record<string, unknown> = {}) => ({
  decision_id: "criterion-decision:crit:config-parses:run-1",
  outcome: "accepted",
  reasons: ["criterion satisfied on qualified evidence"],
  exclusions: [],
  task: { owner: "cognate-workbench", kind: "task", identity: "task:config-migrate", revision: "rev-1" },
  contract: { owner: "cognate-workbench", kind: "contract", identity: "contract:config-migrate", revision: "rev-2" },
  criterion: { owner: "cognate-workbench", kind: "criterion", identity: "crit:config-parses", revision: "rev-1" },
  attempt_id: "attempt-run-1",
  measured_material: {
    identity: "material:config.json",
    revision: "rev-1",
    digest: { algorithm: "sha256", encoding: "jcs-nfc-v1", sha256: "c".repeat(64), source: { owner: "realitytrace", kind: "measured_material", identity: "material:config.json", revision: "rev-1" } },
  },
  instrument_digest: { algorithm: "sha256", encoding: "jcs-nfc-v1", sha256: "b".repeat(64) },
  observation: { owner: "realitytrace", kind: "observation", identity: "obs:run-1", revision: "rev-1" },
  matching_showing: { owner: "cognate-runtime", kind: "containment_showing", identity: "showing:run-1", revision: "rev-1" },
  operation_receipts: ["env-authority_decision-run-1"],
  ...over,
});
const runRecord = (over: Record<string, unknown> = {}) => ({
  run_id: "run-1",
  case_id: "case-1",
  plan_item_id: "step-1",
  execution: "completed",
  settlement: "rejected",
  criterion_decision: decision(),
  evidence: [{ evidence_id: "ev-1", kind: "execution_result", uri: "file:///tmp/x", source_event_id: "evt-1" }],
  ...over,
});
const keeperFor = (socketPath: string): CaseKeeper => ({ socketPath, service: { actor_id: "cognate-service", role: "service" }, operator: { actor_id: "actor:operator", role: "operator" }, timeoutMs: 1_500 });

/** jcs-nfc sha256 of {identity,revision}, computed independently of the builder. */
const expectedMaterialDigest = createHash("sha256").update('{"identity":"material:config.json","revision":"rev-1"}').digest("hex");

describe("#225 builder: same revisions and disposition as the workshop surface (AC1)", () => {
  test("accepted decision builds a /2 envelope that passes the shared reader, with the SEA revisions", () => {
    const envelope = settlementEnvelope({ runId: "run-1", decision: decision() });
    expect(envelope.schemaVersion).toBe("cognate.surface/2");
    expect(readSurface(envelope).status).toBe("ok");
    const kv = kvOf(envelope);
    // Same scheme values the workshop criterion surface carries for this decision.
    expect(kv.criterion).toBe("config-parses");
    expect(kv.task).toBe("config-migrate");
    expect(kv.material).toBe("material:config.json@rev-1");
    expect(kv.attempt).toBe("attempt-run-1");
    expect(kv.observation).toBe("obs:run-1");
    expect(kv.operations).toBe("env-authority_decision-run-1");
    expect(kv.criterionRevision).toBe("rev-1");
    expect(kv.taskRevision).toBe("rev-1");
    expect(kv.contractRevision).toBe("rev-2");
    // The disposition is the keeper settlement outcome, labelled as such (never a review acceptance).
    expect(kv.disposition).toBe("accepted");
    expect(kv.decision).toBe("criterion-decision:crit:config-parses:run-1");
    // Workshop review-ladder fields are not in the keeper record: explicit unknown, never borrowed.
    for (const key of ["required", "settled", "verified", "humanClosed", "superseded", "rung", "invocation"]) expect(kv[key]).toBe("unknown");
    expect(envelope.blocks[0]).toMatchObject({ kind: "callout", tone: "success" });
    const projection = settlementProjection(decision());
    expect(projection.surface?.label).toContain("settlement disposition");
    expect(projection.surface?.badge).toBe("accepted");
  });

  test("pinned refs use the workshop #220 scheme values; doubts omit the ref, never fabricate it", () => {
    const envelope = settlementEnvelope({ runId: "run-1", decision: decision() });
    // SEA main carries no criterion or observation digest on the decision view: both refs are
    // omitted (ids remain in keyValues), only the recomputed material ref is minted.
    expect(envelope.references.map((r) => r.materialKind)).toEqual(["material"]);
    const material = envelope.references[0]!;
    expect(material.namespace).toBe("cognate-workbench");
    expect(material.id).toBe("material:material:config.json");
    expect(material.source).toEqual({ uri: "workbench://material/material:config.json", digest: expectedMaterialDigest });
    expect(material.projectionVersion).toBe("1.0.0");
    expect(material.materialId).toBe("material:config.json");
    expect(material.selector).toEqual({ mode: "pinned", revision: "rev-1" });
    expect(materialDigestOf({ identity: "material:config.json", revision: "rev-1" })).toBe(expectedMaterialDigest);
    // When the record honestly carries the digests, the other two refs mint with the same values.
    const withDigests = settlementEnvelope({
      runId: "run-1",
      decision: decision({ criterion_digest: "a".repeat(64), observation_digest: "d".repeat(64), observation_repo: "repo-1" }),
    });
    expect(readSurface(withDigests).status).toBe("ok");
    const criterion = withDigests.references.find((r) => r.materialKind === "criterion")!;
    expect(criterion).toMatchObject({
      namespace: "cognate-workbench",
      id: "criterion:config-migrate:config-parses",
      source: { uri: "workbench://task/config-migrate/criterion-approved", digest: "a".repeat(64) },
      materialId: "config-parses",
      selector: { mode: "pinned", revision: "rev-1" },
    });
    const observation = withDigests.references.find((r) => r.materialKind === "observation")!;
    expect(observation).toMatchObject({
      id: "observation:obs:run-1",
      source: { uri: "sxr://repo-1/observation/obs:run-1", digest: "d".repeat(64) },
      materialId: "obs:run-1",
      selector: { mode: "pinned", digest: "d".repeat(64) },
    });
    // A non-hex "digest" is doubt: the ref is omitted and the envelope still validates.
    const bogus = settlementEnvelope({ runId: "run-1", decision: decision({ criterion_digest: "not-a-digest" }) });
    expect(bogus.references.some((r) => r.materialKind === "criterion")).toBe(false);
    expect(readSurface(bogus).status).toBe("ok");
  });

  test("contradicted, failed, inconclusive and refused read distinctly, reasons verbatim", () => {
    const tones: Record<string, string> = { contradicted: "danger", failed: "danger", inconclusive: "warning", refused: "danger" };
    for (const [outcome, tone] of Object.entries(tones)) {
      const envelope = settlementEnvelope({ runId: "run-1", decision: decision({ outcome, reasons: [`because ${outcome}`] }) });
      expect(envelope.blocks[0]).toMatchObject({ kind: "callout", tone });
      expect(kvOf(envelope).disposition).toBe(outcome);
      expect(settlementProjection(decision({ outcome })).surface?.badge).toBe(outcome);
      expect(readSurface(envelope).status).toBe("ok");
    }
    const failed = settlementEnvelope({ runId: "run-1", decision: decision({ outcome: "failed", reasons: ["exit 3"] }) });
    expect(kvOf(failed).reasons).toContain("exit 3");
    expect(kvOf(failed).exit).toContain("Failed");
  });

  test("a run with no criterion decision is an explicit no-decision, never a fabricated outcome", () => {
    expect(settlementViewForRun({ run_id: "run-9", criterion_decision: undefined })).toEqual({ state: "no-decision", runId: "run-9" });
    expect(settlementViewForRun(runRecord()).state).toBe("decision");
  });
});

describe("#225 decode matrix: versioned reader and explicit unavailable (AC2, AC4)", () => {
  const base = { surfaceId: "s1", owner: "horizon", references: [], blocks: [{ kind: "callout", tone: "info", text: "hi" }], operations: [] };
  test("/2 ok, /1 ok (operations defaulted by migration), /0 ok (type to kind migration)", () => {
    expect(decodeSurfacePayload({ ...base, schemaVersion: "cognate.surface/2" })).toMatchObject({ kind: "shared", outcome: { status: "ok" } });
    const v1 = decodeSurfacePayload({ ...base, schemaVersion: "cognate.surface/1", operations: undefined });
    expect(v1).toMatchObject({ kind: "shared", outcome: { status: "ok" } });
    const v0 = decodeSurfacePayload({ ...base, schemaVersion: "cognate.surface/0", blocks: [{ type: "callout", tone: "info", text: "hi" }] });
    expect(v0).toMatchObject({ kind: "shared", outcome: { status: "ok" } });
  });

  test("/99 is explicit unsupported with the historic payload kept; malformed likewise", () => {
    const future = decodeSurfacePayload({ ...base, schemaVersion: "cognate.surface/99" });
    expect(future.kind).toBe("shared");
    if (future.kind === "shared") {
      expect(future.outcome).toMatchObject({ status: "unavailable", reason: "unsupported_version", schemaVersion: "cognate.surface/99" });
      expect(JSON.stringify(future.outcome.status === "unavailable" ? future.outcome.historic : null)).toContain("cognate.surface/99");
    }
    const malformed = decodeSurfacePayload({ ...base, schemaVersion: "cognate.surface/2", surprise: true });
    expect(malformed.kind).toBe("shared");
    if (malformed.kind === "shared") expect(malformed.outcome).toMatchObject({ status: "unavailable", reason: "malformed" });
  });

  test("a horizon panel payload dispatches to the existing legacy parser, labelled legacy", () => {
    const world = { worldRef: "world:horizon@sha256:0a10c20d22ee11a184165005a553390e7a45ce0b858773e2220e442eb0cf9d2b", cognateWorldRef: "world:horizon@sha256:aa459cf9c096b8102824d5d0a0d7a3b29bbf3f2537013800c88d7e7690300a9b", projection: { objects: [], relations: [] }, objectCount: 0, relationCount: 0, unmapped: [] } as unknown as LoadedWorld;
    const doc = composeSurface(buildStructuralFrame({ frameId: "frame-225", observerRef: "os:operator:1000", world, checkpointRef: "cognate:42" }));
    const decoded = decodeSurfacePayload(doc);
    expect(decoded.kind).toBe("legacy-horizon");
    if (decoded.kind === "legacy-horizon") expect(decoded.result.ok).toBe(true);
  });
});

describe("#225 keeper wrappers and the run-bound reference reader", () => {
  let keeper: FakeKeeper;
  const calls: string[] = [];
  beforeAll(() => {
    keeper = fakeCaseKeeper((r) => {
      calls.push(String(r.verb));
      switch (r.verb) {
        case "case_get_horizon":
          return { json: { case_id: "case-1", case_state: "active", items: [{ plan_item_id: "step-1", name: "check", item_kind: "sandboxed_task", execution: "completed", settlement: "accepted", run_ids: ["run-1"] }] } };
        case "case_get_overview":
          return { json: { case_id: "case-1", case_state: "active", summary: "x", created_at: "t", item_count: 1, stages: [], settlements: [{ run_id: "run-1", status: "accepted", basis: [], review_required: false, settled_at: "t" }], run_ids: ["run-1"], plan_ref: "plan:tpl@1", template_ref: "tpl@1", digest: { ref: "case:case-1", expected_digest: "sha256:o1" } } };
        case "run_get":
          return r.run_id === "run-1" ? { json: runRecord() } : { json: { error: "no such run", error_class: "not_found" } };
        case "run_list":
          return { json: { runs: [{ run_id: "run-1", case_id: "case-1", execution: "completed", settlement: "rejected", criterion_outcome: "accepted" }], unreadable: [] } };
        default:
          return { json: { ok: false, error_class: "unscripted_verb" } };
      }
    });
  });
  afterAll(() => keeper.stop());

  test("runGet/runList/caseOverview parse the keeper record; caseSteps keeps run_ids (additive)", async () => {
    const k = keeperFor(keeper.socketPath);
    const run = await runGet(k, "run-1");
    expect(run.kind).toBe("ok");
    if (run.kind === "ok") {
      expect(run.value.criterion_decision?.outcome).toBe("accepted");
      expect(run.value.criterion_decision?.criterion.revision).toBe("rev-1");
      expect(run.value.evidence[0]?.evidence_id).toBe("ev-1");
    }
    const list = await runList(k, "case-1");
    expect(list.kind === "ok");
    if (list.kind === "ok") expect(list.value.runs[0]).toMatchObject({ run_id: "run-1", criterion_outcome: "accepted" });
    const overview = await caseOverview(k, "case-1");
    expect(overview.kind === "ok");
    if (overview.kind === "ok") {
      expect(overview.value.run_ids).toEqual(["run-1"]);
      expect(overview.value.settlements[0]).toMatchObject({ run_id: "run-1", status: "accepted" });
      expect(overview.value.digest?.expected_digest).toBe("sha256:o1");
    }
    const steps = await caseSteps(k, "case-1");
    expect(steps.kind === "ok");
    if (steps.kind === "ok") expect(steps.value.steps[0]?.run_ids).toEqual(["run-1"]);
    // Read path only: no start verb reaches the keeper.
    const startVerbs = ["case_commit", "case_advance", "approval_decide", "human_task_complete", "case_add_item", "expert.converse"];
    expect(calls.filter((v) => startVerbs.includes(v))).toEqual([]);
    expect(calls).toContain("run_get");
  });

  test("the reader resolves exact revision/digest matches for the run it closes over", async () => {
    const envelope = settlementEnvelope({ runId: "run-1", decision: decision({ criterion_digest: "a".repeat(64), observation_digest: "d".repeat(64), observation_repo: "repo-1" }) });
    const reader = keeperRunReferenceReader(keeperFor(keeper.socketPath), "run-1");
    for (const ref of envelope.references) {
      const resolved = await resolveReference(ref, reader);
      // The criterion ref is revision-pinned and resolves by exact revision match; the
      // observation ref is digest-pinned and the SEA record carries no observation digest,
      // so it resolves as explicit unavailable off this record.
      if (ref.materialKind === "material") {
        expect(resolved).toMatchObject({ status: "resolved", revision: "rev-1", digest: expectedMaterialDigest });
      } else if (ref.materialKind === "criterion") {
        expect(resolved).toMatchObject({ status: "resolved", revision: "rev-1" });
      } else {
        expect(resolved.status).toBe("unavailable");
      }
    }
  });

  test("mismatch, unknown kind, foreign run and a dead keeper are explicit unavailable, never throws", async () => {
    const reader = runReferenceReader(async () => runRecord() as never, { runId: "run-1" });
    const materialRef = settlementEnvelope({ runId: "run-1", decision: decision() }).references[0]!;
    expect(await resolveReference(materialRef, reader)).toMatchObject({ status: "resolved" });
    const wrongRevision = { ...materialRef, selector: { mode: "pinned", revision: "rev-9" } as const };
    expect(await resolveReference(wrongRevision, reader)).toMatchObject({ status: "unavailable" });
    const wrongDigest = { ...materialRef, selector: { mode: "pinned", digest: "e".repeat(64) } as const };
    expect(await resolveReference(wrongDigest, reader)).toMatchObject({ status: "unavailable" });
    const assignmentRef = { ...materialRef, materialKind: "assignment", materialId: "assign-1" };
    // Verified-assignment refs are #120/#226 scope: Horizon never resolves them as verified here.
    expect(await resolveReference(assignmentRef, reader)).toMatchObject({ status: "unavailable" });
    const foreignRun = runReferenceReader(async () => runRecord({ run_id: "run-other" }) as never, { runId: "run-1" });
    expect(await resolveReference(materialRef, foreignRun)).toMatchObject({ status: "unavailable" });
    const dead = keeperRunReferenceReader(keeperFor(join(tmpdir(), "horizon-225-no-such.sock")), "run-1");
    expect((await resolveReference(materialRef, dead)).status).toBe("unavailable");
  });
});

describe("#225 settlement assembly: ok, no-decision, unavailable, last-known (AC4, AC5)", () => {
  const deps = (run: () => Promise<Outcome<never>>, over: Partial<Parameters<typeof settlementsForCase>[1]> = {}) => ({
    readSteps: async (): Promise<Outcome<{ case_state: string; steps: never[] }>> => ({ kind: "ok", value: { case_state: "active", steps: [{ plan_item_id: "s", name: "n", item_kind: "sandboxed_task", execution: "completed", settlement: "accepted", last_event_at: null, run_ids: ["run-1"] }] as never[] } }),
    readRun: run as never,
    lastKnown: new Map<string, DeskSettlement>(),
    ...over,
  });

  test("an accepted run assembles an ok entry with per-ref resolution states", async () => {
    const entries = await settlementsForCase("case-1", deps(async () => ({ kind: "ok", value: runRecord() } as never)));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ state: "ok", run_id: "run-1", badge: "accepted" });
    if (entries[0]?.state === "ok") {
      expect(readSurface(entries[0].envelope).status).toBe("ok");
      expect(entries[0].references.find((r) => r.label.includes("material"))?.status).toBe("resolved");
    }
  });

  test("no decision, keeper refusal and last-known readable history are each explicit", async () => {
    const noDecision = await settlementsForCase("case-1", deps(async () => ({ kind: "ok", value: runRecord({ criterion_decision: undefined }) } as never)));
    expect(noDecision[0]).toMatchObject({ state: "no-decision", run_id: "run-1" });
    const map = new Map<string, DeskSettlement>();
    const refused = { kind: "refused", error_class: "record_unreadable", words: "The case keeper refused this. Nothing was changed.", details: "record_unreadable", reason: null } as const;
    const down = await settlementsForCase("case-1", deps(async () => refused as never, { lastKnown: map }));
    expect(down[0]?.state).toBe("unavailable");
    // First a good read seeds last-known; then the keeper goes away and the surface stays readable.
    await settlementsForCase("case-1", deps(async () => ({ kind: "ok", value: runRecord() } as never), { lastKnown: map }));
    const stale = await settlementsForCase("case-1", deps(async () => refused as never, { lastKnown: map }));
    expect(stale[0]).toMatchObject({ state: "last-known", run_id: "run-1" });
    if (stale[0]?.state === "last-known") expect(readSurface(stale[0].envelope).status).toBe("ok");
  });
});

const drawInspector = (data: ReturnType<typeof deskState>, selection: string): string =>
  renderToStaticMarkup(<Inspector ui={{ ...START, selection, data } as UiState} dispatch={() => undefined} io={quietIo()} onLink={() => undefined} />);
const settlementSlice = (html: string): string => {
  const start = html.indexOf("data-settlement");
  const end = html.indexOf("Notes on this case");
  return start >= 0 ? html.slice(start, end > start ? end : undefined) : "";
};
const keeperCase = (settlements: readonly DeskSettlement[]): DeskCase => ({ case_ref: "case:case-1", purpose: "Migrate the config", opened_at: "2026-12-01T00:00:00Z", source: "case keeper", state: "Running", settlements });

describe("#225 inspector rendering (AC1, AC3, AC4, AC5)", () => {
  test("the settlement section shows the disposition, revisions and ref states, with no start button", () => {
    const envelope = settlementEnvelope({ runId: "run-1", decision: decision() });
    const entry: DeskSettlement = {
      state: "ok", run_id: "run-1", envelope, sourceLabel: "Case keeper settlement disposition", badge: "accepted",
      references: [{ key: "k1", label: "material/material:config.json", status: "resolved", revision: "rev-1" }, { key: "k2", label: "observation/obs:run-1", status: "unavailable", reason: "observation_digest_unavailable_on_record" }],
    };
    const html = drawInspector(deskState({ cases: [keeperCase([entry])] }), "case:case-1");
    const slice = settlementSlice(html);
    expect(slice).not.toBe("");
    const said = text(slice);
    expect(text(html)).toContain("Settlement disposition");
    expect(said).toContain("Case keeper settlement disposition");
    expect(said).toContain("accepted");
    expect(said).toContain("material:config.json@rev-1");
    expect(said).toContain("obs:run-1");
    expect(said).toContain("rev-1");
    expect(said).toContain("unavailable");
    expect(slice).not.toContain("<button");
    // Never presented as a workshop review acceptance.
    expect(said.toLowerCase()).not.toContain("review accepted");
    expect(said.toLowerCase()).not.toContain("you accepted");
  });

  test("unsupported historic payload is visible material with its payload, not a blank", () => {
    const entry: DeskSettlement = { state: "historic", run_id: "run-9", payload: { schemaVersion: "cognate.surface/99", surfaceId: "old-1", owner: "horizon", references: [], blocks: [], operations: [] } };
    const html = drawInspector(deskState({ cases: [keeperCase([entry])] }), "case:case-1");
    const said = text(settlementSlice(html));
    expect(said).toContain("Material unavailable");
    expect(said).toContain("cognate.surface/99");
    expect(said).toContain("old-1");
  });

  test("a legacy horizon panel renders read-only through the existing parser, labelled legacy", () => {
    const world = { worldRef: "world:horizon@sha256:0a10c20d22ee11a184165005a553390e7a45ce0b858773e2220e442eb0cf9d2b", cognateWorldRef: "world:horizon@sha256:aa459cf9c096b8102824d5d0a0d7a3b29bbf3f2537013800c88d7e7690300a9b", projection: { objects: [], relations: [] }, objectCount: 0, relationCount: 0, unmapped: [] } as unknown as LoadedWorld;
    const payload = composeSurface(buildStructuralFrame({ frameId: "frame-225", observerRef: "os:operator:1000", world, checkpointRef: "cognate:42" }));
    const entry: DeskSettlement = { state: "historic", payload };
    const html = drawInspector(deskState({ cases: [keeperCase([entry])] }), "case:case-1");
    const said = text(settlementSlice(html));
    expect(said).toContain("Read-only legacy");
    expect(said).toContain("Horizon");
  });

  test("keeper unavailable: the settlement section says so explicitly and local history still renders", () => {
    const entry: DeskSettlement = { state: "unavailable", run_id: "run-1", words: "The case keeper is not running (its socket is missing). Nothing is shown from before, so this part is blank until it answers." };
    const legacy: DeskCase = { case_ref: "case:legacy-1", purpose: "An old Horizon case", opened_at: "2026-11-01T00:00:00Z", source: "horizon" };
    const html = drawInspector(deskState({ cases: [keeperCase([entry]), legacy] }), "case:case-1");
    const said = text(html);
    expect(said).toContain("case keeper is not running");
    // And the legacy case inspector still shows purpose, pin and the existing steps words
    // (labelled read-only legacy since #227; the steps words are unchanged).
    const legacyHtml = drawInspector(deskState({ cases: [legacy] }), "case:legacy-1");
    expect(text(legacyHtml)).toContain("An old Horizon case");
    expect(text(legacyHtml)).toContain("holds no steps for this case here yet");
  });
});

describe("#225 desk state wiring against the fake keeper (AC1, AC5)", () => {
  let keeper: FakeKeeper;
  let app: DeskApp;
  beforeAll(async () => {
    keeper = fakeCaseKeeper((r) => {
      switch (r.verb) {
        case "authority_approvals": return { json: { ok: true, approvals: [] } };
        case "approval_list": return { json: { approvals: [] } };
        case "case_list": return { json: { cases: [{ case_id: "case-1", case_state: "active", summary: "Migrate the config", created_at: "2026-12-01T00:00:00Z" }], unreadable: [] } };
        case "case_get_overview": return { json: { case_id: "case-1", case_state: "active", summary: "Migrate the config", created_at: "2026-12-01T00:00:00Z", item_count: 1, stages: [], settlements: [], run_ids: ["run-1"], template_ref: "tpl@1", digest: { ref: "case:case-1", expected_digest: "sha256:o1" } } };
        case "case_get_horizon": return { json: { case_id: "case-1", case_state: "active", items: [{ plan_item_id: "step-1", name: "check", item_kind: "sandboxed_task", execution: "completed", settlement: "accepted", run_ids: ["run-1"] }] } };
        case "run_get": return { json: runRecord() };
        case "case_entry_options": return { json: { templates: [{ template_ref: "tpl@1", description: "Migrate the config" }] } };
        default: return { json: { ok: false, error_class: "unscripted_verb" } };
      }
    });
    app = await startDeskApp({ approvals: { socketPath: keeper.socketPath, service: { actor_id: "cognate-service", role: "service" }, operator: { actor_id: "actor:operator", role: "operator" }, timeoutMs: 1_500 } });
  });
  afterAll(async () => { await app.stop(); keeper.stop(); });

  test("state.json carries the keeper settlement for the case; the read path issues no start verb", async () => {
    const state = await app.state();
    const found = state.cases.find((c: DeskCase) => c.source === "case keeper");
    expect(found).toBeDefined();
    expect(found?.settlements?.[0]).toMatchObject({ state: "ok", run_id: "run-1", badge: "accepted" });
    const entry = found?.settlements?.[0];
    if (entry?.state === "ok") expect(readSurface(entry.envelope).status).toBe("ok");
    const startVerbs = ["case_commit", "case_advance", "approval_decide", "human_task_complete", "case_add_item"];
    expect(keeper.received.map((r) => String(r.verb)).filter((v) => startVerbs.includes(v))).toEqual([]);
    expect(keeper.received.map((r) => String(r.verb))).toContain("run_get");
    // The rendered desk shows it in the inspector for the selected case.
    const html = renderToStaticMarkup(<Desk ui={{ ...START, selection: "case:case-1", data: state } as UiState} dispatch={() => undefined} io={quietIo()} nowMs={Date.parse("2026-12-10T12:00:00Z")} />);
    expect(text(settlementSlice(html))).toContain("accepted");
    expect(text(settlementSlice(html))).toContain("material:config.json@rev-1");
  });
});

describe("#225 keeper down at the server: Horizon history remains readable (AC5)", () => {
  test("legacy cases and notes still come back when the keeper socket is missing", async () => {
    const app = await startDeskApp({ approvals: { socketPath: join(tmpdir(), "horizon-225-missing-keeper.sock"), service: { actor_id: "cognate-service", role: "service" }, operator: { actor_id: "actor:operator", role: "operator" }, timeoutMs: 1_500 } });
    try {
      const who = { tenant: app.application.caller.tenant, operator: app.application.caller.actor.id };
      await seedLegacyCase(app.application.runtime.runtime.store, { tenant: who.tenant, operator: who.operator });
      // The test app's clock is frozen at 2026-11-06 (test/support/desk-app.ts).
      await saveNote(app.application.runtime.runtime.store, { ...who, input: { body: "A note that outlives the keeper" }, now: new Date("2026-11-06T12:00:00Z"), timeZone: "UTC" });
      const state = await app.state();
      expect(state.cases.some((c: DeskCase) => c.purpose === "Legacy local case")).toBe(true);
      expect(JSON.stringify(state.notes)).toContain("A note that outlives the keeper");
    } finally {
      await app.stop();
    }
  });
});
