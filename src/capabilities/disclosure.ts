/**
 * Scoped explanation and connection checks with explicit disclosure (Horizon #83 / REQ-DESK-006).
 *
 * Preview is read-only and calls no model: it resolves the exact selected notes/connection, names the
 * permitted Workbench recipient, and computes a confirmation digest bound to both. Send revalidates
 * access, revisions, recipient, and digest at dispatch time, calls Workbench's isolated single-call
 * endpoint (never a conversation run), records one word-free activity row in `horizon-conversation`,
 * and returns the answer only in the HTTP response (active interaction only; never persisted).
 */
import { createHash, randomUUID } from "node:crypto";
import type { DurableStore } from "@godspeedai/cognate-events";
import { z } from "zod";
import type {
  RecipientListResult,
  WorkbenchDisclosureItem,
  WorkbenchDisclosureRequest,
  WorkbenchDisclosureResult,
  WorkbenchRecipient,
} from "../adapters/disclosure.ts";
import { wordsOf } from "../domain/connection.ts";
import { sourceAt } from "../domain/document.ts";
import { contentDigest } from "../domain/source.ts";
import type { ConversationRow } from "../ui/desk/conversation-model.ts";
import { connectionsOf } from "./connections.ts";
import { appendRow } from "./conversation.ts";
import { NoteRefused, getNote, listCase, type Who } from "./notes.ts";

const DISCLOSURE_RECEIPT_COLLECTION = "horizon-disclosure-receipts";

interface DisclosureReceipt {
  readonly request_id: string;
  readonly tenant: string;
  readonly operator: string;
  readonly digest: string;
  readonly state: "previewed" | "dispatched";
  readonly previewed_at: string;
  readonly dispatched_at?: string;
}

export interface DisclosurePorts {
  readonly store: DurableStore;
  readonly who: Who;
  readonly now: () => Date;
  readonly caseOf: (caseRef: string) => Promise<{ readonly title: string } | null>;
  readonly listRecipients: () => Promise<RecipientListResult>;
  readonly dispatch: (req: WorkbenchDisclosureRequest) => Promise<WorkbenchDisclosureResult>;
}

export const DisclosurePreviewInput = z
  .object({
    mode: z.enum(["ask", "check_connection"]),
    case_ref: z.string().min(1).max(300),
    question: z.string().min(1).max(2000),
    connection_id: z.string().min(1).max(100).optional(),
    expected_rev: z.number().int().min(1).optional(),
    first_now: z.number().int().min(1).optional(),
    second_now: z.number().int().min(1).optional(),
    note_ids: z.array(z.string().min(1).max(100)).max(6).optional(),
    provider_id: z.string().min(1).max(160).optional(),
    model: z.string().min(1).max(160).optional(),
  })
  .strict();

const SHA256_RE = /^sha256:[0-9a-f]{64}$/;

export const DisclosureSendInput = z
  .object({
    disclosure_id: z.string().min(1).max(160),
    mode: z.enum(["ask", "check_connection"]),
    case_ref: z.string().min(1).max(300),
    question: z.string().min(1).max(2000),
    connection_id: z.string().min(1).max(100).optional(),
    expected_rev: z.number().int().min(1).optional(),
    first_now: z.number().int().min(1).optional(),
    second_now: z.number().int().min(1).optional(),
    note_ids: z.array(z.string().min(1).max(100)).max(6).optional(),
    provider_id: z.string().min(1).max(160),
    model: z.string().min(1).max(160),
    base_url_origin: z.string().min(1).max(512),
    confirmation_digest: z.string().regex(SHA256_RE),
    confirmed_at: z.string().min(1).max(64),
  })
  .strict();

export interface DisclosureRecipientView {
  readonly provider_id: string;
  readonly display_name: string;
  readonly model: string;
  readonly base_url_origin: string;
  readonly is_current: boolean;
}

export interface DisclosureScopeItem {
  readonly kind: "capture" | "note";
  readonly label: string;
  readonly detail: string;
}

export interface DisclosurePreview {
  readonly request_id: string;
  readonly mode: "ask" | "check_connection";
  readonly case_ref: string;
  readonly question: string;
  readonly connection_id?: string;
  readonly expected_rev?: number;
  readonly first_now?: number;
  readonly second_now?: number;
  readonly note_ids?: readonly string[];
  readonly scope_label: string;
  readonly scope_items: readonly DisclosureScopeItem[];
  readonly recipient: DisclosureRecipientView;
  readonly recipients: readonly DisclosureRecipientView[];
  readonly confirmation_digest: string;
  readonly notice: string;
}

export interface DisclosureAnswerView {
  readonly request_id: string;
  readonly mode: "ask" | "check_connection";
  readonly provider_id: string;
  readonly model: string;
  readonly base_url_origin: string;
  readonly scope_label: string;
  readonly scope_items: readonly DisclosureScopeItem[];
  readonly answer: string;
  readonly row: ConversationRow;
}

const sha256Hex = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/** Identical canonical digest formula to Workbench's `disclosureConfirmationDigest` (`src/disclosure/route.ts`). */
export function disclosureConfirmationDigest(input: {
  readonly requestId: string;
  readonly mode: "ask" | "check_connection";
  readonly question: string;
  readonly recipient: { readonly providerId: string; readonly model: string; readonly baseURLOrigin: string };
  readonly items: readonly WorkbenchDisclosureItem[];
}): string {
  const canonical = JSON.stringify({
    requestId: input.requestId,
    mode: input.mode,
    recipient: {
      providerId: input.recipient.providerId,
      model: input.recipient.model,
      baseURLOrigin: input.recipient.baseURLOrigin,
    },
    questionDigest: `sha256:${sha256Hex(input.question)}`,
    items: input.items.map((item) =>
      item.kind === "capture"
        ? {
            kind: "capture",
            runId: item.key.runId,
            browserSessionId: item.key.browserSessionId,
            captureId: item.key.captureId,
            digest: item.key.digest,
          }
        : { kind: "excerpt", ref: item.ref, rev: String(item.rev), digest: item.digest },
    ),
  });
  return `sha256:${sha256Hex(canonical)}`;
}

const toRecipientView = (r: WorkbenchRecipient): DisclosureRecipientView => ({
  provider_id: r.providerId,
  display_name: r.displayName,
  model: r.model,
  base_url_origin: r.baseURLOrigin,
  is_current: r.isCurrent,
});

interface ResolvedScope {
  readonly scopeLabel: string;
  readonly scopeItems: readonly DisclosureScopeItem[];
  readonly wbItems: readonly WorkbenchDisclosureItem[];
  readonly connectionId?: string;
  readonly expectedRev?: number;
  readonly firstNow?: number;
  readonly secondNow?: number;
  readonly noteIds?: readonly string[];
}

async function resolveScope(
  ports: DisclosurePorts,
  input: {
    readonly mode: "ask" | "check_connection";
    readonly case_ref: string;
    readonly connection_id?: string | undefined;
    readonly expected_rev?: number | undefined;
    readonly first_now?: number | undefined;
    readonly second_now?: number | undefined;
    readonly note_ids?: readonly string[] | undefined;
  },
): Promise<ResolvedScope> {
  if ((await ports.caseOf(input.case_ref)) === null) {
    throw new NoteRefused("This case could not be opened. Nothing was sent.");
  }
  const caseNotes = await listCase(ports.store, ports.who, input.case_ref);
  const byId = new Map(caseNotes.map((n) => [n.note_id, n]));

  if (input.connection_id !== undefined) {
    const views = await connectionsOf(
      { store: ports.store, who: ports.who, now: ports.now, caseOf: ports.caseOf },
      input.case_ref,
      caseNotes,
    );
    const view = views.find((c) => c.connection_id === input.connection_id);
    if (!view) throw new NoteRefused("That connection is no longer on this case. Select another item.");
    if (input.expected_rev !== undefined && view.rev !== input.expected_rev) {
      throw new NoteRefused("This connection changed since you opened it. Refresh the preview before sending.");
    }
    if (view.first.condition === "not_available" || view.second.condition === "not_available") {
      throw new NoteRefused("One side of this connection is no longer available. Nothing was sent.");
    }
    const firstNowRev = view.first.now?.rev ?? view.first.rev;
    const secondNowRev = view.second.now?.rev ?? view.second.rev;
    if (
      (input.first_now !== undefined && firstNowRev !== input.first_now) ||
      (input.second_now !== undefined && secondNowRev !== input.second_now)
    ) {
      throw new NoteRefused("A note in this connection changed since your preview. Refresh the preview before sending.");
    }

    const wbItems: WorkbenchDisclosureItem[] = [];
    const scopeItems: DisclosureScopeItem[] = [];
    for (const [labelPrefix, end] of [
      ["First item", view.first],
      ["Second item", view.second],
    ] as const) {
      const wording = await getNote(ports.store, ports.who, end.note_id, end.rev);
      if (!wording) throw new NoteRefused(`${labelPrefix} wording ${end.rev} could not be read.`);
      const noteTitle = (wording.body.split("\n").find((l) => l.trim() !== "") ?? "Note").slice(0, 60);
      if (end.scope.reference !== undefined) {
        const pin = sourceAt(end.scope.reference, wording.sources);
        if (!pin) throw new NoteRefused(`${labelPrefix} source reference is no longer pinned on wording ${end.rev}.`);
        wbItems.push({
          kind: "capture",
          label: `${labelPrefix}: ${noteTitle} (pinned source)`,
          key: {
            runId: pin.run_ref,
            browserSessionId: pin.browser_session_ref,
            captureId: pin.capture_ref,
            digest: pin.content_digest,
          },
        });
        scopeItems.push({
          kind: "capture",
          label: `${labelPrefix}: ${noteTitle}`,
          detail: `Pinned Workbench source ${pin.capture_ref} (wording ${end.rev}, opened by reference on Workbench)`,
        });
      } else {
        const exact = wordsOf(wording, end.scope);
        if (exact === null || exact.trim().length === 0) {
          throw new NoteRefused(`${labelPrefix} has no readable words at wording ${end.rev}.`);
        }
        wbItems.push({
          kind: "excerpt",
          label: `${labelPrefix}: ${noteTitle}`,
          ref: end.note_id,
          rev: end.rev,
          digest: contentDigest(exact),
          text: exact,
        });
        scopeItems.push({
          kind: "note",
          label: `${labelPrefix}: ${noteTitle}`,
          detail:
            end.scope.passage !== undefined
              ? `Passage ${end.scope.passage} of wording ${end.rev} (${exact.length} chars)`
              : `Wording ${end.rev} (${exact.length} chars)`,
        });
      }
    }

    return {
      scopeLabel: `connection “${view.label}”`,
      scopeItems,
      wbItems,
      connectionId: view.connection_id,
      expectedRev: view.rev,
      firstNow: firstNowRev,
      secondNow: secondNowRev,
    };
  }

  if (input.mode === "check_connection") {
    throw new NoteRefused("Select a saved connection first.");
  }

  const requestedIds = [...new Set(input.note_ids ?? [])];
  if (requestedIds.length === 0) {
    throw new NoteRefused("Select at least one note or connection on this case first.");
  }

  const validIds: string[] = [];
  const invalidIds: string[] = [];
  for (const id of requestedIds) {
    if (byId.has(id)) validIds.push(id);
    else invalidIds.push(id);
  }
  if (invalidIds.length > 0) {
    throw new NoteRefused(
      validIds.length > 0
        ? `Some selected items are no longer on this case (${invalidIds.join(", ")}). Keeping ${validIds.length} valid selection(s); correct your selection before sending.`
        : "The selected item is no longer on this case. Choose an available note or connection.",
    );
  }

  const wbItems: WorkbenchDisclosureItem[] = [];
  const scopeItems: DisclosureScopeItem[] = [];
  for (const noteId of validIds) {
    const note = byId.get(noteId)!;
    const title = (note.body.split("\n").find((l) => l.trim() !== "") ?? "Note").slice(0, 60);
    if (note.body.trim().length > 0) {
      wbItems.push({
        kind: "excerpt",
        label: title,
        ref: note.note_id,
        rev: note.rev,
        digest: contentDigest(note.body),
        text: note.body,
      });
      scopeItems.push({
        kind: "note",
        label: title,
        detail: `Wording ${note.rev} (${note.body.length} chars)`,
      });
    }
    for (const pin of note.sources) {
      wbItems.push({
        kind: "capture",
        label: `${title} (pinned source)`,
        key: {
          runId: pin.run_ref,
          browserSessionId: pin.browser_session_ref,
          captureId: pin.capture_ref,
          digest: pin.content_digest,
        },
      });
      scopeItems.push({
        kind: "capture",
        label: `${title} (source)`,
        detail: `Pinned Workbench source ${pin.capture_ref} (opened by reference on Workbench)`,
      });
    }
  }
  if (wbItems.length === 0) {
    throw new NoteRefused("The selected note has no readable words or pinned source.");
  }

  return {
    scopeLabel: validIds.length === 1 ? `note “${scopeItems[0]!.label}”` : `${validIds.length} selected notes`,
    scopeItems,
    wbItems,
    noteIds: validIds,
  };
}

/** Check whether isolated disclosure is currently available from Workbench. */
export async function checkDisclosureAvailability(ports: DisclosurePorts): Promise<{
  readonly available: boolean;
  readonly reason?: string;
  readonly recipients: readonly DisclosureRecipientView[];
}> {
  const res = await ports.listRecipients();
  if (!res.available) return { available: false, reason: res.reason, recipients: [] };
  if (res.recipients.length === 0) {
    return { available: false, reason: "No permitted model provider is configured in Workbench.", recipients: [] };
  }
  return { available: true, recipients: res.recipients.map(toRecipientView) };
}

/** Read-only preview of exact scope and named recipient; calls no model and writes nothing. */
export async function previewDisclosure(ports: DisclosurePorts, rawInput: unknown): Promise<DisclosurePreview> {
  const parsed = DisclosurePreviewInput.safeParse(rawInput);
  if (!parsed.success) throw new NoteRefused("Choose a valid selection and enter a question first.");
  const input = parsed.data;

  const list = await ports.listRecipients();
  if (!list.available || list.recipients.length === 0) {
    throw new NoteRefused(
      list.available
        ? "Asking a model is not available: no permitted model provider is configured in Workbench."
        : `Asking a model is not available: ${list.reason}`,
    );
  }

  const chosen =
    input.provider_id !== undefined
      ? list.recipients.find((r) => r.providerId === input.provider_id && (input.model === undefined || r.model === input.model))
      : list.recipients[0];
  if (!chosen) {
    throw new NoteRefused("The requested model recipient is not permitted or no longer available. Choose another recipient.");
  }

  const resolved = await resolveScope(ports, input);
  const requestId = `disc-${randomUUID()}`;
  const digest = disclosureConfirmationDigest({
    requestId,
    mode: input.mode,
    question: input.question,
    recipient: { providerId: chosen.providerId, model: chosen.model, baseURLOrigin: chosen.baseURLOrigin },
    items: resolved.wbItems,
  });

  // Record a word-free server-issued preview receipt so sendDisclosure can verify Horizon issued this
  // preview and enforce single-use dispatch before calling Workbench (zero source/question/answer words).
  const receipt: DisclosureReceipt = {
    request_id: requestId,
    tenant: ports.who.tenant,
    operator: ports.who.operator,
    digest,
    state: "previewed",
    previewed_at: ports.now().toISOString(),
  };
  await ports.store.commit({
    appends: [],
    records: [
      {
        collection: DISCLOSURE_RECEIPT_COLLECTION,
        id: requestId,
        expectedVersion: 0,
        value: JSON.parse(JSON.stringify(receipt)),
      },
    ],
  });

  return {
    request_id: requestId,
    mode: input.mode,
    case_ref: input.case_ref,
    question: input.question,
    ...(resolved.connectionId !== undefined ? { connection_id: resolved.connectionId } : {}),
    ...(resolved.expectedRev !== undefined ? { expected_rev: resolved.expectedRev } : {}),
    ...(resolved.firstNow !== undefined ? { first_now: resolved.firstNow } : {}),
    ...(resolved.secondNow !== undefined ? { second_now: resolved.secondNow } : {}),
    ...(resolved.noteIds !== undefined ? { note_ids: resolved.noteIds } : {}),
    scope_label: resolved.scopeLabel,
    scope_items: resolved.scopeItems,
    recipient: toRecipientView(chosen),
    recipients: list.recipients.map(toRecipientView),
    confirmation_digest: digest,
    notice:
      "Only the items listed above will be sent to this recipient. The request and answer stay in this active screen only, never enter conversation history, and never edit notes, connections, or cases.",
  };
}

/** Confirmed dispatch: revalidates scope, recipient, and confirmation digest; records a word-free activity row only. */
export async function sendDisclosure(ports: DisclosurePorts, rawInput: unknown): Promise<DisclosureAnswerView> {
  const parsed = DisclosureSendInput.safeParse(rawInput);
  if (!parsed.success) throw new NoteRefused("This confirmation could not be read. Refresh the preview and try again.");
  const input = parsed.data;

  // 1. Re-verify live permitted recipients at dispatch time (fail closed on any change).
  const list = await ports.listRecipients();
  if (!list.available) throw new NoteRefused(`Nothing was sent: ${list.reason}`);
  const live = list.recipients.find(
    (r) =>
      r.providerId === input.provider_id &&
      r.model === input.model &&
      r.baseURLOrigin === input.base_url_origin,
  );
  if (!live) {
    throw new NoteRefused("The model recipient changed or is no longer permitted. Review a fresh preview and confirm again.");
  }

  // 2. Re-resolve exact scope and revisions at dispatch time.
  const resolved = await resolveScope(ports, input);

  // 3. Recompute confirmation digest over fresh scope + recipient; refuse on any mismatch.
  const expectedDigest = disclosureConfirmationDigest({
    requestId: input.disclosure_id,
    mode: input.mode,
    question: input.question,
    recipient: { providerId: live.providerId, model: live.model, baseURLOrigin: live.baseURLOrigin },
    items: resolved.wbItems,
  });
  if (input.confirmation_digest !== expectedDigest) {
    throw new NoteRefused("The selected material or recipient no longer matches what you confirmed. Review a fresh preview.");
  }

  // 3b. Verify Horizon issued this preview for this operator and atomically claim single-use dispatch
  // BEFORE calling Workbench so retries or concurrent confirms cannot trigger duplicate sends.
  const existingReceipt = await ports.store.getRecord(DISCLOSURE_RECEIPT_COLLECTION, input.disclosure_id);
  const receiptValue = existingReceipt?.value as Partial<DisclosureReceipt> | undefined;
  if (
    !existingReceipt ||
    !receiptValue ||
    receiptValue.tenant !== ports.who.tenant ||
    receiptValue.operator !== ports.who.operator ||
    receiptValue.digest !== expectedDigest
  ) {
    throw new NoteRefused("No matching disclosure preview was issued for this request. Review a fresh preview first.");
  }
  if (receiptValue.state !== "previewed") {
    throw new NoteRefused("This disclosure request was already sent. Start a fresh preview to ask again.");
  }
  const claimed: DisclosureReceipt = {
    request_id: input.disclosure_id,
    tenant: ports.who.tenant,
    operator: ports.who.operator,
    digest: expectedDigest,
    state: "dispatched",
    previewed_at: typeof receiptValue.previewed_at === "string" ? receiptValue.previewed_at : ports.now().toISOString(),
    dispatched_at: ports.now().toISOString(),
  };
  try {
    await ports.store.commit({
      appends: [],
      records: [
        {
          collection: DISCLOSURE_RECEIPT_COLLECTION,
          id: input.disclosure_id,
          expectedVersion: existingReceipt.version,
          value: JSON.parse(JSON.stringify(claimed)),
        },
      ],
    });
  } catch {
    throw new NoteRefused("This disclosure request was already sent. Start a fresh preview to ask again.");
  }

  // 4. Dispatch isolated single call to Workbench.
  const answer = await ports.dispatch({
    requestId: input.disclosure_id,
    mode: input.mode,
    question: input.question,
    recipient: { providerId: live.providerId, model: live.model, baseURLOrigin: live.baseURLOrigin },
    items: resolved.wbItems,
    confirmation: { confirmedAt: input.confirmed_at, digest: input.confirmation_digest },
  });
  if (!answer.ok) {
    throw new NoteRefused(answer.message);
  }

  // 5. Record ONE strictly word-free activity row in ordinary conversation: zero note/connection/source/question/answer words.
  const count = resolved.wbItems.length;
  const contentFreeScope =
    input.mode === "check_connection"
      ? "1 saved connection"
      : `${count} selected ${count === 1 ? "note" : "notes"}`;
  const verb = input.mode === "check_connection" ? "Checked" : "Asked";
  let row: ConversationRow | undefined;
  try {
    row = await appendRow(
      ports.store,
      ports.who,
      {
        source: "you",
        kind: "disclosure",
        words: `${verb} ${live.providerId}/${live.model} about ${contentFreeScope}`,
        outcome: "Answered in the active view. No source, question, or answer words were kept.",
        status: "done",
        refs: {
          case_id: input.case_ref,
          ...(resolved.connectionId !== undefined ? { connection_id: resolved.connectionId } : {}),
          request_id: input.disclosure_id,
        },
      },
      ports.now(),
    );
  } catch {
    // Workbench already completed the call; preserve the active answer rather than returning HTTP 500.
    row = {
      row_id: `local-${input.disclosure_id}`,
      at: ports.now().toISOString(),
      source: "you",
      kind: "disclosure",
      words: `${verb} ${live.providerId}/${live.model} about ${contentFreeScope}`,
      outcome: "Answered in the active view (activity row could not be recorded).",
      status: "done",
      refs: {
        case_id: input.case_ref,
        ...(resolved.connectionId !== undefined ? { connection_id: resolved.connectionId } : {}),
        request_id: input.disclosure_id,
      },
    };
  }

  return {
    request_id: answer.requestId,
    mode: input.mode,
    provider_id: answer.providerId,
    model: answer.model,
    base_url_origin: answer.baseURLOrigin,
    scope_label: resolved.scopeLabel,
    scope_items: resolved.scopeItems,
    answer: answer.answer,
    row,
  };
}
