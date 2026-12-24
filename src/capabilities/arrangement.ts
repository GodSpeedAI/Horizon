/**
 * The saved arrangement of a case's notes (#79). One record for each tenant, person and case. Placing a note never
 * touches the note; access to the case and to every note is asked again at each read and each placement.
 */
import { passagesOf, referenceOf } from "../domain/document.ts";
import { connectionsOf } from "./connections.ts";
import { createHash } from "node:crypto";
import type { DurableStore } from "@godspeedai/cognate-events";
import { z } from "zod";
import { BOARD_COLUMNS, NO_COLUMNS, placed, spotOf, type Board, type BoardItem, type Columns } from "../domain/arrangement.ts";
import { NoteRefused, listCase, type NoteView } from "./notes.ts";

export const ARRANGEMENT_COLLECTION = "horizon-arrangements";
const MAX_ITEMS = 500;

export interface ArrangementPorts {
  readonly store: DurableStore;
  readonly who: { readonly tenant: string; readonly operator: string };
  readonly now: () => Date;
  /** The case if this person may open it now. */
  readonly caseOf: (caseRef: string) => Promise<{ readonly title: string } | null>;
}

export const BoardReadInput = z
  .object({
    case_ref: z.string().min(1).max(200),
  })
  .strict();
export const BoardPlaceInput = z
  .object({
    case_ref: z.string().min(1).max(200),
    note_id: z.string().min(1).max(100),
    column: z.number().int().min(0).max(BOARD_COLUMNS - 1).nullable(),
    index: z.number().int().min(0).max(MAX_ITEMS),
    expected_rev: z.number().int().min(0),
  })
  .strict();

export const BOARD_CHANGED_WORDS = "The arrangement was changed on another screen, so nothing was moved. This is how it is now.";
const NO_CASE_WORDS = "That case could not be found, or you can no longer open it.";

const keyOf = (ports: ArrangementPorts, caseRef: string): string => JSON.stringify([ports.who.tenant, ports.who.operator, caseRef]);

async function saved(ports: ArrangementPorts, caseRef: string): Promise<{ readonly version: number; readonly rev: number; readonly columns: Columns }> {
  const row = await ports.store.getRecord(ARRANGEMENT_COLLECTION, keyOf(ports, caseRef));
  if (row === undefined) return { version: 0, rev: 0, columns: NO_COLUMNS };
  return { version: row.version, rev: Number(row.value.rev), columns: row.value.columns as unknown as Columns };
}

const itemOf = (note: NoteView): BoardItem => ({ note_id: note.note_id, available: true, rev: note.rev, words: note.body.slice(0, 280), has_source: note.source !== undefined, passages: passagesOf(note.body), sources: note.sources.map(referenceOf) });

function boardOf(ports: ArrangementPorts, caseRef: string, title: string, rev: number, columns: Columns, notes: readonly NoteView[], connections: Board["connections"]): Board {
  const known = new Map(notes.map((note) => [note.note_id, itemOf(note)]));
  return {
    case_ref: caseRef,
    title,
    rev,
    columns,
    items: columns.flat().map((note_id) => known.get(note_id) ?? { note_id, available: false }),
    connections,
    waiting: notes.filter((note) => spotOf(columns, note.note_id) === null).map(itemOf),
    owner: createHash("sha256").update(JSON.stringify([ports.who.tenant, ports.who.operator])).digest("hex").slice(0, 16),
  };
}

export async function readBoard(ports: ArrangementPorts, input: unknown): Promise<Board> {
  const asked = BoardReadInput.safeParse(input);
  const found = asked.success ? await ports.caseOf(asked.data.case_ref) : null;
  if (!asked.success || found === null) throw new NoteRefused(NO_CASE_WORDS);
  const { case_ref } = asked.data;
  const now = await saved(ports, case_ref);
  const notes = await listCase(ports.store, ports.who, case_ref);
  return boardOf(ports, case_ref, found.title, now.rev, now.columns, notes, await connectionsOf(ports, case_ref, notes));
}

export async function placeOnBoard(ports: ArrangementPorts, input: unknown): Promise<Board> {
  const asked = BoardPlaceInput.safeParse(input);
  if (!asked.success) throw new NoteRefused("That move could not be read. Nothing was moved.");
  const { case_ref, note_id, column, index, expected_rev } = asked.data;
  const found = await ports.caseOf(case_ref);
  if (found === null) throw new NoteRefused(`${NO_CASE_WORDS} Nothing was moved.`);
  const before = await saved(ports, case_ref);
  if (before.rev !== expected_rev) throw new NoteRefused(BOARD_CHANGED_WORDS);
  const notes = await listCase(ports.store, ports.who, case_ref);
  // Taking a note off needs only that it is there: it may no longer be readable.
  const allowed = column === null ? spotOf(before.columns, note_id) !== null : notes.some((note) => note.note_id === note_id);
  if (!allowed) throw new NoteRefused("That note is not on this case, or could not be found. Nothing was moved.");
  const columns = placed(before.columns, note_id, column === null ? null : { column, index });
  if (columns.flat().length > MAX_ITEMS) throw new NoteRefused("This arrangement is full. Take something off first.");
  if (JSON.stringify(columns) === JSON.stringify(before.columns)) return boardOf(ports, case_ref, found.title, before.rev, before.columns, notes, await connectionsOf(ports, case_ref, notes));
  const rev = before.rev + 1;
  try {
    await ports.store.commit({
      appends: [],
      records: [{ collection: ARRANGEMENT_COLLECTION, id: keyOf(ports, case_ref), expectedVersion: before.version, value: { ...ports.who, case_ref, rev, columns: columns.map((ids) => [...ids]), at: ports.now().toISOString() } }],
    });
  } catch (error) {
    if ((await saved(ports, case_ref)).rev !== before.rev) throw new NoteRefused(BOARD_CHANGED_WORDS);
    throw error;
  }
  // Read again: a note or the case may have gone while this was saved, and then its words are not in the answer.
  // A note taken off the case meanwhile leaves only its id behind, as when it is taken off after being placed.
  try {
    return await readBoard(ports, { case_ref });
  } catch (error) {
    if (error instanceof NoteRefused) throw new NoteRefused(`The move was saved. ${error.message}`);
    throw error;
  }
}
