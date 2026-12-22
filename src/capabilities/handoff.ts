/**
 * Hand off (design 5.3, 7): words become one step in a case. A draft has one `draftId` (a UUID) from the moment it starts until the
 * step is added; it is kept in `horizon-ui-state` as `draft:<tenant>:<operator>`, so a restart gives the same id back. The id makes
 * the request number `handoff:<draftId>` and the step's own id, so sending the same draft again can never add a second step.
 */
import type { AssignRequest } from "../adapters/workshop.ts";
import type { AgentRoute } from "./handoff-route.ts";
import { randomBytes, randomUUID } from "node:crypto";
import { RecordConflictError, type DurableStore } from "@godspeedai/cognate-events";
import { UI_STATE_COLLECTION } from "./workspace-records.ts";

export const DRAFT_TEXT_MAX = 2_000;
export type DraftMode = "write" | "find" | "ask" | "handoff";
export interface Draft {
  readonly draftId: string;
  readonly text: string;
  readonly mode: DraftMode;
  /** The W3C `traceparent` minted when this draft was made (SEA-Forge#142 R2): one per draft,
   *  kept in the draft row and reused when the same draft is retried. A new draft gets a new one. */
  readonly traceparent?: string;
}

/**
 * A W3C `traceparent` (`00-<32 hex trace-id>-<16 hex span-id>-01`) from cryptographic randomness.
 * Both ids are non-zero, as the format requires. Minted once per draft, never per send.
 */
export function mintTraceparent(bytes: (size: number) => Buffer = randomBytes): string {
  const nonZero = (size: number, zero: string): string => {
    for (;;) {
      const value = bytes(size).toString("hex");
      if (value !== zero) return value;
    }
  };
  return `00-${nonZero(16, "0".repeat(32))}-${nonZero(8, "0".repeat(16))}-01`;
}

const draftKey = (tenant: string, operator: string): string => `draft:${tenant}:${operator}`;
const MODES: readonly string[] = ["write", "find", "ask", "handoff"];

function read(row: { readonly value: Record<string, unknown> } | null): Draft | null {
  const v = row?.value;
  if (v === undefined || typeof v.draftId !== "string" || v.draftId === "") return null;
  return {
    draftId: v.draftId,
    text: typeof v.text === "string" ? v.text : "",
    mode: MODES.includes(String(v.mode)) ? (v.mode as DraftMode) : "write",
    // Kept verbatim and never re-minted on read: a draft has one traceparent for its whole life.
    ...(typeof v.traceparent === "string" && v.traceparent !== "" ? { traceparent: v.traceparent } : {}),
  };
}

/** Writes the draft over the one with the id `over` (null: over none). False, and nothing written, when another draft is there. */
async function put(store: DurableStore, tenant: string, operator: string, draft: Draft, over: string | null): Promise<boolean> {
  // Quick writes can collide on the version; a retry reads the newer version and writes over it.
  for (let attempt = 1; ; attempt += 1) {
    const current = await store.getRecord(UI_STATE_COLLECTION, draftKey(tenant, operator));
    if ((read(current as never)?.draftId ?? null) !== over) return false;
    try {
      await store.commit({ appends: [], records: [{ collection: UI_STATE_COLLECTION, id: draftKey(tenant, operator), expectedVersion: current?.version ?? 0, value: { ...draft } }] });
      return true;
    } catch (error) {
      if (attempt === 5 || !(error instanceof RecordConflictError)) throw error;
    }
  }
}

/** The operator's current draft. A draft is made (and kept) the first time it is asked for. */
export async function currentDraft(store: DurableStore, tenant: string, operator: string): Promise<Draft> {
  const raw = await store.getRecord(UI_STATE_COLLECTION, draftKey(tenant, operator));
  const found = read(raw as never);
  if (found !== null) {
    // A draft kept before trace lines existed gets one now, once: same draft, same traceparent
    // from here on, so a retry of this draft reuses it (SEA-Forge#142 R2).
    if (found.traceparent !== undefined) return found;
    const traced: Draft = { ...found, traceparent: mintTraceparent() };
    // Conditional on the version from THIS read: `put` re-reads the version, so a save that
    // lands after our read would be silently overwritten by this older snapshot. On conflict
    // the winning row (which already carries its traceparent) is returned instead.
    try {
      await store.commit({ appends: [], records: [{ collection: UI_STATE_COLLECTION, id: draftKey(tenant, operator), expectedVersion: raw?.version ?? 0, value: { ...traced } }] });
      return traced;
    } catch {
      return (read((await store.getRecord(UI_STATE_COLLECTION, draftKey(tenant, operator))) as never)) ?? traced;
    }
  }
  const fresh: Draft = { draftId: randomUUID(), text: "", mode: "write", traceparent: mintTraceparent() };
  if (await put(store, tenant, operator, fresh, null)) return fresh;
  return (read((await store.getRecord(UI_STATE_COLLECTION, draftKey(tenant, operator))) as never)) ?? fresh;
}

/** Keeps the text and mode of the draft with this id. Another draft's id is not overwritten. */
export async function saveDraft(store: DurableStore, tenant: string, operator: string, input: { readonly draftId: string; readonly text: string; readonly mode: DraftMode }): Promise<boolean> {
  const current = await currentDraft(store, tenant, operator);
  if (current.draftId !== input.draftId) return false;
  return put(store, tenant, operator, { draftId: current.draftId, text: input.text.slice(0, DRAFT_TEXT_MAX), mode: input.mode, ...(current.traceparent === undefined ? {} : { traceparent: current.traceparent }) }, input.draftId);
}

const sentTraceKey = (tenant: string, operator: string, draftId: string): string => `sent-trace:${tenant}:${operator}:${draftId}`;

/**
 * Keeps a sent draft's traceparent addressable after rotation (SEA-Forge#142): a retry that
 * resends the SAME draft_id after the draft rotated must report the trace line the first
 * response carried, never the replacement draft's. One small record per sent draft.
 */
export async function rememberSentTrace(store: DurableStore, tenant: string, operator: string, draftId: string, traceparent: string): Promise<void> {
  const key = sentTraceKey(tenant, operator, draftId);
  const current = await store.getRecord(UI_STATE_COLLECTION, key);
  await store.commit({ appends: [], records: [{ collection: UI_STATE_COLLECTION, id: key, expectedVersion: current?.version ?? 0, value: { traceparent } }] });
}

export async function sentTraceparent(store: DurableStore, tenant: string, operator: string, draftId: string): Promise<string | undefined> {
  const row = await store.getRecord(UI_STATE_COLLECTION, sentTraceKey(tenant, operator, draftId)) as { readonly value?: Record<string, unknown> } | null;
  const value = row?.value?.["traceparent"];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** What one send of a draft asked for. */
export interface SentHandoff {
  readonly text: string;
  readonly caseId: string;
  /** The finished step a review checks; null when it is not a review. */
  readonly review: string | null;
  /** The version the person looked at. */
  readonly pin: string;
  /** The version of the case once the step was in it, before it was started; null when that was not seen. */
  readonly left: string | null;
  /** Whether the case was started with the step in it. */
  readonly started: boolean;
  /** Who it was sent to; null when no agent was asked for. A repeat of this draft goes to the same one. */
  readonly route: AgentRoute | null;
  /** What an Expert was asked, kept so the same request can be made again under the same identity. */
  readonly agentRequest?: AssignRequest;
}
const sentHandoffKey = (tenant: string, operator: string, draftId: string): string => `sent-handoff:${tenant}:${operator}:${draftId}`;

/**
 * Keeps what a draft asked for, before it is asked, until the case keeper refuses it (`null`). Its step can be in the
 * case although no answer came, so until then the draft's id stands for this request and for no other.
 */
export async function rememberSentHandoff(store: DurableStore, tenant: string, operator: string, draftId: string, sent: SentHandoff | null): Promise<void> {
  const key = sentHandoffKey(tenant, operator, draftId);
  const current = await store.getRecord(UI_STATE_COLLECTION, key);
  await store.commit({ appends: [], records: [{ collection: UI_STATE_COLLECTION, id: key, expectedVersion: current?.version ?? 0, value: { ...(sent ?? {}) } as never }] });
}

export async function sentHandoff(store: DurableStore, tenant: string, operator: string, draftId: string): Promise<SentHandoff | undefined> {
  const value = ((await store.getRecord(UI_STATE_COLLECTION, sentHandoffKey(tenant, operator, draftId))) as { readonly value?: Record<string, unknown> } | null)?.value;
  if (typeof value?.text !== "string" || typeof value.caseId !== "string" || typeof value.pin !== "string") return undefined;
  const asked = value.agentRequest as AssignRequest | undefined;
  return { ...(typeof asked?.caseId === "string" && typeof asked.stepId === "string" && typeof asked.expertId === "string" ? { agentRequest: asked } : {}), text: value.text, caseId: value.caseId, review: typeof value.review === "string" ? value.review : null, pin: value.pin, left: typeof value.left === "string" ? value.left : null, started: value.started === true, route: (value.route as AgentRoute | null | undefined) ?? null };
}

/** Starts a new draft (a new id, and so a new traceparent) only if the draft that was just sent is still the current one. */
export async function nextDraft(store: DurableStore, tenant: string, operator: string, sentDraftId: string): Promise<Draft> {
  const current = await currentDraft(store, tenant, operator);
  if (current.draftId !== sentDraftId) return current;
  const fresh: Draft = { draftId: randomUUID(), text: "", mode: "write", traceparent: mintTraceparent() };
  return (await put(store, tenant, operator, fresh, sentDraftId)) ? fresh : currentDraft(store, tenant, operator);
}

export const handoffRequestId = (draftId: string): string => `handoff:${draftId}`;
export const handoffStepId = (draftId: string): string => `handoff_${draftId.replace(/[^A-Za-z0-9]/g, "")}`;
const VALID_DRAFT_ID = /^[0-9a-fA-F-]{36}$/;
export const validDraftId = (value: unknown): value is string => typeof value === "string" && VALID_DRAFT_ID.test(value);

/** One line to name the step. The whole text is not kept in the plan: the plan holds names, not paragraphs. */
export function stepNameOf(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

/** The step the case keeper is asked to add. The same draft always gives the same step, so a retry is a replay. */
export function handoffItem(draftId: string, text: string, review = false): Record<string, unknown> {
  return {
    plan_item_id: handoffStepId(draftId),
    name: stepNameOf(text),
    item_kind: "human_task",
    // The case keeper refuses a step that says nothing about how it is judged. A handed-off step is judged by a person.
    settlement_criteria: { required_artifacts: [], required_declarations: [], require_approval: true },
    markers: { required: false, review },
  };
}
