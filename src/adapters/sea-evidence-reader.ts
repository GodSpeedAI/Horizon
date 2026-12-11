/**
 * The run-bound reference reader (#225): a `ReferenceReader` over the keeper's `run_get`.
 *
 * A reference identity alone underdetermines the run (the same criterion identity can be
 * judged by many runs), so the reader closes over one selected `run_id` and resolves only
 * against that run's criterion decision record: exact revision match for revision-pinned
 * refs, exact digest match for digest-pinned refs (material digests are recomputed with the
 * declared jcs-nfc scheme, never trusted from a carried field). Anything else — a mismatch,
 * an unknown material kind, a foreign run, a missing decision, a keeper that cannot be read —
 * is an explicit `unavailable` with a reason, never a fabricated resolution.
 *
 * Verified-assignment material (`assignment_binding_get`) is WP-23 (#120/#226) scope and is
 * explicitly out of scope here: an assignment-kind ref resolves as unavailable in this slice
 * and is never displayed as verified. Criterion and observation digest selectors resolve only
 * when the keeper record honestly carries those digests (it does not on SEA main today).
 */
import type { Json } from "@godspeedai/cognate-kernel-api";
import type { ReferenceReader, ReferenceReadResult } from "../ui/desk/shared-surface.ts";
import { runGet, type CaseKeeper, type RunRecordView } from "./sea-forge-case.ts";
import { materialDigestOf, type SettlementDecisionFacts } from "../ui/desk/settlement-surface.ts";

const unavailable = (reason: string): ReferenceReadResult => ({ status: "unavailable", reason });
const asJson = (value: unknown): Json => value as Json;

const PREFIXES: Readonly<Record<string, readonly string[]>> = {
  criterion: ["crit:"],
  observation: ["obs:"],
  task: ["task:"],
};

const sameId = (kind: string, wanted: string, recorded: string): boolean => {
  if (wanted === recorded) return true;
  const strip = (id: string): string => {
    for (const prefix of PREFIXES[kind] ?? []) if (id.startsWith(prefix)) return id.slice(prefix.length);
    return id;
  };
  return strip(wanted) === strip(recorded);
};

/** A revision-pinned selector must equal the recorded revision exactly. */
function revisionMismatch(selector: { readonly mode: string; readonly revision?: string }, expected: string): boolean {
  return selector.mode === "pinned" && "revision" in selector && selector.revision !== expected;
}

/** A digest-pinned selector must equal the honest recorded digest; a missing recorded digest
 *  is its own explicit unavailable reason, never a match by courtesy. */
function digestFailure(selector: { readonly mode: string; readonly digest?: string }, expected: string | undefined, missingReason: string): string | null {
  if (selector.mode !== "pinned" || !("digest" in selector)) return null;
  if (expected === undefined) return missingReason;
  return selector.digest === expected ? null : "digest_mismatch";
}

function resolveAgainst(
  decision: SettlementDecisionFacts & { readonly criterion_digest?: string; readonly observation_digest?: string },
  identity: { readonly materialKind: string; readonly materialId: string },
  selector: { readonly mode: string; readonly revision?: string; readonly digest?: string },
): ReferenceReadResult {
  switch (identity.materialKind) {
    case "criterion": {
      if (!sameId("criterion", identity.materialId, decision.criterion.identity)) return unavailable("identity_mismatch");
      if (revisionMismatch(selector, decision.criterion.revision)) return unavailable("revision_mismatch");
      const failed = digestFailure(selector, decision.criterion_digest, "criterion_digest_unavailable_on_record");
      if (failed) return unavailable(failed);
      return {
        status: "resolved",
        revision: decision.criterion.revision,
        digest: decision.criterion_digest ?? "",
        value: asJson({ owner: decision.criterion.owner ?? "", kind: decision.criterion.kind ?? "", identity: decision.criterion.identity, revision: decision.criterion.revision }),
      };
    }
    case "material": {
      if (identity.materialId !== decision.measured_material.identity) return unavailable("identity_mismatch");
      if (revisionMismatch(selector, decision.measured_material.revision)) return unavailable("revision_mismatch");
      const digest = materialDigestOf(decision.measured_material);
      const failed = digestFailure(selector, digest, "material_digest_unavailable");
      if (failed) return unavailable(failed);
      return {
        status: "resolved",
        revision: decision.measured_material.revision,
        digest,
        value: asJson({ identity: decision.measured_material.identity, revision: decision.measured_material.revision, digest }),
      };
    }
    case "observation": {
      if (!sameId("observation", identity.materialId, decision.observation.identity)) return unavailable("identity_mismatch");
      if (revisionMismatch(selector, decision.observation.revision)) return unavailable("revision_mismatch");
      const failed = digestFailure(selector, decision.observation_digest, "observation_digest_unavailable_on_record");
      if (failed) return unavailable(failed);
      return {
        status: "resolved",
        revision: decision.observation.revision,
        digest: decision.observation_digest ?? "",
        value: asJson({ owner: decision.observation.owner ?? "", kind: decision.observation.kind ?? "", identity: decision.observation.identity, revision: decision.observation.revision }),
      };
    }
    default:
      // Includes assignment-bound refs: deferred to #120/#226, never resolved as verified here.
      return unavailable(`unresolvable_material_kind:${identity.materialKind}`);
  }
}

/**
 * A reader over one selected run. `loadRun` supplies the run record (or null when it cannot
 * be read); `runId`, when given, is the guard that another run's record never resolves here.
 */
export function runReferenceReader(
  loadRun: () => Promise<RunRecordView | null>,
  options: { readonly runId?: string } = {},
): ReferenceReader {
  return {
    async read({ identity, selector }): Promise<ReferenceReadResult> {
      let record: RunRecordView | null;
      try {
        record = await loadRun();
      } catch {
        return unavailable("run_unavailable");
      }
      if (record === null) return unavailable("run_unavailable");
      if (options.runId !== undefined && record.run_id !== options.runId) return unavailable("run_mismatch");
      const decision = record.criterion_decision;
      if (decision === null) return unavailable("no_criterion_decision_on_record");
      return resolveAgainst(decision, identity, selector);
    },
  };
}

/** The production reader: `run_get` against the keeper for one run, fetched once per reader. */
export function keeperRunReferenceReader(keeper: CaseKeeper, runId: string): ReferenceReader {
  let cached: Promise<RunRecordView | null> | undefined;
  return runReferenceReader(
    () =>
      (cached ??= (async () => {
        const outcome = await runGet(keeper, runId);
        return outcome.kind === "ok" ? outcome.value : null;
      })()),
    { runId },
  );
}
