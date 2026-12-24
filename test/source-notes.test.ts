/** Notes with a Workbench source: REQ-SRC-004 to REQ-SRC-008 against a real store, with Workbench answered by the test. */
import { movedPassage, notPlaced, sourcesOf, unconfirmedReference } from "../src/domain/document.ts";
import { describe, expect, test } from "bun:test";
import { createMemoryStore } from "@godspeedai/cognate-store-memory";
import type { DurableStore } from "@godspeedai/cognate-events";
import { commitSourceSave, openSource, prepareSourceSave, readReceipt, CONFIRMATION_COLLECTION, RECEIPT_COLLECTION, type SourcePorts } from "../src/capabilities/source-notes.ts";
import { CONVERSATION_COLLECTION } from "../src/capabilities/conversation.ts";
import { NOTE_COLLECTION, NOTE_PLACEMENT_COLLECTION, NOTE_REVISION_COLLECTION, TAG_COLLECTION, getNote, noteHistory, removeFromCase, saveNote, savedBefore, type NoteView } from "../src/capabilities/notes.ts";
import { contentDigest, parseCaptureReference, type PinnedSource, type SourceRead } from "../src/domain/source.ts";

const me = { tenant: "t", operator: "op-1" };
const CASE = "case:1";
const words = { a: "The first kept paragraph.", b: "Another kept paragraph, just as valid." };
const reference = (id: "a" | "b") => `workbench-capture:run-${id}/session-1/capture-${id}/${contentDigest(words[id]).slice(7)}`;

function world(store: DurableStore = createMemoryStore()) {
  const state = { cases: new Set([CASE, "case:2"]), read: "ok" as "ok" | "revoked", enabled: true, reads: 0 };
  const ports = (over: Partial<SourcePorts> = {}): SourcePorts => ({
    store, who: me, now: () => new Date("2026-12-24T10:00:00Z"), timeZone: "UTC", enabled: state.enabled,
    caseOf: async (ref) => (state.cases.has(ref) ? { title: `Title of ${ref}` } : null),
    read: async (pin: PinnedSource): Promise<SourceRead> => {
      state.reads += 1;
      if (state.read === "revoked") return { ok: false, reason: "not_allowed" };
      const id = pin.capture_ref === "capture-a" ? "a" : "b";
      return { ok: true, source: { text: words[id], url: `https://source.test/${id}`, title: `Title ${id}`, observed_at: "2026-12-24T09:59:00Z" } };
    },
    ...over,
  });
  /** Everything a save may write, without confirmations and refusals. */
  const effects = async () => JSON.stringify(await Promise.all([NOTE_COLLECTION, NOTE_REVISION_COLLECTION, NOTE_PLACEMENT_COLLECTION, TAG_COLLECTION, CONVERSATION_COLLECTION, RECEIPT_COLLECTION].map((c) => store.listRecords(c, {}))));
  return { store, state, ports, effects };
}
const draft = (over: Record<string, unknown> = {}) => ({ reference: reference("a"), case_ref: CASE, body: "My own words", tags: ["reading"], shared_with_agents: false, note_id: null, expected_rev: null, ...over });
const confirm = async (ports: SourcePorts, over: Record<string, unknown> = {}) => ({ confirmation_id: (await prepareSourceSave(ports, draft(over))).confirmation_id, draft: draft(over) });

describe("a note with a source", () => {
  test("shows source and destination, then writes note, pin, placement, tag, activity and receipt in one commit", async () => {
    const memory = createMemoryStore();
    let commits = 0;
    const w = world({ ...memory, commit: (request) => ((commits += 1), memory.commit(request)) });
    const preview = await prepareSourceSave(w.ports(), draft());
    expect(preview).toMatchObject({ source: { text: words.a }, destination: { case_ref: CASE, case_title: "Title of case:1", note: "new" } });
    commits = 0;
    const saved = await commitSourceSave(w.ports(), { confirmation_id: preview.confirmation_id, draft: draft() });
    expect(commits).toBe(1);
    expect(saved.note).toMatchObject({ rev: 1, body: "My own words", cases: [CASE], tags: ["reading"], source: { capture_ref: "capture-a" } });
    expect((await w.store.listRecords(CONVERSATION_COLLECTION, {})).length).toBe(1);
    expect((await w.store.listRecords(RECEIPT_COLLECTION, {})).length).toBe(1);
    // Nothing of the source itself is stored here: not in the note, activity, confirmation or receipt.
    const stored = (await w.effects()) + JSON.stringify(await w.store.listRecords(CONFIRMATION_COLLECTION, {}));
    for (const secret of [words.a, "source.test", "Title a"]) expect(stored).not.toContain(secret);
  });

  test("two identical requests at once, and again later: one revision and the same receipt", async () => {
    const w = world();
    const request = await confirm(w.ports());
    const [one, two] = await Promise.all([commitSourceSave(w.ports(), request), commitSourceSave(w.ports(), request)]);
    const again = await commitSourceSave(w.ports(), request);
    expect(two.receipt).toEqual(one.receipt);
    expect(again.receipt).toEqual(one.receipt);
    expect(again.repeated).toBe(true);
    expect((await noteHistory(w.store, me, one.note.note_id)).length).toBe(1);
    expect((await w.store.listRecords(CONVERSATION_COLLECTION, {})).length).toBe(1);

    // The other one finishes while this one is still reading the source of an edit.
    const edit = await confirm(w.ports(), { note_id: one.note.note_id, expected_rev: 1, body: "Second" });
    let first: Awaited<ReturnType<typeof commitSourceSave>> | undefined;
    const slow = await commitSourceSave(w.ports({ read: async (pin) => { first ??= await commitSourceSave(w.ports(), edit); return w.ports().read(pin); } }), edit);
    expect(slow.receipt).toEqual(first!.receipt);
    expect((await noteHistory(w.store, me, one.note.note_id)).length).toBe(2);
  });

  test("a changed value, another request identity or another person's confirmation saves nothing", async () => {
    const w = world();
    const request = await confirm(w.ports());
    const before = await w.effects();
    const changes = [{ reference: reference("b") }, { case_ref: "case:2" }, { body: "Other words" }, { tags: [] }, { shared_with_agents: true }, { note_id: "note:x", expected_rev: 1 }];
    for (const change of changes) await expect(commitSourceSave(w.ports(), { ...request, draft: draft(change) })).rejects.toThrow("has changed");
    await expect(commitSourceSave(w.ports(), { ...request, confirmation_id: crypto.randomUUID() })).rejects.toThrow("no such confirmation");
    for (const who of [{ ...me, operator: "op-2" }, { ...me, tenant: "u" }]) await expect(commitSourceSave(w.ports({ who }), request)).rejects.toThrow("no such confirmation");
    await expect(prepareSourceSave(w.ports(), draft({ text: "Mine" }))).rejects.toThrow();
    await expect(prepareSourceSave(w.ports(), draft({ reference: "The words themselves" }))).rejects.toThrow("not a reference");
    expect(await w.effects()).toBe(before);
  });

  test("access to the case, the note or the source lost after the confirmation: refused, nothing changed", async () => {
    const w = world();
    const first = await commitSourceSave(w.ports(), await confirm(w.ports()));
    const over = { note_id: first.note.note_id, expected_rev: 1, reference: reference("b"), body: "Second wording" };
    const request = await confirm(w.ports(), over);
    const before = await w.effects();
    w.state.cases.delete(CASE);
    await expect(commitSourceSave(w.ports(), request)).rejects.toThrow("case");
    w.state.cases.add(CASE);
    w.state.read = "revoked";
    await expect(commitSourceSave(w.ports(), request)).rejects.toThrow("Nothing was saved");
    w.state.read = "ok";
    // Withdrawn between the verified read and the commit: checked again after the read.
    await expect(commitSourceSave(w.ports({ read: async (pin) => { const answer = await w.ports().read(pin); w.state.cases.delete(CASE); return answer; } }), request)).rejects.toThrow("case");
    w.state.cases.add(CASE);
    expect(await w.effects()).toBe(before);
    await removeFromCase(w.store, { ...me, noteId: first.note.note_id, caseRef: CASE, now: new Date() });
    await expect(commitSourceSave(w.ports(), request)).rejects.toThrow("not on this case");
  });

  test("a note taken off the case while it is being saved stays off, whenever that happens", async () => {
    for (const moment of ["before the plan", "before the commit"] as const) {
      const w = world();
      const first = await commitSourceSave(w.ports(), await confirm(w.ports()));
      const id = first.note.note_id;
      const request = await confirm(w.ports(), { note_id: id, expected_rev: 1, body: "Second" });
      let done = false;
      const leave = async () => { if (!done) { done = true; await removeFromCase(w.store, { ...me, noteId: id, caseRef: CASE, now: new Date() }); } };
      let checks = 0;
      const store: DurableStore = {
        ...w.store,
        commit: async (r) => { await leave(); return w.store.commit(r); },
        getRecord: async (c, k) => {
          const found = await w.store.getRecord(c, k);
          // The last look at the placement before the plan reads it again.
          if (moment === "before the plan" && c === NOTE_PLACEMENT_COLLECTION && k.includes(CASE) && (checks += 1) === 2) await leave();
          return found;
        },
      };
      await expect(commitSourceSave(w.ports({ store }), request)).rejects.toThrow();
      expect(done).toBe(true);
      const now = (await getNote(w.store, me, id))!;
      expect({ rev: now.rev, cases: now.cases }).toEqual({ rev: 1, cases: [] });
    }
  });

  test("a commit that stops leaves nothing, and the same request then succeeds", async () => {
    const w = world();
    const request = await confirm(w.ports());
    const before = await w.effects();
    await expect(commitSourceSave(w.ports({ store: { ...w.store, commit: async () => { throw new Error("disk went away"); } } }), request)).rejects.toThrow("disk went away");
    expect(await w.effects()).toBe(before);
    expect((await commitSourceSave(w.ports(), request)).note.rev).toBe(1);
  });

  test("a stale revision is refused, also when the other save wins the race", async () => {
    const w = world();
    const first = await commitSourceSave(w.ports(), await confirm(w.ports()));
    const id = first.note.note_id;
    const one = await confirm(w.ports(), { note_id: id, expected_rev: 1, body: "One" });
    const two = await confirm(w.ports(), { note_id: id, expected_rev: 1, body: "Two" });
    const results = await Promise.allSettled([commitSourceSave(w.ports(), one), commitSourceSave(w.ports(), two)]);
    expect(results.filter((r) => r.status === "fulfilled").length).toBe(1);
    expect(String((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason)).toContain("changed since you opened it");
    expect((await getNote(w.store, me, id))!.rev).toBe(2);
    await expect(prepareSourceSave(w.ports(), draft({ note_id: id, expected_rev: 1 }))).rejects.toThrow("changed since you opened it");
  });

  test("each wording keeps its own source; an ordinary edit keeps it, an unaware one is refused", async () => {
    const w = world();
    const first = await commitSourceSave(w.ports(), await confirm(w.ports()));
    const id = first.note.note_id;
    await commitSourceSave(w.ports(), await confirm(w.ports(), { note_id: id, expected_rev: 1, reference: reference("b"), body: "Second" }));
    const save = (input: Record<string, unknown>) => saveNote(w.store, { ...me, input, now: new Date(), timeZone: "UTC" });
    await expect(save({ note_id: id, body: "From an older program" })).rejects.toThrow("changed since you opened it");
    await expect(save({ note_id: id, body: "Stale", expected_rev: 1 })).rejects.toThrow("changed since you opened it");
    const third = await save({ note_id: id, body: "Third, edited as usual", expected_rev: 2 });
    expect(third.source?.capture_ref).toBe("capture-b");
    expect((await noteHistory(w.store, me, id)).map((r) => r.source?.capture_ref)).toEqual(["capture-a", "capture-b", "capture-b"]);
    expect(await openSource(w.ports(), { note_id: id, rev: 1 })).toMatchObject({ ok: true, source: { text: words.a } });
    expect(await openSource(w.ports(), { note_id: id, rev: 2 })).toMatchObject({ ok: true, source: { text: words.b } });
  });

  test("source access lost: the note keeps its own words, the repeat its receipt, and the source shows only a reason", async () => {
    const w = world();
    const request = await confirm(w.ports());
    const saved = await commitSourceSave(w.ports(), request);
    w.state.read = "revoked";
    const repeat = await commitSourceSave(w.ports(), request);
    expect(repeat.receipt).toEqual(saved.receipt);
    expect(JSON.stringify(repeat)).not.toContain(words.a);
    expect((await getNote(w.store, me, saved.note.note_id))!.body).toBe("My own words");
    expect(await openSource(w.ports(), { note_id: saved.note.note_id, rev: 1 })).toEqual({ ok: false, reason: "not_allowed" });
    for (const who of [{ ...me, operator: "op-2" }, { ...me, tenant: "u" }]) await expect(openSource(w.ports({ who }), { note_id: saved.note.note_id, rev: 1 })).rejects.toThrow("could not be found");
  });

  test("a receipt opens only for the person who asked, while case and note are open to them", async () => {
    const w = world();
    const request = await confirm(w.ports());
    const { receipt, note } = await commitSourceSave(w.ports(), request);
    const ask = { confirmation_id: request.confirmation_id };
    expect(await readReceipt(w.ports(), ask)).toEqual(receipt);
    for (const who of [{ ...me, operator: "op-2" }, { ...me, tenant: "u" }]) await expect(readReceipt(w.ports({ who }), ask)).rejects.toThrow("no receipt");
    w.state.cases.delete(CASE);
    await expect(readReceipt(w.ports(), ask)).rejects.toThrow("no receipt");
    await expect(openSource(w.ports(), { note_id: note.note_id, rev: 1 })).rejects.toThrow("not on a case you can open");
    await expect(commitSourceSave(w.ports(), request)).rejects.toThrow("no receipt");
    w.state.cases.add(CASE);
    await removeFromCase(w.store, { ...me, noteId: note.note_id, caseRef: CASE, now: new Date() });
    await expect(readReceipt(w.ports(), ask)).rejects.toThrow("no receipt");
  });

  test("switched off: no new save, while receipts, sources and notes without one stay readable", async () => {
    const w = world();
    const plain = await saveNote(w.store, { ...me, input: { body: "No source" }, now: new Date(), timeZone: "UTC" });
    const request = await confirm(w.ports());
    const waiting = await confirm(w.ports());
    const saved = await commitSourceSave(w.ports(), request);
    w.state.enabled = false;
    const before = await w.effects();
    await expect(prepareSourceSave(w.ports(), draft())).rejects.toThrow("switched off");
    await expect(commitSourceSave(w.ports(), waiting)).rejects.toThrow("switched off");
    expect(await w.effects()).toBe(before);
    expect(await readReceipt(w.ports(), { confirmation_id: request.confirmation_id })).toEqual(saved.receipt);
    expect((await openSource(w.ports(), { note_id: saved.note.note_id, rev: 1 })).ok).toBe(true);
    expect((await getNote(w.store, me, plain.note_id))!.body).toBe("No source");
    await expect(openSource(w.ports(), { note_id: plain.note_id, rev: 1 })).rejects.toThrow("without a source");
  });
});

test("only the exact form of a reference is read", () => {
  expect(parseCaptureReference(` ${reference("a")} `)).toMatchObject({ capture_ref: "capture-a", content_digest: contentDigest(words.a) });
  for (const bad of ["", words.a, "https://source.test/a", reference("a").slice(0, -1), `${reference("a")}/x`, reference("a").replace("run-a", "../x y")]) expect(parseCaptureReference(bad)).toBeNull();
});

describe("a note as a document with lineage (#81)", () => {
  const save = (w: ReturnType<typeof world>, input: unknown) => saveNote(w.store, { ...me, input, now: new Date("2026-12-24T11:00:00Z"), timeZone: "UTC" });

  test("each revision keeps the sources it had; removing or moving a line takes none away; an unconfirmed line is text", async () => {
    const w = world();
    const first = (await commitSourceSave(w.ports(), await confirm(w.ports(), { body: `One\n\n${reference("a")}\n\nTwo` }))).note;
    expect(first.sources.map((pin) => pin.capture_ref)).toEqual(["capture-a"]);
    const over = { note_id: first.note_id, expected_rev: 1, reference: reference("b"), body: `${reference("b")}\n\nOne\n\nTwo` };
    const second = (await commitSourceSave(w.ports(), await confirm(w.ports(), over))).note;
    expect(second.sources.map((pin) => pin.capture_ref)).toEqual(["capture-a", "capture-b"]);
    expect(notPlaced(second.body, second.sources).map((pin) => pin.capture_ref)).toEqual(["capture-a"]);
    const third = await save(w, { note_id: first.note_id, expected_rev: 2, body: movedPassage(second.body, 0, 1) });
    expect([third.rev, third.body, third.sources.length]).toEqual([3, `One\n\n${reference("b")}\n\nTwo`, 2]);
    expect((await getNote(w.store, me, first.note_id, 1))?.sources).toEqual(first.sources);
    // Which source of which revision: never another one instead.
    expect(await openSource(w.ports(), { note_id: first.note_id, rev: 1, reference: reference("a") })).toMatchObject({ ok: true, source: { text: words.a } });
    await expect(openSource(w.ports(), { note_id: first.note_id, rev: 1, reference: reference("b") })).rejects.toThrow("without that source");
    w.state.read = "revoked";
    expect(await openSource(w.ports(), { note_id: first.note_id, rev: 3, reference: reference("b") })).toEqual({ ok: false, reason: "not_allowed" });

    // The same capture id in another session is another source.
    const twin = reference("a").replace("session-1", "session-2");
    await expect(openSource(w.ports(), { note_id: first.note_id, rev: 1, reference: twin })).rejects.toThrow("without that source");
    await expect(save(w, { body: "x", from_note: first.note_id, from_rev: 1, from_reference: twin })).rejects.toThrow("Nothing was saved");
    // A wording from before sources had a place shows the one it was saved with.
    expect(sourcesOf({ source: first.sources[0]! })).toEqual(first.sources);

    const reads = w.state.reads;
    const typed = await save(w, { body: reference("a"), case_ref: CASE });
    expect(typed.sources).toEqual([]);
    expect(unconfirmedReference(typed.body, typed.sources)).toBe(reference("a"));
    expect(w.state.reads).toBe(reads);
  });

  test("a new note asked for again after a lost answer is one note", async () => {
    const w = world();
    const wish = { body: "Mine", new_id: "00000000-0000-4000-8000-00000000000a" };
    expect(await savedBefore(w.store, me, wish)).toBeNull();
    const made = await save(w, wish);
    expect((await savedBefore(w.store, me, wish) as NoteView).note_id).toBe(made.note_id);
    expect(await savedBefore(w.store, me, { ...wish, body: "Other" })).toBe("other words");
    expect(await savedBefore(w.store, { ...me, operator: "someone-else" }, wish)).toBeNull();
    await expect(save(w, wish)).rejects.toThrow(); // two at once: the second writes nothing
    await expect(save(w, { ...wish, note_id: made.note_id })).rejects.toThrow("Nothing was saved");
  });

  test("a note names what it was written from once, exactly, and only what the person has", async () => {
    const w = world();
    const input = (await commitSourceSave(w.ports(), await confirm(w.ports()))).note;
    const from = { from_note: input.note_id, from_rev: 1 };
    const derived = await save(w, { body: "In my own words", from_reference: reference("a"), ...from });
    expect(derived).toMatchObject({ rev: 1, sources: [], derived_from: { note_id: input.note_id, rev: 1, reference: reference("a") } });
    expect((await save(w, { note_id: derived.note_id, expected_rev: 1, body: "Better words" })).derived_from).toEqual(derived.derived_from!);
    const before = await w.effects();
    for (const wrong of [
      { body: "x", ...from, from_rev: 2 }, { body: "x", ...from, from_note: "note:none" }, { body: "x", ...from, from_reference: reference("b") }, { body: "x", from_note: input.note_id }, { body: "x", from_reference: reference("a") },
      { body: "x", note_id: derived.note_id, expected_rev: 2, ...from },
    ]) await expect(save(w, wrong)).rejects.toThrow("Nothing was saved");
    await expect(saveNote(w.store, { tenant: me.tenant, operator: "someone-else", input: { body: "x", ...from }, now: new Date(), timeZone: "UTC" })).rejects.toThrow("Nothing was saved");
    expect(await w.effects()).toBe(before);
  });
});
