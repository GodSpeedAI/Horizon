/**
 * Durable device-decide state (#141 S4): the request a phone proved over, and the outcome its
 * execution recorded.
 *
 * A device P2 decision is a two-phase ceremony on the phone remote (R1/R2): start opens a
 * pending-proof record whose operation digest covers the exact card, choice, preview and
 * reason; the phone signs that digest with a user-verified passkey assertion; finish verifies
 * the proof, confirms the pending record once, and executes through the same decide executor
 * the desk uses. The request row written at start is what finish re-derives the effect from —
 * the pending descriptor alone carries only the digest, never the parameters — and the outcome
 * row written after execution is what a replayed finish answers with, so a retry can never
 * dispatch the effect twice. Both rows are scoped to the tenant and written before the effect
 * they describe can run again.
 */
import type { DurableStore, Json } from "@godspeedai/cognate-events";

export const DEVICE_DECIDE_COLLECTION = "horizon-remote-decides";
export const DEVICE_DECIDE_OUTCOME_COLLECTION = "horizon-remote-decide-outcomes";

/**
 * The only operations a device session may decide (#141 R1): the catalog's P2 device rows.
 * Escalation approvals (`device.approval.*`, P3), case-task approvals (`case.task.decide`,
 * P3) and both settlement rows stay refused for devices with no exception, so this list is
 * checked at start (by resolving the card) and again at finish (against the pending record).
 */
export const DEVICE_DECIDE_OPERATIONS = ["device.lesson.decide", "device.case.task.complete"] as const;
export type DeviceDecideOperation = (typeof DEVICE_DECIDE_OPERATIONS)[number];

/** The desk operation each device row performs through the shared decide executor. */
export const DEVICE_DECIDE_TARGETS: Readonly<Record<DeviceDecideOperation, "lesson.decide" | "case.task.complete">> = {
  "device.lesson.decide": "lesson.decide",
  "device.case.task.complete": "case.task.complete",
};

export function isDeviceDecideOperation(operation: string): operation is DeviceDecideOperation {
  return (DEVICE_DECIDE_OPERATIONS as readonly string[]).includes(operation);
}

export interface DeviceDecideRequest {
  readonly pending_id: string;
  readonly tenant: string;
  /** The enrolled phone device that started this decision: attribution beside the operator, never the actor. */
  readonly device_id: string;
  readonly operation: DeviceDecideOperation;
  readonly card_id: string;
  readonly choice: string;
  readonly preview_code: string;
  readonly records: readonly { readonly ref: string; readonly expected_digest: string }[];
  readonly reason: string | null;
  /** The keeper request id computed at start for a case completion, so a reconcile retry replays the same attempt. */
  readonly keeper_request_id?: string;
  readonly created_at: string;
  readonly expires_at: string;
}

/** The recorded answer to a finish: status and body, replayed verbatim to a retry. */
export interface DeviceDecideOutcome {
  readonly pending_id: string;
  readonly tenant: string;
  /** The device that started (and therefore owns) this decision; replay requires the same device. */
  readonly device_id?: string;
  readonly status: number;
  readonly body: {
    readonly ok: boolean;
    readonly code: string;
    readonly message: string;
    readonly operation?: string;
    readonly pending_id: string;
  };
  readonly recorded_at: string;
}

export async function addDeviceDecideRequest(store: DurableStore, request: DeviceDecideRequest): Promise<void> {
  await store.commit({
    appends: [],
    records: [{ collection: DEVICE_DECIDE_COLLECTION, id: request.pending_id, expectedVersion: 0, value: request as unknown as { readonly [key: string]: Json } }],
  });
}

export async function deviceDecideRequestOf(store: DurableStore, pendingId: string): Promise<DeviceDecideRequest | null> {
  const row = await store.getRecord(DEVICE_DECIDE_COLLECTION, pendingId);
  return row === undefined ? null : (row.value as unknown as DeviceDecideRequest);
}

export type AddOutcomeResult = { readonly recorded: true } | { readonly recorded: false; readonly existing: DeviceDecideOutcome | null };

/**
 * Records the outcome once. A failed insert is distinguished from a verified existing
 * receipt: on failure the stored row is re-read, so the caller can tell "already recorded,
 * replay that" from "nothing durable was written" and must not report a durable result in
 * the second case.
 */
export async function addDeviceDecideOutcome(store: DurableStore, outcome: DeviceDecideOutcome): Promise<AddOutcomeResult> {
  try {
    await store.commit({
      appends: [],
      records: [{ collection: DEVICE_DECIDE_OUTCOME_COLLECTION, id: outcome.pending_id, expectedVersion: 0, value: outcome as unknown as { readonly [key: string]: Json } }],
    });
    return { recorded: true };
  } catch {
    const existing = await deviceDecideOutcomeOf(store, outcome.pending_id).catch(() => null);
    return { recorded: false, existing };
  }
}

export async function deviceDecideOutcomeOf(store: DurableStore, pendingId: string): Promise<DeviceDecideOutcome | null> {
  const row = await store.getRecord(DEVICE_DECIDE_OUTCOME_COLLECTION, pendingId);
  return row === undefined ? null : (row.value as unknown as DeviceDecideOutcome);
}
