/**
 * Connections between two notes on a case (#82, REQ-DESK-005): one current record for each pair, with the basis a person
 * last reviewed. It holds ids, places and a label, never the words of a note. Removing one marks it, and touches nothing else.
 */
import type { DurableStore } from "@godspeedai/cognate-events";
import { z } from "zod";
import { becauseOf, canFollow, matched, wordsOf, type Assessment, type ConnectionView, type EndView, type Scope } from "../domain/connection.ts";
import { passagesOf, referenceOf } from "../domain/document.ts";
import type { ArrangementPorts } from "./arrangement.ts";
import { getNote, listCase, NoteRefused, type NoteView } from "./notes.ts";

export const CONNECTION_COLLECTION = "horizon-connections";
export const CONNECTION_CHANGED_WORDS = "This connection was changed on another screen. Nothing was saved. It is now shown as it is.";
const NO_CASE_WORDS = "That case could not be found, or you can no longer open it. Nothing was saved.";
const LABEL_MAX = 80;

const CONNECTION_ID = /^connection:[0-9a-f-]{36}$/;

export const ConnectionSaveInput = z
  .object({
    case_ref: z.string().min(1).max(300),
    /** The connection to review, or the id that the screen chose for a new one, so a repeated request makes no second. */
    connection_id: z.string().regex(CONNECTION_ID),
    /** The revision of the connection the person has in front of them; 0 for a new one. */
    expected_rev: z.number().int().min(0),
    /** Left out in a review, the label stays as it is. */
    label: z.string().trim().min(1).max(LABEL_MAX).optional(),
    follow: z.boolean(),
    assessment: z.enum(["none", "holds", "material", "contradicts"]),
    first_note: z.string().min(1).max(100),
    first_rev: z.number().int().min(1),
    first_passage: z.number().int().min(0).optional(),
    first_reference: z.string().min(1).max(900).optional(),
    second_note: z.string().min(1).max(100),
    second_rev: z.number().int().min(1),
    second_passage: z.number().int().min(0).optional(),
    second_reference: z.string().min(1).max(900).optional(),
  })
  .strict();
export type ConnectionSaveInput = z.infer<typeof ConnectionSaveInput>;

export const ConnectionRemoveInput = z
  .object({
    case_ref: z.string().min(1).max(300),
    connection_id: z.string().min(1).max(100),
    expected_rev: z.number().int().min(1),
  })
  .strict();

interface End {
  readonly note_id: string;
  readonly rev: number;
  readonly scope: Scope;
}
interface Saved {
  readonly connection_id: string;
  readonly tenant: string;
  readonly operator: string;
  readonly case_ref: string;
  readonly rev: number;
  readonly label: string;
  readonly follow: boolean;
  readonly first: End;
  readonly second: End;
  readonly assessment: Assessment;
  readonly reviewed_by: string;
  readonly reviewed_at: string;
  readonly removed: boolean;
  /** Connections of this pair that were removed. None of them comes back. */
  readonly earlier: readonly string[];
}
type Row = { readonly id: string; readonly version: number; readonly value: Saved };
type Ports = ArrangementPorts;

/** One place for each pair on a case, so the same two are never connected twice, whichever was chosen first. */
const keyOf = (ports: Ports, caseRef: string, one: string, other: string): string => JSON.stringify([ports.who.tenant, ports.who.operator, caseRef, ...[one, other].sort()]);

async function rowsOf(store: DurableStore, ports: Ports, caseRef: string): Promise<Row[]> {
  const rows = (await store.listRecords(CONNECTION_COLLECTION, { tenant: ports.who.tenant, case_ref: caseRef })) as unknown as Row[];
  return rows.filter((row) => row.value.tenant === ports.who.tenant && row.value.operator === ports.who.operator && row.value.case_ref === caseRef);
}

async function endOf(ports: Ports, end: End, notes: ReadonlyMap<string, NoteView>): Promise<EndView> {
  const now = notes.get(end.note_id);
  const reviewed = now === undefined ? null : await getNote(ports.store, ports.who, end.note_id, end.rev);
  if (now === undefined || reviewed === null) return { note_id: end.note_id, scope: end.scope, rev: end.rev, reviewed: null, now: null, title: "Not available", condition: "not_available" };
  const found = matched(reviewed, end.scope, now);
  const source = end.scope.reference !== undefined;
  return {
    note_id: end.note_id,
    scope: end.scope,
    rev: end.rev,
    reviewed: source ? null : wordsOf(reviewed, end.scope),
    now: { rev: now.rev, words: source ? null : found.scope === null ? now.body : wordsOf(now, found.scope), scope: found.scope, passages: passagesOf(now.body), sources: now.sources.map(referenceOf) },
    title: (now.body.split("\n").find((line) => line.trim() !== "") ?? "Note").slice(0, 80),
    condition: found.condition,
  };
}

async function viewOf(ports: Ports, saved: Saved, notes: ReadonlyMap<string, NoteView>): Promise<ConnectionView> {
  const { connection_id, case_ref, rev, label, follow, assessment, reviewed_by, reviewed_at } = saved;
  return { connection_id, case_ref, rev, label, follow, assessment, reviewed_by, reviewed_at, first: await endOf(ports, saved.first, notes), second: await endOf(ports, saved.second, notes) };
}

/** The current connections of a case the caller may open, with the notes the caller may read there now. */
export async function connectionsOf(ports: Ports, caseRef: string, notes: readonly NoteView[]): Promise<ConnectionView[]> {
  const known = new Map(notes.map((note) => [note.note_id, note]));
  const current = (await rowsOf(ports.store, ports, caseRef)).filter((row) => !row.value.removed);
  return Promise.all(current.map((row) => viewOf(ports, row.value, known)));
}

const scopeOf = (passage: number | undefined, reference: string | undefined): Scope => ({ ...(passage === undefined ? {} : { passage }), ...(reference === undefined ? {} : { reference }) });

const BecauseInput = z.object({ case_ref: z.string().min(1).max(300), connection_id: z.string().min(1).max(100), rev: z.number().int().min(1), first_now: z.number().int().min(1), second_now: z.number().int().min(1) }).strict();

/** Whether a proposed action still rests on what the person saw, and is for a step of that case. */
export async function conditionHolds(ports: Ports, because: unknown, cardId: string): Promise<boolean> {
  const asked = BecauseInput.safeParse(because);
  if (!asked.success || !cardId.startsWith(`human:${asked.data.case_ref.replace(/^case:/, "")}:`) || (await ports.caseOf(asked.data.case_ref)) === null) return false;
  const views = await connectionsOf(ports, asked.data.case_ref, await listCase(ports.store, ports.who, asked.data.case_ref));
  const view = views.find((one) => one.connection_id === asked.data.connection_id);
  return view !== undefined && JSON.stringify(becauseOf(view)) === JSON.stringify(asked.data);
}

/** Saves a new connection, or another basis, label or assessment of one: always what the person had on the screen. */
export async function saveConnection(ports: Ports, input: unknown): Promise<ConnectionView> {
  const asked = ConnectionSaveInput.safeParse(input);
  if (!asked.success) throw new NoteRefused(`A connection needs two items and a label of up to ${LABEL_MAX} characters. Nothing was saved.`);
  const wish = asked.data;
  if ((await ports.caseOf(wish.case_ref)) === null) throw new NoteRefused(NO_CASE_WORDS);
  if (wish.first_note === wish.second_note) throw new NoteRefused("Choose two different items. Nothing was saved.");
  const notes = await listCase(ports.store, ports.who, wish.case_ref);
  const ends: End[] = [
    { note_id: wish.first_note, rev: wish.first_rev, scope: scopeOf(wish.first_passage, wish.first_reference) },
    { note_id: wish.second_note, rev: wish.second_rev, scope: scopeOf(wish.second_passage, wish.second_reference) },
  ];
  for (const end of ends) {
    if (!notes.some((note) => note.note_id === end.note_id)) throw new NoteRefused("One of the items is not on this case, or could not be found. Nothing was saved.");
    const wording = await getNote(ports.store, ports.who, end.note_id, end.rev);
    if (wording === null || (end.scope.passage !== undefined && end.scope.reference !== undefined) || wordsOf(wording, end.scope) === null) throw new NoteRefused("The chosen part is not in that wording. Nothing was saved.");
  }
  if (wish.follow && !canFollow(ends[0]!.scope, ends[1]!.scope)) throw new NoteRefused("A source is one observation, so its changes cannot be followed. Nothing was saved.");

  const id = keyOf(ports, wish.case_ref, wish.first_note, wish.second_note);
  const row = (await ports.store.getRecord(CONNECTION_COLLECTION, id)) as unknown as Row | undefined;
  const current = row !== undefined && !row.value.removed ? row.value : null;
  const basis = JSON.stringify([current?.first, current?.second]);
  const seen = async (which: Saved): Promise<ConnectionView> => viewOf(ports, which, new Map((await listCase(ports.store, ports.who, wish.case_ref)).map((note) => [note.note_id, note])));
  const earlier = row === undefined ? [] : row.value.removed ? [...row.value.earlier, row.value.connection_id] : row.value.earlier;
  if (wish.expected_rev === 0) {
    if (wish.label === undefined) throw new NoteRefused(`A connection needs two items and a label of up to ${LABEL_MAX} characters. Nothing was saved.`);
    // One id, one pair: a second pair under the same id could not be told apart when one of them is removed.
    if ((await rowsOf(ports.store, ports, wish.case_ref)).some((row) => row.id !== id && (row.value.connection_id === wish.connection_id || row.value.earlier.includes(wish.connection_id)))) throw new NoteRefused("Those two could not be connected. Nothing was saved. Choose the two items again.");
    if (earlier.includes(wish.connection_id)) throw new NoteRefused("This connection was saved and then removed. Nothing was saved. Choose the two items again to connect them anew.");
    if (current !== null && current.connection_id === wish.connection_id && current.rev === 1 && basis === JSON.stringify(ends) && current.label === wish.label && current.follow === wish.follow && current.assessment === wish.assessment) return seen(current);
    if (current !== null) throw new NoteRefused("These two are already connected. Open that connection to change it. Nothing was saved.");
  } else if (current === null || current.connection_id !== wish.connection_id || current.rev !== wish.expected_rev || current.first.note_id !== wish.first_note) throw new NoteRefused(CONNECTION_CHANGED_WORDS);
  // Another label or following is no new judgement: who judged, and when, stays.
  const judged = current === null || basis !== JSON.stringify(ends) || current.assessment !== wish.assessment;
  const saved: Saved = {
    connection_id: wish.connection_id,
    ...ports.who,
    case_ref: wish.case_ref,
    rev: (current?.rev ?? 0) + 1,
    label: wish.label ?? current!.label,
    follow: wish.follow,
    first: ends[0]!,
    second: ends[1]!,
    assessment: wish.assessment,
    reviewed_by: judged ? ports.who.operator : current!.reviewed_by,
    reviewed_at: judged ? ports.now().toISOString() : current!.reviewed_at,
    removed: false,
    earlier,
  };
  await commit(ports, id, row, saved);
  return seen(saved);
}

export async function removeConnection(ports: Ports, input: unknown): Promise<void> {
  const asked = ConnectionRemoveInput.safeParse(input);
  if (!asked.success) throw new NoteRefused("That connection could not be found. Nothing was removed.");
  if ((await ports.caseOf(asked.data.case_ref)) === null) throw new NoteRefused(NO_CASE_WORDS);
  const row = (await rowsOf(ports.store, ports, asked.data.case_ref)).find((one) => one.value.connection_id === asked.data.connection_id);
  if (row === undefined) throw new NoteRefused("That connection could not be found. Nothing was removed.");
  if (row.value.removed) return; // asked again after a lost answer
  if (row.value.rev !== asked.data.expected_rev) throw new NoteRefused(CONNECTION_CHANGED_WORDS);
  await commit(ports, row.id, row, { ...row.value, rev: row.value.rev + 1, removed: true });
}

async function commit(ports: Ports, id: string, before: Row | undefined, saved: Saved): Promise<void> {
  try {
    await ports.store.commit({ appends: [], records: [{ collection: CONNECTION_COLLECTION, id, expectedVersion: before?.version ?? 0, value: JSON.parse(JSON.stringify(saved)) }] });
  } catch (error) {
    const now = await ports.store.getRecord(CONNECTION_COLLECTION, id);
    if ((now?.version ?? 0) !== (before?.version ?? 0)) throw new NoteRefused(CONNECTION_CHANGED_WORDS);
    throw error;
  }
}
