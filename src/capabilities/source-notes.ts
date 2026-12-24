/**
 * Saving a note with a source (REQ-SRC-004..008). Two steps: `prepareSourceSave` shows source and
 * destination and keeps what was shown; `commitSourceSave` saves exactly that, once. The note revision, its
 * pin, placements, tags, the activity entry and the receipt are one commit. No model is called.
 */
import { sourceAt } from "../domain/document.ts";
import { createHash, randomUUID } from "node:crypto";
import type { DurableStore, Json } from "@godspeedai/cognate-events";
import { z } from "zod";
import { parseCaptureReference, PinnedSource, SOURCE_WORDS, type ReadSource, type SourceContent, type SourceRead } from "../domain/source.ts";
import { planAppend } from "./conversation.ts";
import { NOTE_CHANGED_WORDS, NoteRefused, getNote, notePlacedOn, planNote, type NoteView, type Who } from "./notes.ts";

export const CONFIRMATION_COLLECTION = "horizon-source-confirmations";
export const RECEIPT_COLLECTION = "horizon-source-receipts";

export interface SourcePorts {
  readonly store: DurableStore;
  readonly who: Who;
  readonly now: () => Date;
  readonly timeZone: string;
  /** False refuses new saves; receipts, history and notes stay readable. */
  readonly enabled: boolean;
  /** The case as this person may see it right now, or null. Asked again at the save. */
  readonly caseOf: (caseRef: string) => Promise<{ readonly title: string } | null>;
  readonly read: ReadSource;
}

export const SourceDraftInput = z
  .object({
    reference: z.string().max(900),
    case_ref: z.string().min(1).max(300),
    body: z.string(),
    tags: z.array(z.string()).max(20).default([]),
    shared_with_agents: z.boolean().default(false),
    /** The note to revise and the revision the person has in front of them, or neither for a new note. */
    note_id: z.string().min(1).max(100).nullable().default(null),
    expected_rev: z.number().int().min(1).nullable().default(null),
  })
  .strict();
type Draft = z.infer<typeof SourceDraftInput>;
/** The save repeats what was confirmed, so a change of any value shows. */
export const SourceSaveInput = z
  .object({
    confirmation_id: z.string().uuid(),
    draft: SourceDraftInput,
  })
  .strict();
export const SourceOpenInput = z
  .object({
    note_id: z.string().min(1).max(100),
    rev: z.number().int().min(1),
    /** Which source of that revision. Without it, the one the revision was saved with. */
    reference: z.string().min(1).max(900).optional(),
  })
  .strict();
export const SourceReceiptInput = z
  .object({
    confirmation_id: z.string().uuid(),
  })
  .strict();

/** Identities, revision and outcome. No words, address or title of the source. */
export interface SourceReceipt {
  readonly confirmation_id: string;
  readonly case_ref: string;
  readonly note_id: string;
  readonly rev: number;
  readonly source: PinnedSource;
  readonly outcome: "saved";
  readonly recorded_at: string;
}

export interface SourcePreview {
  readonly confirmation_id: string;
  readonly source: SourceContent;
  readonly destination: { readonly case_ref: string; readonly case_title: string; readonly note: "new" | { readonly note_id: string; readonly rev: number; readonly body: string } };
}

export const FEATURE_OFF_WORDS = "Notes with a source are switched off. Saved ones can still be read.";
const CHANGED_WORDS = "What you confirmed has changed, so nothing was saved. Look at the source and the note again, then confirm.";
const NO_CASE_WORDS = "That case could not be found, or you can no longer open it. Nothing was saved.";

const keyOf = (who: Who, requestId: string): string => `${who.tenant}:${requestId}`;
const mine = (who: Who, value: { readonly tenant?: unknown; readonly operator?: unknown }): boolean => value.tenant === who.tenant && value.operator === who.operator;

/** One digest over every value the person confirmed, so no single one can change unnoticed. */
function boundDigest(draft: Draft): string {
  const bound = [draft.reference.trim(), draft.case_ref, draft.note_id, draft.expected_rev, draft.body, draft.tags, draft.shared_with_agents];
  return createHash("sha256").update(JSON.stringify(bound)).digest("hex");
}

/** The destination as it is now: the case is open to this person, an edited note is theirs, on the case and unchanged. */
async function destination(ports: SourcePorts, draft: Draft, check: { readonly revision: boolean }): Promise<{ readonly title: string; readonly note: NoteView | null }> {
  if ((draft.note_id === null) !== (draft.expected_rev === null)) throw new NoteRefused("That note could not be read. Open it again.");
  const found = await ports.caseOf(draft.case_ref);
  if (found === null) throw new NoteRefused(NO_CASE_WORDS);
  if (draft.note_id === null) return { title: found.title, note: null };
  const note = await getNote(ports.store, ports.who, draft.note_id);
  if (note === null || !(await notePlacedOn(ports.store, ports.who, draft.note_id, draft.case_ref))) throw new NoteRefused("That note is not on this case, or could not be found. Nothing was saved.");
  if (check.revision && note.rev !== draft.expected_rev) throw new NoteRefused(NOTE_CHANGED_WORDS);
  return { title: found.title, note };
}

function pinOf(reference: string): PinnedSource {
  const pin = parseCaptureReference(reference);
  if (pin === null) throw new NoteRefused("That is not a reference from Workbench. In Workbench Inspect, keep a paragraph and copy its reference.");
  return pin;
}

export async function prepareSourceSave(ports: SourcePorts, input: unknown): Promise<SourcePreview> {
  if (!ports.enabled) throw new NoteRefused(FEATURE_OFF_WORDS);
  const shaped = SourceDraftInput.safeParse(input);
  if (!shaped.success) throw new NoteRefused("That note could not be read. Try again.");
  const draft = shaped.data;
  const pin = pinOf(draft.reference);
  const to = await destination(ports, draft, { revision: true });
  // Refuses unusable words or tags now, before anything is confirmed.
  await planNote(ports.store, { ...ports.who, input: noteInput(draft), now: ports.now(), timeZone: ports.timeZone });
  const read = await ports.read(pin);
  if (!read.ok) throw new NoteRefused(SOURCE_WORDS[read.reason]);
  const confirmation_id = randomUUID();
  const value = { confirmation_id, tenant: ports.who.tenant, operator: ports.who.operator, bound: boundDigest(draft), confirmed_at: ports.now().toISOString() };
  await ports.store.commit({ appends: [], records: [{ collection: CONFIRMATION_COLLECTION, id: keyOf(ports.who, confirmation_id), expectedVersion: 0, value }] });
  return {
    confirmation_id,
    source: read.source,
    destination: { case_ref: draft.case_ref, case_title: to.title, note: to.note === null ? "new" : { note_id: to.note.note_id, rev: to.note.rev, body: to.note.body } },
  };
}

const noteInput = (draft: Draft) => ({ body: draft.body, tags: draft.tags, case_ref: draft.case_ref, shared_with_agents: draft.shared_with_agents, ...(draft.note_id === null ? {} : { note_id: draft.note_id, expected_rev: draft.expected_rev! }) });

export interface SourceSaved { readonly receipt: SourceReceipt; readonly note: NoteView; readonly repeated: boolean }

export async function commitSourceSave(ports: SourcePorts, input: unknown): Promise<SourceSaved> {
  if (!ports.enabled) throw new NoteRefused(FEATURE_OFF_WORDS);
  const shaped = SourceSaveInput.safeParse(input);
  if (!shaped.success) throw new NoteRefused("That save could not be read. Confirm the source again.");
  const { confirmation_id, draft } = shaped.data;
  const confirmation = await ports.store.getRecord(CONFIRMATION_COLLECTION, keyOf(ports.who, confirmation_id));
  if (confirmation === undefined || !mine(ports.who, confirmation.value)) throw new NoteRefused("There is no such confirmation. Look at the source and the note again, then confirm.");
  if (confirmation.value.bound !== boundDigest(draft)) throw new NoteRefused(CHANGED_WORDS);
  // A repeat is recognised, for someone who may still open the destination, before the revision is looked at:
  // its expected revision is old only because the first request succeeded.
  const repeated = await receiptFor(ports, confirmation_id);
  if (repeated !== null) return repeated;
  try {
    return await firstSave(ports, confirmation_id, draft);
  } catch (error) {
    // The same request at the same moment may have won, at any step of this one. Then its receipt is the answer.
    const won = await receiptFor(ports, confirmation_id);
    if (won !== null) return won;
    throw error;
  }
}

async function firstSave(ports: SourcePorts, confirmation_id: string, draft: Draft): Promise<SourceSaved> {
  const pin = pinOf(draft.reference);
  const read = await ports.read(pin);
  if (!read.ok) throw new NoteRefused(`${SOURCE_WORDS[read.reason]} Nothing was saved.`);
  const { title } = await destination(ports, draft, { revision: true });
  const now = ports.now();
  const planned = await planNote(ports.store, { ...ports.who, input: noteInput(draft), now, timeZone: ports.timeZone, source: pin });
  const receipt: SourceReceipt = { confirmation_id, case_ref: draft.case_ref, note_id: planned.view.note_id, rev: planned.view.rev, source: pin, outcome: "saved", recorded_at: now.toISOString() };
  const activity = await planAppend(ports.store, ports.who, { source: "you", kind: "note", words: planned.view.body, outcome: `Saved with a source on ${title}.`, status: "done", refs: { case_id: draft.case_ref } }, now);
  try {
    await ports.store.commit({
      appends: [],
      records: [
        ...planned.records,
        activity.record,
        // Expected to be absent: of two identical requests at once, one commits and the other finds this receipt.
        { collection: RECEIPT_COLLECTION, id: keyOf(ports.who, confirmation_id), expectedVersion: 0, value: { ...receipt, tenant: ports.who.tenant, operator: ports.who.operator } as unknown as { readonly [key: string]: Json } },
      ],
    });
  } catch (error) {
    const current = draft.note_id === null ? null : await getNote(ports.store, ports.who, draft.note_id);
    if (current !== null && current.rev !== draft.expected_rev) throw new NoteRefused(NOTE_CHANGED_WORDS);
    throw error;
  }
  return { receipt, note: planned.view, repeated: false };
}

/** The receipt, only for the person who asked, while they may open the case and the note. */
async function receiptFor(ports: SourcePorts, requestId: string): Promise<SourceSaved | null> {
  const row = await ports.store.getRecord(RECEIPT_COLLECTION, keyOf(ports.who, requestId));
  if (row === undefined || !mine(ports.who, row.value)) return null;
  const { tenant: _tenant, operator: _operator, ...receipt } = row.value as unknown as SourceReceipt & Who;
  const note = await getNote(ports.store, ports.who, receipt.note_id);
  if (note === null || (await ports.caseOf(receipt.case_ref)) === null || !(await notePlacedOn(ports.store, ports.who, receipt.note_id, receipt.case_ref))) throw new NoteRefused("There is no receipt you can open for this request.");
  return { receipt, note, repeated: true };
}

/** Works with the feature off, too. */
export async function readReceipt(ports: SourcePorts, input: unknown): Promise<SourceReceipt> {
  const asked = SourceReceiptInput.safeParse(input);
  const found = asked.success ? await receiptFor(ports, asked.data.confirmation_id) : null;
  if (found === null) throw new NoteRefused("There is no receipt you can open for this request.");
  return found.receipt;
}

/** The source one saved revision was written with, authorized and read now. The live page is never consulted. */
export async function openSource(ports: SourcePorts, input: unknown): Promise<SourceRead> {
  const asked = SourceOpenInput.safeParse(input);
  if (!asked.success) throw new NoteRefused("That note could not be found.");
  const note = await getNote(ports.store, ports.who, asked.data.note_id, asked.data.rev);
  if (note === null) throw new NoteRefused("That note could not be found.");
  const { reference } = asked.data;
  const pin = reference === undefined ? note.source : sourceAt(reference, note.sources);
  if (pin === undefined) throw new NoteRefused(reference === undefined ? "This wording was saved without a source." : "This wording was saved without that source.");
  const open = await Promise.all(note.cases.map((ref) => ports.caseOf(ref)));
  if (open.every((found) => found === null)) throw new NoteRefused("This note is not on a case you can open, so its source is not shown.");
  return ports.read(pin);
}

/** Gives an answer that holds a source only when it may be shown before and after the asking: presenting may begin in between. */
export async function whileShown<T>(mayShow: () => Promise<void>, ask: () => Promise<T>): Promise<T> {
  await mayShow();
  const answer = await ask();
  await mayShow();
  return answer;
}
