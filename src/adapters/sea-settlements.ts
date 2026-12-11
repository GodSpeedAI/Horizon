/**
 * Server-side assembly of the inspector's settlement entries (#225): for one keeper case, its
 * steps' run ids are read, each run's keeper record is read (`run_get` only — this path never
 * starts work), the criterion decision becomes a shared-contract envelope, and every pinned
 * reference in that envelope is resolved through the run-bound reader.
 *
 * Keeper-unavailable discipline: a failed run read falls back to the last-known surface read
 * for that run (labelled as such, in-process cache owned by the caller), and with no last-known
 * surface it is an explicit unavailable entry carrying the keeper outcome's words. Local
 * Horizon history (legacy cases, notes, panels) is untouched by this module.
 */
import { referenceKey, resolveReference } from "../ui/desk/shared-surface.ts";
import type { AssignmentBindingView, Outcome, RunRecordView } from "./sea-forge-case.ts";
import type { HorizonStep } from "./sea-forge-case.ts";
import { runReferenceReader } from "./sea-evidence-reader.ts";
import { settlementEnvelope, settlementProjection } from "../ui/desk/settlement-surface.ts";
import type { DeskRefResolution, DeskSettlement } from "../ui/desk/model.ts";

export const LAST_KNOWN_WORDS = "The case keeper did not answer just now. Showing the last settlement Horizon read from it.";

/** Bounded reads per case: the inspector shows the first runs, never an unbounded fan-out. */
export const MAX_SETTLEMENT_RUNS_PER_CASE = 8;

export interface SettlementReadDeps {
  readonly readSteps: (caseId: string) => Promise<Outcome<{ readonly case_state: string; readonly steps: readonly HorizonStep[] }>>;
  readonly readRun: (runId: string) => Promise<Outcome<RunRecordView>>;
  /** The joined binding read (#226), when the caller can supply it. Assignment facts come only
   *  from this read, never from the run record. Absent: no assignment ref is minted. */
  readonly readBinding?: (caseId: string, assignmentId: string) => Promise<Outcome<AssignmentBindingView>>;
  /** Last-known ok surfaces by run id, owned (and life-cycled) by the caller. */
  readonly lastKnown: Map<string, DeskSettlement>;
}

const wordsOf = (outcome: Outcome<unknown>): string => (outcome.kind === "ok" ? "unknown" : outcome.words);

async function settlementForRun(runId: string, deps: SettlementReadDeps, step?: HorizonStep): Promise<DeskSettlement> {
  const outcome = await deps.readRun(runId);
  if (outcome.kind !== "ok") {
    const known = deps.lastKnown.get(runId);
    if (known && (known.state === "ok" || known.state === "last-known")) {
      return { ...known, state: "last-known", words: LAST_KNOWN_WORDS };
    }
    return { state: "unavailable", run_id: runId, words: wordsOf(outcome) };
  }
  const record = outcome.value;
  const decision = record.criterion_decision;
  if (!decision) return { state: "no-decision", run_id: runId };
  // The assignment ref is minted only from a verified binding read for this step's recorded
  // Case Assignment (#226 R7) — never from the run record, and omitted when no read supplies it.
  let assignmentFacts: { readonly assignment_id: string; readonly binding_digest: string; readonly episode_ref?: string } | undefined;
  let loadedBinding: AssignmentBindingView | null = null;
  if (deps.readBinding !== undefined && step?.assignment_id !== undefined && record.case_id !== null) {
    const bindingOutcome = await deps.readBinding(record.case_id, step.assignment_id);
    if (bindingOutcome.kind === "ok" && bindingOutcome.value.binding.assignment.assignment_id === step.assignment_id) {
      loadedBinding = bindingOutcome.value;
      assignmentFacts = {
        assignment_id: step.assignment_id,
        binding_digest: loadedBinding.binding.binding_digest,
        episode_ref: loadedBinding.binding.assignment.episode_ref,
      };
    }
  }
  const envelope = settlementEnvelope({ runId: record.run_id, decision, ...(assignmentFacts ? { assignment: assignmentFacts } : {}) });
  const projection = settlementProjection(decision);
  const reader = runReferenceReader(async () => record, {
    runId: record.run_id,
    ...(deps.readBinding !== undefined ? { loadBinding: async () => loadedBinding } : {}),
  });
  const references: DeskRefResolution[] = [];
  for (const ref of envelope.references) {
    const label = ref.materialKind && ref.materialId ? `${ref.materialKind}/${ref.materialId}` : ref.id;
    const resolved = await resolveReference(ref, reader);
    references.push(
      resolved.status === "resolved"
        ? { key: referenceKey(ref), label, status: "resolved", revision: resolved.revision }
        : { key: referenceKey(ref), label, status: "unavailable", reason: resolved.reason },
    );
  }
  const entry: DeskSettlement = {
    state: "ok",
    run_id: record.run_id,
    envelope,
    sourceLabel: projection.surface?.label ?? "Case keeper settlement disposition",
    ...(projection.surface?.badge ? { badge: projection.surface.badge } : {}),
    references,
  };
  deps.lastKnown.set(runId, entry);
  return entry;
}

/** The settlement entries for one keeper case: one per run the case's steps name (bounded,
 *  first-seen order), or a single explicit unavailable when the steps cannot be read. */
export async function settlementsForCase(
  caseId: string,
  deps: SettlementReadDeps,
  maxRuns: number = MAX_SETTLEMENT_RUNS_PER_CASE,
): Promise<readonly DeskSettlement[]> {
  const stepsOutcome = await deps.readSteps(caseId);
  if (stepsOutcome.kind !== "ok") return [{ state: "unavailable", words: wordsOf(stepsOutcome) }];
  const runIds: string[] = [];
  const stepOfRun = new Map<string, HorizonStep>();
  for (const step of stepsOutcome.value.steps) {
    for (const runId of step.run_ids) {
      if (!runIds.includes(runId)) runIds.push(runId);
      if (!stepOfRun.has(runId)) stepOfRun.set(runId, step);
    }
  }
  const entries: DeskSettlement[] = [];
  for (const runId of runIds.slice(0, maxRuns)) entries.push(await settlementForRun(runId, deps, stepOfRun.get(runId)));
  return entries;
}
