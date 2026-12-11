/**
 * The keeper settlement surface (#225): a pure builder from a SEA-Forge criterion decision
 * (`RunRecord.criterion_decision`, read by `run_get`) to a shared-contract `cognate.surface/2`
 * envelope, mirroring the workshop's `criterionSurface` keys and tone for the facts the keeper
 * record actually carries.
 *
 * Coordinator rulings encoded here:
 * - #226 (Route A, R7): an assignment pinned ref is minted only from a verified binding
 *   (owner `sea-forge`, kind `case_assignment`, revision = `binding_digest`, mirroring the
 *   Cognate synthesis); the reader resolves it through `assignment_binding_get`, never `run_get`.
 * - "Same disposition" is the SEA settlement disposition: outcome + reasons + the recorded
 *   revisions, labelled as the settlement disposition. The workshop review disposition
 *   (accept/override) lives in the workshop fold and is never reproduced here; workshop-only
 *   ladder fields the keeper record lacks (`required`, `settled`, `verified`, `humanClosed`,
 *   `superseded`, `rung`, `invocation`) are shown as explicit `unknown`, never borrowed.
 * - Pinned refs use the workshop #220 scheme values and are minted conservatively: a ref is
 *   emitted only when every input is honest (hex64 digest where the scheme needs one), because
 *   one invented ref would malform the whole envelope under strict `readSurface` validation.
 *   Criterion and observation digests are not carried by the SEA decision view on main, so
 *   those refs are normally omitted while their ids stay in keyValues.
 * - Historical payloads decode through one dispatch: `cognate.surface/*` goes to the shared
 *   versioned reader (`readSurface`: /2 ok, /1 and /0 migrated, unsupported/malformed visible
 *   unavailable with the historic payload); legacy `horizon.surface/3|/2` panel documents go
 *   to Horizon's existing grammar parser and are labelled read-only legacy by the host.
 */
import type { SemanticRef } from "@godspeedai/cognate-kernel-api";
import {
  readSurface,
  SURFACE_LIMITS,
  type SurfaceBlock,
  type SurfaceEnvelope,
  type SurfaceProjection,
  type SurfaceReadOutcome,
  type SurfaceTone,
} from "./shared-surface.ts";
import { parseSurface, SURFACE_SCHEMA, SURFACE_SCHEMA_PREVIOUS, type ParseSurfaceResult } from "../surface2/grammar.ts";

/** The #220 ruled ref namespace and projection version, shared with the workshop so refs mint
 *  with identical scheme values and resolve to the same recorded revisions. */
export const PINNED_REF_NAMESPACE = "cognate-workbench" as const;
export const SETTLEMENT_PROJECTION_VERSION = "1.0.0" as const;

const HEX64 = /^[0-9a-f]{64}$/i;
const MAX_TEXT_LENGTH = SURFACE_LIMITS.maxTextLength;
const truncate = (text: string): string => (text.length > MAX_TEXT_LENGTH ? `${text.slice(0, MAX_TEXT_LENGTH - 1)}…` : text);

// ---- jcs-nfc-v1 canonical bytes + sha256 (pure, synchronous; the desk bundle has no node:crypto) ----

const utf8Encoder = new TextEncoder();
const utf8Compare = (a: string, b: string): number => {
  const x = utf8Encoder.encode(a);
  const y = utf8Encoder.encode(b);
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i += 1) if (x[i]! !== y[i]!) return x[i]! - y[i]!;
  return x.length - y.length;
};

/** Canonical bytes for `jcs-nfc-v1`: keys sorted by UTF-8 bytes, string values NFC-normalized. */
export function canonicalizeJcsNfc(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("canonicalizeJcsNfc: non-finite number");
    return JSON.stringify(value);
  }
  if (typeof value === "string") return JSON.stringify(value.normalize("NFC"));
  if (Array.isArray(value)) return `[${value.map(canonicalizeJcsNfc).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).filter((k) => record[k] !== undefined).sort(utf8Compare);
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJcsNfc(record[k])}`).join(",")}}`;
  }
  throw new Error(`canonicalizeJcsNfc: unsupported value of type ${typeof value}`);
}

const SHA256_K: readonly number[] = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

/** Lowercase hex sha256 of a string's UTF-8 bytes. Pure JS: identical bytes to `node:crypto`. */
export function sha256Hex(text: string): string {
  const bytes = utf8Encoder.encode(text);
  const bitLength = bytes.length * 8;
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
  const msg = new Uint8Array(paddedLength);
  msg.set(bytes);
  msg[bytes.length] = 0x80;
  const view = new DataView(msg.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x1_0000_0000));
  view.setUint32(paddedLength - 4, bitLength >>> 0);
  const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));
  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Array<number>(64);
  for (let block = 0; block < paddedLength; block += 64) {
    for (let t = 0; t < 16; t += 1) w[t] = view.getUint32(block + t * 4);
    for (let t = 16; t < 64; t += 1) {
      const s0 = rotr(w[t - 15]!, 7) ^ rotr(w[t - 15]!, 18) ^ (w[t - 15]! >>> 3);
      const s1 = rotr(w[t - 2]!, 17) ^ rotr(w[t - 2]!, 19) ^ (w[t - 2]! >>> 10);
      w[t] = (w[t - 16]! + s0 + w[t - 7]! + s1) | 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let t = 0; t < 64; t += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + SHA256_K[t]! + w[t]!) | 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) | 0;
      h = g; g = f; f = e; e = (d + temp1) | 0; d = c; c = b; b = a; a = (temp1 + temp2) | 0;
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
}

/** The declared material digest scheme: jcs-nfc sha256 of the {identity,revision} record,
 *  recomputed here rather than trusted from any carried field. */
export function materialDigestOf(material: { readonly identity: string; readonly revision: string }): string {
  return sha256Hex(canonicalizeJcsNfc({ identity: material.identity, revision: material.revision }));
}

// ---- decision facts (structural mirror of the keeper's CriterionDecisionView; no adapter import) ----

export interface SettlementRecordRef {
  readonly owner?: string;
  readonly kind?: string;
  readonly identity: string;
  readonly revision: string;
}

export interface SettlementDecisionFacts {
  readonly decision_id: string;
  readonly outcome: string;
  readonly reasons: readonly string[];
  readonly exclusions?: readonly string[];
  readonly task: SettlementRecordRef;
  readonly contract: SettlementRecordRef;
  readonly criterion: SettlementRecordRef;
  readonly attempt_id: string;
  readonly measured_material: { readonly identity: string; readonly revision: string };
  readonly observation: SettlementRecordRef;
  readonly operation_receipts: readonly string[];
  /** Honest digests the keeper record may carry (absent on SEA main today): doubt omits the ref. */
  readonly criterion_digest?: string;
  readonly observation_digest?: string;
  readonly observation_repo?: string;
}

const bareTaskId = (identity: string): string => (identity.startsWith("task:") ? identity.slice("task:".length) : identity);
const bareCriterionId = (identity: string): string => (identity.startsWith("crit:") ? identity.slice("crit:".length) : identity);

/** Tone mirrors the workshop rule: accepted is success, contradicted/failed/refused danger,
 *  inconclusive warning, anything else neutral information. */
export function settlementToneForOutcome(outcome: string): SurfaceTone {
  if (outcome === "accepted") return "success";
  if (outcome === "contradicted" || outcome === "failed" || outcome === "refused") return "danger";
  if (outcome === "inconclusive") return "warning";
  return "info";
}

/** Governed badge for a settlement surface, from the keeper decision outcome only (via
 *  SurfaceProjection at render; never envelope content). The label says what the badge is:
 *  a settlement disposition, not a workshop review acceptance. */
export function settlementProjection(decision: SettlementDecisionFacts): SurfaceProjection {
  return { surface: { label: "Case keeper settlement disposition", badge: decision.outcome.trim() !== "" ? decision.outcome : "unknown" } };
}

// ---- pinned refs (#220 scheme values, minted conservatively) ----

export function criterionPinnedRef(input: {
  readonly taskId: string;
  readonly criterionId: string;
  readonly criterionRevision: string;
  readonly digest: string | undefined;
}): SemanticRef | undefined {
  const taskId = bareTaskId(input.taskId);
  const criterionId = bareCriterionId(input.criterionId);
  if (!taskId || !criterionId || !input.criterionRevision || !input.digest || !HEX64.test(input.digest)) return undefined;
  return {
    namespace: PINNED_REF_NAMESPACE,
    id: `criterion:${taskId}:${criterionId}`,
    source: { uri: `workbench://task/${taskId}/criterion-approved`, digest: input.digest },
    projectionVersion: SETTLEMENT_PROJECTION_VERSION,
    materialKind: "criterion",
    materialId: criterionId,
    selector: { mode: "pinned", revision: input.criterionRevision },
  };
}

export function materialPinnedRef(material: { readonly identity: string; readonly revision: string } | undefined): SemanticRef | undefined {
  if (!material?.identity || !material?.revision) return undefined;
  let digest: string;
  try {
    digest = materialDigestOf(material);
  } catch {
    return undefined;
  }
  return {
    namespace: PINNED_REF_NAMESPACE,
    id: `material:${material.identity}`,
    source: { uri: `workbench://material/${material.identity}`, digest },
    projectionVersion: SETTLEMENT_PROJECTION_VERSION,
    materialKind: "material",
    materialId: material.identity,
    selector: { mode: "pinned", revision: material.revision },
  };
}

/**
 * The pinned ref for a verified Case Assignment (#226 R7): identity is the SEA assignment id
 * (`assign:<case>:<item>:<n>:<k>`), revision is the binding digest — minted only when a verified
 * binding honestly carries a hex64 digest, never from a run record.
 */
export function assignmentPinnedRef(input: {
  readonly assignmentId: string;
  readonly bindingDigest: string | undefined;
}): SemanticRef | undefined {
  if (!input.assignmentId || !input.bindingDigest || !HEX64.test(input.bindingDigest)) return undefined;
  return {
    namespace: PINNED_REF_NAMESPACE,
    id: `assignment:${input.assignmentId}`,
    source: { uri: `sea-forge://case-assignment/${input.assignmentId}`, digest: input.bindingDigest },
    projectionVersion: SETTLEMENT_PROJECTION_VERSION,
    materialKind: "assignment",
    materialId: input.assignmentId,
    selector: { mode: "pinned", revision: input.bindingDigest },
  };
}

export function observationPinnedRef(input: {
  readonly observationId: string;
  readonly repoId: string | undefined;
  readonly digest: string | undefined;
}): SemanticRef | undefined {
  if (!input.observationId || !input.repoId || !input.digest || !HEX64.test(input.digest)) return undefined;
  return {
    namespace: PINNED_REF_NAMESPACE,
    id: `observation:${input.observationId}`,
    source: { uri: `sxr://${input.repoId}/observation/${input.observationId}`, digest: input.digest },
    projectionVersion: SETTLEMENT_PROJECTION_VERSION,
    materialKind: "observation",
    materialId: input.observationId,
    selector: { mode: "pinned", digest: input.digest },
  };
}

// ---- the envelope ----

const kv = (entries: readonly { key: string; value: string | undefined }[]): readonly { key: string; value: string }[] =>
  entries.filter((e): e is { key: string; value: string } => e.value !== undefined && e.value !== "");

const capitalise = (word: string): string => (word === "" ? word : `${word[0]!.toUpperCase()}${word.slice(1)}`);

/**
 * Build the /2 settlement envelope for one run's criterion decision. Keys mirror the workshop
 * criterion surface where the keeper record honestly carries the fact; workshop-fold fields
 * read `unknown`. Operations declare only `inspect-evidence`: Horizon has no governed why
 * invocation in this read-only slice, so none is declared.
 */
export function settlementEnvelope(input: {
  readonly runId: string;
  readonly decision: SettlementDecisionFacts;
  /** Verified-binding facts (#226): the assignment ref is minted only from these, never from the run. */
  readonly assignment?: { readonly assignment_id: string; readonly binding_digest: string; readonly episode_ref?: string };
}): SurfaceEnvelope {
  const { decision } = input;
  const taskId = bareTaskId(decision.task?.identity ?? "");
  const critId = bareCriterionId(decision.criterion?.identity ?? "");
  const kind = decision.criterion?.kind ?? "criterion";
  const outcome = decision.outcome ?? "";
  const reasons = decision.reasons ?? [];
  const state = outcome === "accepted" ? "accepted" : `${outcome}${reasons[0] ? ` — ${reasons[0]}` : ""}`;
  const material = decision.measured_material;
  const blocks: SurfaceBlock[] = [
    { kind: "callout", tone: settlementToneForOutcome(outcome), text: truncate(`Criterion ${critId} ${state}`) },
    { kind: "text", text: truncate(`criterion ${critId} (${kind})`) },
    {
      kind: "keyValues",
      entries: kv([
        { key: "criterion", value: critId },
        { key: "kind", value: kind },
        { key: "disposition", value: outcome || undefined },
        { key: "decision", value: decision.decision_id || undefined },
        { key: "reasons", value: reasons.length > 0 ? reasons.join("; ") : undefined },
        { key: "exclusions", value: decision.exclusions && decision.exclusions.length > 0 ? decision.exclusions.join("; ") : undefined },
        // Workshop fold facts this record does not carry: explicit unknown, never borrowed.
        { key: "required", value: "unknown" },
        { key: "settled", value: "unknown" },
        { key: "verified", value: "unknown" },
        { key: "humanClosed", value: "unknown" },
        { key: "superseded", value: "unknown" },
        { key: "rung", value: "unknown" },
        { key: "exit", value: outcome !== "" && outcome !== "accepted" ? `${capitalise(outcome)}${reasons.length > 0 ? `: ${reasons.join("; ")}` : ""}` : undefined },
        { key: "attempt", value: decision.attempt_id || undefined },
        { key: "invocation", value: "unknown" },
        { key: "observation", value: decision.observation?.identity || undefined },
        { key: "observationRevision", value: decision.observation?.revision || undefined },
        { key: "operations", value: decision.operation_receipts.length > 0 ? decision.operation_receipts.join(", ") : undefined },
        { key: "material", value: material?.identity ? `${material.identity}@${material.revision}` : undefined },
        { key: "task", value: taskId || undefined },
        { key: "taskRevision", value: decision.task?.revision || undefined },
        { key: "contractRevision", value: decision.contract?.revision || undefined },
        { key: "criterionRevision", value: decision.criterion?.revision || undefined },
        // The verified Case Assignment and its Execution Episode, lexically distinct keys (#226).
        { key: "caseAssignment", value: input.assignment?.assignment_id || undefined },
        { key: "episode", value: input.assignment?.episode_ref || undefined },
      ]),
    },
  ];
  const refBlock = (id: string | undefined, label: string): SurfaceBlock | undefined => (id ? { kind: "reference", refId: id, label: `${label} ${id}` } : undefined);
  for (const b of [
    refBlock(decision.attempt_id || undefined, "attempt"),
    refBlock(decision.observation?.identity || undefined, "observation"),
    ...decision.operation_receipts.map((id) => refBlock(id, "operation")),
  ]) {
    if (b) blocks.push(b);
  }
  const references: SemanticRef[] = [];
  const cRef = criterionPinnedRef({ taskId, criterionId: critId, criterionRevision: decision.criterion?.revision ?? "", digest: decision.criterion_digest });
  if (cRef) references.push(cRef);
  const mRef = materialPinnedRef(material);
  if (mRef) references.push(mRef);
  const oRef = observationPinnedRef({ observationId: decision.observation?.identity ?? "", repoId: decision.observation_repo, digest: decision.observation_digest });
  if (oRef) references.push(oRef);
  const aRef = assignmentPinnedRef({ assignmentId: input.assignment?.assignment_id ?? "", bindingDigest: input.assignment?.binding_digest });
  if (aRef) references.push(aRef);
  return {
    schemaVersion: "cognate.surface/2",
    surfaceId: `horizon:settlement:${input.runId}:${decision.attempt_id || decision.decision_id}`,
    owner: "horizon",
    references,
    blocks,
    operations: [{ id: "inspect-evidence", label: "Inspect evidence", referentKind: "evidence" }],
  };
}

/** One run's settlement view: a decision envelope, or the explicit no-decision state. */
export type SettlementRunView =
  | { readonly state: "decision"; readonly runId: string; readonly envelope: SurfaceEnvelope; readonly projection: SurfaceProjection }
  | { readonly state: "no-decision"; readonly runId: string };

export function settlementViewForRun(run: {
  readonly run_id: string;
  readonly criterion_decision?: SettlementDecisionFacts | null;
  readonly assignment?: { readonly assignment_id: string; readonly binding_digest: string; readonly episode_ref?: string };
}): SettlementRunView {
  if (!run.criterion_decision) return { state: "no-decision", runId: run.run_id };
  return {
    state: "decision",
    runId: run.run_id,
    envelope: settlementEnvelope({ runId: run.run_id, decision: run.criterion_decision, ...(run.assignment ? { assignment: run.assignment } : {}) }),
    projection: settlementProjection(run.criterion_decision),
  };
}

// ---- historical payload dispatch ----

export type DecodedSurface =
  | { readonly kind: "shared"; readonly outcome: SurfaceReadOutcome }
  | { readonly kind: "legacy-horizon"; readonly schema: string; readonly result: ParseSurfaceResult; readonly raw: unknown };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Route one stored payload to its reader: legacy Horizon panel documents (`horizon.surface/3`
 * or `/2`) go to the existing grammar parser, labelled read-only legacy by the host; everything
 * else goes to the shared versioned reader, which migrates /1 and /0 and renders unsupported
 * or malformed material as visible unavailable carrying its historic payload.
 */
export function decodeSurfacePayload(raw: unknown): DecodedSurface {
  if (isRecord(raw) && typeof raw.schema === "string" && (raw.schema === SURFACE_SCHEMA || raw.schema === SURFACE_SCHEMA_PREVIOUS)) {
    return { kind: "legacy-horizon", schema: raw.schema, result: parseSurface(raw), raw };
  }
  return { kind: "shared", outcome: readSurface(raw) };
}
