/**
 * The desk conversation's durable side (stage 8, design 3.1 and 4): one record per row in `horizon-conversation`, in the same
 * store as the notes. It is a read model that points at the case keeper, the record keeper and the notes; it holds plain words and
 * references, never raw answers, error text or keys. Rows are private to (organization, operator), like notes.
 */
import { randomUUID } from "node:crypto";
import type { DurableStore, Json } from "@godspeedai/cognate-events";
import { answerRowFor, panelRowFor, reduceConversation, tidyRow, waitingForDraft, windowOf, type ConversationRow, type RowKind, type RowRefs, type RowStage, type RowSource, type RowStatus } from "../ui/desk/conversation-model.ts";
import type { Who } from "./notes.ts";

export const CONVERSATION_COLLECTION = "horizon-conversation";

export interface NewRow {
  readonly source: RowSource;
  readonly agent_name?: string | undefined;
  readonly kind: RowKind;
  readonly words: string;
  readonly outcome: string;
  readonly status: RowStatus;
  readonly refs?: RowRefs;
  readonly stages?: readonly RowStage[];
}

let counter = 0;
const rowIdOf = (): string => `row:${String((counter = (counter + 1) % 1_000_000)).padStart(6, "0")}:${randomUUID().slice(0, 8)}`;
const mine = (who: Who, value: { readonly tenant?: unknown; readonly operator?: unknown }): boolean => value.tenant === who.tenant && value.operator === who.operator;
const toJson = (row: ConversationRow, who: Who): { readonly [key: string]: Json } => ({ ...(row as unknown as { [key: string]: Json }), tenant: who.tenant, operator: who.operator });
const fromRecord = (value: Record<string, unknown>): ConversationRow => {
  const { tenant: _t, operator: _o, ...row } = value;
  return row as unknown as ConversationRow;
};

/** All of this person's rows, the newest 200, oldest first. */
export async function listConversation(store: DurableStore, who: Who): Promise<ConversationRow[]> {
  const rows = (await store.listRecords(CONVERSATION_COLLECTION, { tenant: who.tenant })).filter((r) => mine(who, r.value)).map((r) => fromRecord(r.value));
  return windowOf(rows);
}

/** The newest row that `of` picks, however far back: what a person sees is a window, what was recorded is not. */
export async function latestRow(store: DurableStore, who: Who, of: (row: ConversationRow) => boolean): Promise<ConversationRow | undefined> {
  return windowOf((await everyRow(store, who)).filter(of)).at(-1);
}

async function everyRow(store: DurableStore, who: Who): Promise<ConversationRow[]> {
  return (await store.listRecords(CONVERSATION_COLLECTION, { tenant: who.tenant })).filter((r) => mine(who, r.value)).map((r) => fromRecord(r.value));
}

/**
 * A new row as a record, for a commit that also changes other records (the reassign of a question writes its row in the same
 * commit as the change). Always a new row: nothing is matched or updated in place.
 */
export function newRowRecord(who: Who, input: NewRow, now: Date): { readonly collection: string; readonly id: string; readonly expectedVersion: number; readonly value: { readonly [key: string]: Json } } {
  const row = tidyRow({ row_id: rowIdOf(), at: now.toISOString(), source: input.source, ...(input.agent_name === undefined ? {} : { agent_name: input.agent_name }), kind: input.kind, words: input.words, outcome: input.outcome, status: input.status, refs: input.refs ?? {}, ...(input.stages === undefined ? {} : { stages: input.stages }) });
  return { collection: CONVERSATION_COLLECTION, id: row.row_id, expectedVersion: 0, value: toJson(row, who) };
}

/** One row write, as a record for a commit: the row as it will be stored, and the record that stores it. */
export interface RowWrite {
  readonly row: ConversationRow;
  readonly record: { readonly collection: string; readonly id: string; readonly expectedVersion: number; readonly value: { readonly [key: string]: Json } };
}

async function recordFor(store: DurableStore, who: Who, row: ConversationRow): Promise<RowWrite["record"]> {
  const current = await store.getRecord(CONVERSATION_COLLECTION, row.row_id);
  return { collection: CONVERSATION_COLLECTION, id: row.row_id, expectedVersion: current?.version ?? 0, value: toJson(row, who) };
}

/**
 * The write that adds a row, without storing it. A panel row for a panel that already has one updates that row in place; a hand off
 * preview for a draft that already has a waiting preview updates that one. A commit that also changes other records uses this record.
 */
export async function planAppend(store: DurableStore, who: Who, input: NewRow, now: Date): Promise<RowWrite> {
  const at = now.toISOString();
  const fresh = tidyRow({ row_id: rowIdOf(), at, source: input.source, ...(input.agent_name === undefined ? {} : { agent_name: input.agent_name }), kind: input.kind, words: input.words, outcome: input.outcome, status: input.status, refs: input.refs ?? {}, ...(input.stages === undefined ? {} : { stages: input.stages }) });
  const rows = await everyRow(store, who);
  const same = panelRowFor(rows, fresh) ?? answerRowFor(rows, fresh) ?? (fresh.refs.draft_id !== undefined && fresh.status === "waiting" ? waitingForDraft(rows, fresh.refs.draft_id) : undefined);
  if (same !== undefined) {
    const next = same.kind === "answer" ? { ...same, words: fresh.words, outcome: fresh.outcome, status: fresh.status, refs: { ...same.refs, ...fresh.refs } } : same.kind === "panel" ? reduceConversation([same], { type: "append", row: fresh })[0]! : { ...same, at, words: fresh.words, outcome: fresh.outcome, refs: { ...same.refs, ...fresh.refs } };
    return { row: next, record: await recordFor(store, who, next) };
  }
  return { row: fresh, record: await recordFor(store, who, fresh) };
}

/**
 * Add a row. A panel row for a panel that already has one updates that row in place; a hand off preview for a draft that already
 * has a waiting preview updates that one. Returns the row as stored.
 */
export async function appendRow(store: DurableStore, who: Who, input: NewRow, now: Date): Promise<ConversationRow> {
  const planned = await planAppend(store, who, input, now);
  await store.commit({ appends: [], records: [planned.record] });
  return planned.row;
}

/** The write that changes one row's status and outcome, without storing it. Null when the row is not this person's or not there. */
export async function planUpdate(store: DurableStore, who: Who, rowId: string, change: { readonly status?: RowStatus; readonly outcome?: string; readonly stages?: readonly RowStage[]; readonly refs?: RowRefs }): Promise<RowWrite | null> {
  const found = await store.getRecord(CONVERSATION_COLLECTION, rowId);
  if (found === undefined || !mine(who, found.value)) return null;
  const next = reduceConversation([fromRecord(found.value)], { type: "update", row_id: rowId, ...change })[0]!;
  return { row: next, record: { collection: CONVERSATION_COLLECTION, id: rowId, expectedVersion: found.version, value: toJson(next, who) } };
}

/** Change the status and outcome of one row. Returns the row, or null when it is not this person's or not there. */
export async function updateRow(store: DurableStore, who: Who, rowId: string, change: { readonly status?: RowStatus; readonly outcome?: string; readonly stages?: readonly RowStage[]; readonly refs?: RowRefs }): Promise<ConversationRow | null> {
  const planned = await planUpdate(store, who, rowId, change);
  if (planned === null) return null;
  await store.commit({ appends: [], records: [planned.record] });
  return planned.row;
}

/** The waiting preview of one draft, if there is one. */
export async function waitingRowForDraft(store: DurableStore, who: Who, draftId: string): Promise<ConversationRow | undefined> {
  return waitingForDraft(await everyRow(store, who), draftId);
}

/** Settle a draft's waiting preview row (done or refused); with none waiting, add a row so the move is still on record.
 *  Either way the fallback's refs land on the row: on the waiting preview they merge into its refs
 *  (the verified assignment refs of a delegated send beside the preview's own), never replace them. */
export async function settleDraftRow(store: DurableStore, who: Who, draftId: string, status: "done" | "refused" | "partial", outcome: string, fallback: NewRow, now: Date, stages?: readonly RowStage[]): Promise<ConversationRow> {
  const waiting = await waitingRowForDraft(store, who, draftId);
  if (waiting !== undefined) return (await updateRow(store, who, waiting.row_id, { status, outcome, refs: { ...fallback.refs, draft_id: draftId }, ...(stages === undefined ? {} : { stages }) }))!;
  return appendRow(store, who, { ...fallback, status, outcome, refs: { ...fallback.refs, draft_id: draftId }, ...(stages === undefined ? {} : { stages }) }, now);
}

/** Turn a waiting proposal into a discarded one (human only). Only a waiting hand off row can be discarded. */
export async function discardRow(store: DurableStore, who: Who, rowId: string): Promise<{ readonly ok: true; readonly row: ConversationRow } | { readonly ok: false; readonly status: number; readonly message: string }> {
  const found = await store.getRecord(CONVERSATION_COLLECTION, rowId);
  if (found === undefined || !mine(who, found.value)) return { ok: false, status: 404, message: "That row could not be found." };
  const row = fromRecord(found.value);
  if (row.status !== "waiting" || (row.kind !== "handoff" && row.kind !== "handoff-proposal")) return { ok: false, status: 409, message: "Only a suggestion that is still waiting can be discarded." };
  return { ok: true, row: (await updateRow(store, who, rowId, { status: "refused", outcome: "Discarded by you. Nothing was sent." }))! };
}

/** The panel's own row, if it has one, and the answer row for one question. */
export async function panelRowOf(store: DurableStore, who: Who, panelId: string): Promise<ConversationRow | undefined> {
  return panelRowFor(await everyRow(store, who), { kind: "panel", refs: { panel_id: panelId } });
}
export async function answerRowOf(store: DurableStore, who: Who, panelId: string, askId: string): Promise<ConversationRow | undefined> {
  return answerRowFor(await everyRow(store, who), { kind: "answer", refs: { panel_id: panelId, ask_id: askId } });
}
