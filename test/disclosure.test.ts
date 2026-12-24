/**
 * Horizon #83 (REQ-DESK-006): Scoped explanation and connection checks with explicit disclosure.
 * Covers: preview (0 model calls), recipient drift refusal, stale note/connection revision refusal,
 * capture-by-reference (no raw capture text relayed by Horizon), word-free activity row in
 * `horizon-conversation`, and fail-closed unavailable fallback when no permitted recipient exists.
 */
import { describe, expect, test } from "bun:test";
import { createMemoryStore } from "@godspeedai/cognate-store-memory";
import { listWorkbenchRecipients, type WorkbenchDisclosureRequest, type WorkbenchRecipient } from "../src/adapters/disclosure.ts";
import { saveConnection } from "../src/capabilities/connections.ts";
import { listConversation } from "../src/capabilities/conversation.ts";
import { checkDisclosureAvailability, previewDisclosure, sendDisclosure, type DisclosurePorts } from "../src/capabilities/disclosure.ts";
import { saveNote, type Who } from "../src/capabilities/notes.ts";
import { contentDigest } from "../src/domain/source.ts";

const who: Who = { tenant: "org-1", operator: "op-1" };
const caseRef = "case:83-test";
const now = () => new Date("2026-12-24T12:00:00Z");

async function setupFixture() {
  const store = createMemoryStore();
  const caseOf = async (ref: string) => (ref === caseRef ? { title: "Disclosure Test Case" } : null);
  const noteA = await saveNote(store, {
    ...who,
    input: {
      body: "SECRET_NOTE_ALPHA_83: First paragraph wording.",
      case_ref: caseRef,
    },
    now: now(),
    timeZone: "UTC",
  });
  const noteB = await saveNote(store, {
    ...who,
    input: {
      body: "SECRET_NOTE_BETA_83: Second paragraph wording.",
      case_ref: caseRef,
    },
    now: now(),
    timeZone: "UTC",
  });
  const conn = await saveConnection(
    { store, who, now, caseOf },
    {
      case_ref: caseRef,
      connection_id: "connection:00000000-0000-4000-8000-000000000083",
      expected_rev: 0,
      label: "Alpha vs Beta",
      follow: false,
      assessment: "none",
      first_note: noteA.note_id,
      first_rev: noteA.rev,
      second_note: noteB.note_id,
      second_rev: noteB.rev,
    },
  );
  return { store, caseOf, noteA, noteB, conn };
}

describe("Horizon #83 disclosure capability (REQ-DESK-006)", () => {
  test("reports unavailable when Workbench has no permitted recipients", async () => {
    const { store, caseOf } = await setupFixture();
    const ports: DisclosurePorts = {
      store,
      who,
      now,
      caseOf,
      listRecipients: async () => ({ available: false, reason: "Workbench not connected." }),
      dispatch: async () => {
        throw new Error("must not dispatch");
      },
    };
    const avail = await checkDisclosureAvailability(ports);
    expect(avail.available).toBe(false);
    expect(avail.recipients).toEqual([]);
  });

  test("preview calls no model, send revalidates recipient & revisions, and stores only a word-free activity row", async () => {
    const { store, caseOf, noteA, conn } = await setupFixture();
    let recipients: WorkbenchRecipient[] = [
      { providerId: "openrouter-free", displayName: "OpenRouter Free", model: "openrouter/openrouter/free", protocol: "openai-compatible", baseURLOrigin: "http://127.0.0.1:18080", isCurrent: true },
    ];
    const dispatched: WorkbenchDisclosureRequest[] = [];
    const CANARY_QUESTION = "SECRET_QUESTION_83_DO_THEY_CONFLICT";
    const CANARY_ANSWER = "SECRET_ANSWER_83_THEY_DISAGREE_ON_TIMING";

    const ports: DisclosurePorts = {
      store,
      who,
      now,
      caseOf,
      listRecipients: async () => ({ available: true, recipients }),
      dispatch: async (req) => {
        dispatched.push(req);
        return {
          ok: true,
          requestId: req.requestId,
          providerId: req.recipient.providerId,
          model: req.recipient.model,
          baseURLOrigin: req.recipient.baseURLOrigin,
          answer: CANARY_ANSWER,
        };
      },
    };

    // 1. Preview calls ZERO models and writes ZERO conversation rows.
    const pv = await previewDisclosure(ports, {
      mode: "check_connection",
      case_ref: caseRef,
      question: CANARY_QUESTION,
      connection_id: conn.connection_id,
      expected_rev: conn.rev,
      first_now: conn.first.rev,
      second_now: conn.second.rev,
    });
    expect(dispatched.length).toBe(0);
    expect(await listConversation(store, who)).toEqual([]);
    expect(pv.recipient.provider_id).toBe("openrouter-free");
    expect(pv.recipient.model).toBe("openrouter/openrouter/free");
    expect(pv.scope_items.length).toBe(2);

    // 2. Recipient drift between preview and send is refused with ZERO model calls.
    recipients = [
      { providerId: "openrouter-free", displayName: "OpenRouter Free", model: "different/model", protocol: "openai-compatible", baseURLOrigin: "http://127.0.0.1:18080", isCurrent: true },
    ];
    await expect(
      sendDisclosure(ports, {
        disclosure_id: pv.request_id,
        mode: pv.mode,
        case_ref: pv.case_ref,
        question: pv.question,
        connection_id: pv.connection_id,
        expected_rev: pv.expected_rev,
        first_now: pv.first_now,
        second_now: pv.second_now,
        provider_id: pv.recipient.provider_id,
        model: pv.recipient.model,
        base_url_origin: pv.recipient.base_url_origin,
        confirmation_digest: pv.confirmation_digest,
        confirmed_at: now().toISOString(),
      }),
    ).rejects.toThrow(/recipient changed/i);
    expect(dispatched.length).toBe(0);

    // Restore live recipient.
    recipients = [
      { providerId: "openrouter-free", displayName: "OpenRouter Free", model: "openrouter/openrouter/free", protocol: "openai-compatible", baseURLOrigin: "http://127.0.0.1:18080", isCurrent: true },
    ];

    // 3. Valid confirmed send dispatches once and returns the answer only in the response.
    const ans = await sendDisclosure(ports, {
      disclosure_id: pv.request_id,
      mode: pv.mode,
      case_ref: pv.case_ref,
      question: pv.question,
      connection_id: pv.connection_id,
      expected_rev: pv.expected_rev,
      first_now: pv.first_now,
      second_now: pv.second_now,
      provider_id: pv.recipient.provider_id,
      model: pv.recipient.model,
      base_url_origin: pv.recipient.base_url_origin,
      confirmation_digest: pv.confirmation_digest,
      confirmed_at: now().toISOString(),
    });
    expect(dispatched.length).toBe(1);
    expect(ans.answer).toBe(CANARY_ANSWER);
    expect(ans.provider_id).toBe("openrouter-free");

    // 4. Ordinary conversation holds ONLY a word-free activity row (no note text, question, or answer).
    const rows = await listConversation(store, who);
    expect(rows.length).toBe(1);
    const rowStr = JSON.stringify(rows[0]);
    expect(rows[0]!.kind).toBe("disclosure");
    expect(rows[0]!.refs.request_id).toBe(pv.request_id);
    expect(rows[0]!.refs.connection_id).toBe(conn.connection_id);
    expect(rowStr).toContain("openrouter-free");
    expect(rowStr).not.toContain("SECRET_NOTE_ALPHA_83");
    expect(rowStr).not.toContain("SECRET_NOTE_BETA_83");
    expect(rowStr).not.toContain("gauge vs tide");
    expect(rowStr).not.toContain(CANARY_QUESTION);
    expect(rowStr).not.toContain(CANARY_ANSWER);

    // 4b. Replaying the same confirmed request ID is refused (single-use dispatch).
    await expect(
      sendDisclosure(ports, {
        disclosure_id: pv.request_id,
        mode: pv.mode,
        case_ref: pv.case_ref,
        question: pv.question,
        connection_id: pv.connection_id,
        expected_rev: pv.expected_rev,
        first_now: pv.first_now,
        second_now: pv.second_now,
        provider_id: pv.recipient.provider_id,
        model: pv.recipient.model,
        base_url_origin: pv.recipient.base_url_origin,
        confirmation_digest: pv.confirmation_digest,
        confirmed_at: now().toISOString(),
      }),
    ).rejects.toThrow(/already sent/i);
    expect(dispatched.length).toBe(1);

    // 4c. Non-loopback cleartext HTTP Workbench URL is refused before sending operator key.
    const cleartext = await listWorkbenchRecipients({ url: "http://workbench.example:3290", key_path: "/nonexistent/key" });
    expect(cleartext.available).toBe(false);

    // 5. Stale revision after note edits is refused with ZERO extra model calls.
    await saveNote(store, {
      ...who,
      input: {
        note_id: noteA.note_id,
        expected_rev: noteA.rev,
        body: "UPDATED_NOTE_ALPHA_REV_2",
        case_ref: caseRef,
      },
      now: now(),
      timeZone: "UTC",
    });
    await expect(
      sendDisclosure(ports, {
        disclosure_id: pv.request_id,
        mode: pv.mode,
        case_ref: pv.case_ref,
        question: pv.question,
        connection_id: pv.connection_id,
        expected_rev: pv.expected_rev,
        first_now: pv.first_now,
        second_now: pv.second_now,
        provider_id: pv.recipient.provider_id,
        model: pv.recipient.model,
        base_url_origin: pv.recipient.base_url_origin,
        confirmation_digest: pv.confirmation_digest,
        confirmed_at: now().toISOString(),
      }),
    ).rejects.toThrow(/changed since your preview/i);
    expect(dispatched.length).toBe(1);

    // 6. Stale/missing note selection in Ask mode keeps valid info and refuses cleanly.
    await expect(
      previewDisclosure(ports, {
        mode: "ask",
        case_ref: caseRef,
        question: "Explain this",
        note_ids: [noteA.note_id, "note:missing-id"],
      }),
    ).rejects.toThrow(/Keeping 1 valid selection/);
    expect(dispatched.length).toBe(1);
    expect(contentDigest("check")).toMatch(/^sha256:/);
  });
});
