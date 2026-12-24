/** S2a: the saved arrangement of a case against a real store. */
import { expect, test } from "bun:test";
import { createMemoryStore } from "@godspeedai/cognate-store-memory";
import { ARRANGEMENT_COLLECTION, placeOnBoard, readBoard, type ArrangementPorts } from "../src/capabilities/arrangement.ts";
import { NOTE_COLLECTION, NOTE_PLACEMENT_COLLECTION, NOTE_REVISION_COLLECTION, removeFromCase, saveNote } from "../src/capabilities/notes.ts";

const me = { tenant: "t", operator: "op-1" };
const CASE = "case:1";
async function world() {
  const store = createMemoryStore();
  const cases = new Set([CASE, "case:2"]);
  const ports = (over: Partial<ArrangementPorts> = {}): ArrangementPorts => ({ store, who: me, now: () => new Date("2026-12-24T10:00:00Z"), caseOf: async (ref) => (cases.has(ref) ? { title: ref } : null), ...over });
  const note = async (body: string, case_ref = CASE, who = me): Promise<string> => (await saveNote(store, { ...who, input: { body, case_ref }, now: new Date(), timeZone: "UTC" })).note_id;
  const ids = [await note("One"), await note("Two"), await note("Three")];
  const place = async (note_id: string, column: number | null, index: number, expected_rev: number, p = ports()) => placeOnBoard(p, { case_ref: CASE, note_id, column, index, expected_rev });
  const all = async (...names: string[]) => JSON.stringify(await Promise.all(names.map((name) => store.listRecords(name, {}))));
  return { store, cases, ports, note, ids, place, all };
}
const NOTES = [NOTE_COLLECTION, NOTE_REVISION_COLLECTION, NOTE_PLACEMENT_COLLECTION];

test("placing, moving and taking off: one revision each, the notes stay as they are", async () => {
  const w = await world();
  const [a, b, c] = w.ids as [string, string, string];
  const before = await w.all(...NOTES);
  await w.place(a, 0, 0, 0);
  await w.place(b, 0, 1, 1);
  await w.place(c, 2, 0, 2);
  expect((await w.place(b, 0, 0, 3)).columns).toEqual([[b, a], [], [c]]);
  expect((await w.place(a, 1, 99, 4)).columns).toEqual([[b], [a], [c]]);
  expect((await w.place(a, 1, 0, 5)).rev).toBe(5); // dropped where it was: nothing new
  const off = await w.place(c, null, 0, 5);
  expect(off).toMatchObject({ rev: 6, columns: [[b], [a], []], waiting: [{ note_id: c }] });
  expect(await readBoard(w.ports(), { case_ref: CASE })).toEqual(off);
  expect(await w.all(...NOTES)).toBe(before);
  expect(await w.all(ARRANGEMENT_COLLECTION)).not.toContain("Two");
});

test("an older revision, or two moves at once: one is saved, the other changes nothing", async () => {
  const w = await world();
  const [a, b] = w.ids as [string, string, string];
  const both = await Promise.allSettled([w.place(a, 0, 0, 0), w.place(b, 1, 0, 0)]);
  expect(both.filter((r) => r.status === "fulfilled").length).toBe(1);
  expect(String((both.find((r) => r.status === "rejected") as PromiseRejectedResult).reason)).toContain("another screen");
  const now = await w.all(ARRANGEMENT_COLLECTION);
  await expect(w.place(b, 0, 0, 0)).rejects.toThrow("another screen");
  expect(await w.all(ARRANGEMENT_COLLECTION)).toBe(now);
});

test("other cases, people, unknown notes and a lost case are refused, and nothing changes", async () => {
  const w = await world();
  const [a] = w.ids as [string, string, string];
  await w.place(a, 0, 0, 0);
  const before = await w.all(ARRANGEMENT_COLLECTION, ...NOTES);
  const elsewhere = await w.note("Elsewhere", "case:2");
  const theirs = await w.note("Theirs", CASE, { ...me, operator: "op-2" });
  const settled = await w.all(ARRANGEMENT_COLLECTION);
  for (const id of [elsewhere, theirs, "note:none"]) await expect(w.place(id, 0, 0, 1)).rejects.toThrow("not on this case");
  await expect(w.place(a, 3, 0, 1)).rejects.toThrow("could not be read");
  for (const who of [{ ...me, operator: "op-2" }, { ...me, tenant: "u" }]) {
    const board = await readBoard(w.ports({ who }), { case_ref: CASE });
    expect(board).toMatchObject({ rev: 0, columns: [[], [], []] });
    expect(JSON.stringify(board)).not.toContain("One");
  }
  w.cases.delete(CASE);
  await expect(readBoard(w.ports(), { case_ref: CASE })).rejects.toThrow("no longer open");
  await expect(w.place(a, 1, 0, 1)).rejects.toThrow("Nothing was moved");
  expect(await w.all(ARRANGEMENT_COLLECTION)).toBe(settled);
  expect(before).toContain(JSON.stringify(a));
});

test("a note taken off the case shows no words, cannot be moved, and can be taken off the board", async () => {
  const w = await world();
  const [a, b] = w.ids as [string, string, string];
  await w.place(a, 0, 0, 0);
  await w.place(b, 0, 1, 1);
  await removeFromCase(w.store, { ...me, noteId: a, caseRef: CASE, now: new Date() });
  const board = await readBoard(w.ports(), { case_ref: CASE });
  expect(board.items[0]).toEqual({ note_id: a, available: false });
  expect(JSON.stringify(board)).not.toContain("One");
  await expect(w.place(a, 1, 0, 2)).rejects.toThrow("not on this case");
  expect((await w.place(a, null, 0, 2)).columns).toEqual([[b], [], []]);
});
