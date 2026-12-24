/** How one person laid out the notes of one case (REQ-DESK-001): three ordered columns of note ids, and nothing of the notes. */
import type { ConnectionView } from "./connection.ts";

export const BOARD_COLUMNS = 3;
export type Columns = readonly (readonly string[])[];
export const NO_COLUMNS: Columns = Array.from({ length: BOARD_COLUMNS }, () => []);

export interface Spot {
  readonly column: number;
  readonly index: number;
}
export function spotOf(columns: Columns, noteId: string): Spot | null {
  for (const [column, ids] of columns.entries()) {
    const index = ids.indexOf(noteId);
    if (index !== -1) return { column, index };
  }
  return null;
}
/** The note at `to`, counted without the note itself; `null` takes it off. An index past the end is the end. */
export function placed(columns: Columns, noteId: string, to: Spot | null): Columns {
  const rest = columns.map((ids) => ids.filter((id) => id !== noteId));
  if (to === null) return rest;
  return rest.map((ids, column) => (column === to.column ? [...ids.slice(0, to.index), noteId, ...ids.slice(to.index)] : ids));
}

export type BoardItem =
  | { readonly note_id: string; readonly available: true; readonly rev: number; readonly words: string; readonly has_source: boolean; /** What of it can be connected: its passages and the references of its sources. */ readonly passages: readonly string[]; readonly sources: readonly string[] }
  | { readonly note_id: string; readonly available: false };
export interface Board {
  readonly case_ref: string;
  readonly title: string;
  readonly rev: number;
  readonly columns: Columns;
  /** Every placed note. One that is no longer on the case, or cannot be read, has no words. */
  readonly items: readonly BoardItem[];
  /** Notes on the case that are not placed. */
  readonly waiting: readonly BoardItem[];
  readonly connections: readonly ConnectionView[];
  /** Stands for the person, so a browser does not resume someone else's work. It names nobody. */
  readonly owner: string;
}
