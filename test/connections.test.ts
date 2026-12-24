/** S3b: connections against a real store, and what may be said about a connected item. */
import { expect, test } from "bun:test";
import { createMemoryStore } from "@godspeedai/cognate-store-memory";
import { readBoard, type ArrangementPorts } from "../src/capabilities/arrangement.ts";
import { CONNECTION_COLLECTION, removeConnection, saveConnection } from "../src/capabilities/connections.ts";
import { NOTE_COLLECTION, NOTE_PLACEMENT_COLLECTION, NOTE_REVISION_COLLECTION, removeFromCase, saveNote } from "../src/capabilities/notes.ts";
import { CONDITION_WORDS, matched, type Scope } from "../src/domain/connection.ts";

const ID = "connection:00000000-0000-4000-8000-000000000001";
const OTHER = ID.replace(/1$/, "2");
const me = { tenant: "t", operator: "op-1" };
const CASE = "case:1";
const said = (before: string, scope: Scope, after: string) => {
  const found = matched({ rev: 1, body: before, sources: [] }, scope, { rev: 2, body: after, sources: [] });
  return [found.condition, found.scope?.passage ?? null];
};

test("exact words decide what is said; what cannot be matched for certain is said so", () => {
  const body = "Gate open\n\nWater 2.31\n\nWind low";
  const part = { passage: 1 };
  expect(matched({ rev: 1, body, sources: [] }, part, { rev: 1, body, sources: [] }).condition).toBe("same_wording");
  expect(said(body, part, "Gate open\n\nWater 2.32\n\nWind low")).toEqual(["changed", 1]);
  expect(said(body, part, "Other start\n\nA long new passage\n\nWater 2.31\n\nMore\n\nAll else is new")).toEqual(["no_relevant_change", 2]);
  expect(said(body, part, "Gate shut\n\nWater 2.32\n\nWind low")).toEqual(["cannot_match", null]);
  expect(said(body, part, "Gate open\n\nWind low")).toEqual(["cannot_match", null]);
  // Exact means exact: words set in or out are other words.
  expect(said("A\n\n code\n\nB", part, "A\n\ncode\n\nB")[0]).toBe("changed");
  // The same words twice: which of them was meant is not certain.
  expect(said("Yes\n\nNo\n\nYes", { passage: 2 }, "Yes\n\nMaybe\n\nYes\n\nYes")).toEqual(["cannot_match", null]);
  expect(said(body, part, `${body}\n\nWater 2.31`)).toEqual(["cannot_match", null]);
  expect(said(body, {}, `${body}.`)[0]).toBe("changed");
  expect(Object.values(CONDITION_WORDS).join(" ")).not.toMatch(/\b(true|verified|correct|proven)\b/i);
});

async function world() {
  const store = createMemoryStore();
  const cases = new Set([CASE, "case:2"]);
  const ports = (over: Partial<ArrangementPorts> = {}): ArrangementPorts => ({ store, who: me, now: () => new Date("2026-12-24T10:00:00Z"), caseOf: async (ref) => (cases.has(ref) ? { title: "Harbour" } : null), ...over }) as ArrangementPorts;
  const note = async (input: Record<string, unknown>, who = me) => saveNote(store, { ...who, input, now: new Date(), timeZone: "UTC" });
  const a = (await note({ body: "Gate open\n\nWater 2.31", case_ref: CASE })).note_id;
  const b = (await note({ body: "Tide table", case_ref: CASE })).note_id;
  const wish = (over: Record<string, unknown> = {}) => ({ case_ref: CASE, connection_id: ID, expected_rev: 0, label: "agrees with", follow: false, assessment: "none", first_note: a, first_rev: 1, second_note: b, second_rev: 1, ...over });
  const all = async (...names: string[]) => JSON.stringify(await Promise.all(names.map((name) => store.listRecords(name, {}))));
  const board = async (over: Partial<ArrangementPorts> = {}) => readBoard(ports(over), { case_ref: CASE });
  return { store, cases, ports, note, a, b, wish, all, board };
}
const NOTES = [NOTE_COLLECTION, NOTE_REVISION_COLLECTION, NOTE_PLACEMENT_COLLECTION];

test("the basis stays through edits until it is adopted; an assessment is a person's, for the wordings it names", async () => {
  const w = await world();
  const made = await saveConnection(w.ports(), w.wish({ first_passage: 1 }));
  expect(made).toMatchObject({ rev: 1, first: { reviewed: "Water 2.31", condition: "same_wording" }, assessment: "none" });
  await w.note({ note_id: w.a, expected_rev: 1, body: "Gate open\n\nWater 2.90" });
  const [now] = (await w.board()).connections;
  expect(now).toMatchObject({ rev: 1, first: { rev: 1, reviewed: "Water 2.31", condition: "changed", now: { rev: 2, words: "Water 2.90" } }, assessment: "none" });
  const review = { connection_id: made.connection_id, first_passage: 1 };
  const judged = await saveConnection(w.ports(), w.wish({ ...review, expected_rev: 1, assessment: "contradicts" }));
  expect(judged).toMatchObject({ rev: 2, assessment: "contradicts", reviewed_by: "op-1", reviewed_at: "2026-12-24T10:00:00.000Z", first: { rev: 1 } });
  const adopted = await saveConnection(w.ports(), w.wish({ ...review, expected_rev: 2, first_rev: 2 }));
  expect(adopted).toMatchObject({ rev: 3, first: { rev: 2, reviewed: "Water 2.90", condition: "same_wording" }, assessment: "none" });
  // Another label is no new judgement.
  const later = w.ports({ now: () => new Date("2026-12-25T10:00:00Z") });
  const kept = { ...review, first_rev: 2 };
  const held = await saveConnection(later, w.wish({ ...kept, expected_rev: 3, assessment: "holds" }));
  const named = await saveConnection(w.ports(), w.wish({ ...kept, expected_rev: 4, assessment: "holds", label: "was" }));
  expect([named.label, named.reviewed_at]).toEqual(["was", held.reviewed_at]);
  expect((await saveConnection(w.ports(), w.wish({ ...kept, expected_rev: 5, assessment: "holds", label: undefined, follow: true }))).label).toBe("was");
  // The record holds no words of a note.
  expect(await w.all(CONNECTION_COLLECTION)).not.toContain("Water");
});

test("what is not a connection is refused, and stores nothing", async () => {
  const w = await world();
  const other = (await w.note({ body: "Elsewhere", case_ref: "case:2" })).note_id;
  const theirs = (await w.note({ body: "Not mine", case_ref: CASE }, { tenant: "t", operator: "op-2" })).note_id;
  for (const wrong of [
    { second_note: w.a }, { second_note: other }, { second_note: theirs }, { second_note: "note:none" }, { first_rev: 2 }, { first_passage: 2 }, { first_reference: "workbench-capture:x" },
    { first_passage: 0, first_reference: "workbench-capture:x" }, { label: "  " }, { label: "x".repeat(81) }, { assessment: "verified" }, { case_ref: "case:none" }, { expected_rev: 1 }, { connection_id: "mine" }, { label: undefined },
  ]) await expect(saveConnection(w.ports(), w.wish(wrong))).rejects.toThrow("Nothing was saved");
  expect(await w.store.listRecords(CONNECTION_COLLECTION, {})).toEqual([]);
});

test("one connection for a pair; of two saves over one revision the second is refused; removing changes nothing else", async () => {
  const w = await world();
  const c = (await w.note({ body: "Wind table", case_ref: CASE })).note_id;
  const before = await w.all(...NOTES);
  const made = await saveConnection(w.ports(), w.wish());
  expect(await saveConnection(w.ports(), w.wish())).toEqual(made); // asked again after a lost answer
  // Its id is this pair's alone.
  await expect(saveConnection(w.ports(), w.wish({ second_note: c }))).rejects.toThrow("Nothing was saved");
  await expect(saveConnection(w.ports(), w.wish({ connection_id: OTHER, first_note: w.b, second_note: w.a }))).rejects.toThrow("already connected");
  const change = (label: string) => saveConnection(w.ports(), w.wish({ connection_id: made.connection_id, expected_rev: 1, label }));
  const both = await Promise.allSettled([change("one"), change("two")]);
  expect(both.map((one) => one.status).sort()).toEqual(["fulfilled", "rejected"]);
  const which = { case_ref: CASE, connection_id: made.connection_id };
  await expect(removeConnection(w.ports(), { ...which, expected_rev: 1 })).rejects.toThrow("changed on another screen");
  const stranger = w.ports({ who: { tenant: "t", operator: "op-2" } });
  await expect(removeConnection(stranger, { ...which, expected_rev: 2 })).rejects.toThrow("could not be found");
  expect((await readBoard(stranger, { case_ref: CASE })).connections).toEqual([]);
  await removeConnection(w.ports(), { ...which, expected_rev: 2 });
  await removeConnection(w.ports(), { ...which, expected_rev: 2 });
  expect((await w.board()).connections).toEqual([]);
  await expect(change("three")).rejects.toThrow("changed on another screen");
  expect(await w.all(...NOTES)).toBe(before);
  // Connected again it is another connection, and what was on a screen before does not reach it.
  await expect(saveConnection(w.ports(), w.wish())).rejects.toThrow("saved and then removed");
  const again = await saveConnection(w.ports(), w.wish({ connection_id: OTHER }));
  expect(again.connection_id).not.toBe(made.connection_id);
  await expect(removeConnection(w.ports(), { ...which, expected_rev: 2 })).rejects.toThrow("could not be found");
});

test("an item that left the case shows none of its words, and the connection stays", async () => {
  const w = await world();
  await saveConnection(w.ports(), w.wish());
  await removeFromCase(w.store, { ...me, noteId: w.b, caseRef: CASE, now: new Date() });
  const [now] = (await w.board()).connections;
  expect(now!.second).toMatchObject({ condition: "not_available", reviewed: null, now: null });
  expect(JSON.stringify(now)).not.toContain("Tide table");
});
