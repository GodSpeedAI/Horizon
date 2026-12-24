/** @jsxImportSource react */
/**
 * Explicit disclosure preview and active-interaction-only answer cards (Horizon #83 / REQ-DESK-006).
 *
 * Neither the preview nor the answer is ever persisted to localStorage, notes, connections, or
 * conversation history. Closing the answer clears it from memory; only the word-free activity row
 * recorded by Horizon remains in ordinary conversation.
 */
import type { ReactNode } from "react";
import type { DisclosureAnswerView, DisclosurePreview, DisclosureRecipientView } from "../../capabilities/disclosure.ts";

export interface DisclosureIo {
  readonly recipients: () => Promise<{ readonly available: boolean; readonly reason?: string; readonly recipients: readonly DisclosureRecipientView[] }>;
  readonly preview: (input: {
    readonly mode: "ask" | "check_connection";
    readonly case_ref: string;
    readonly question: string;
    readonly connection_id?: string;
    readonly expected_rev?: number;
    readonly first_now?: number;
    readonly second_now?: number;
    readonly note_ids?: readonly string[];
    readonly provider_id?: string;
    readonly model?: string;
  }) => Promise<{ readonly ok: true; readonly preview: DisclosurePreview } | { readonly ok: false; readonly message: string }>;
  readonly send: (input: {
    readonly disclosure_id: string;
    readonly mode: "ask" | "check_connection";
    readonly case_ref: string;
    readonly question: string;
    readonly connection_id?: string;
    readonly expected_rev?: number;
    readonly first_now?: number;
    readonly second_now?: number;
    readonly note_ids?: readonly string[];
    readonly provider_id: string;
    readonly model: string;
    readonly base_url_origin: string;
    readonly confirmation_digest: string;
    readonly confirmed_at: string;
  }) => Promise<{ readonly ok: true; readonly result: DisclosureAnswerView } | { readonly ok: false; readonly message: string }>;
}

export interface DisclosureRequest {
  readonly id: string;
  readonly mode: "ask" | "check_connection";
  readonly case_ref: string;
  readonly question: string;
  readonly connection_id?: string;
  readonly expected_rev?: number;
  readonly first_now?: number;
  readonly second_now?: number;
  readonly note_ids?: readonly string[];
}

export function DisclosurePreviewCard({
  preview,
  busy,
  onRecipientChange,
  onConfirm,
  onCancel,
}: {
  readonly preview: DisclosurePreview;
  readonly busy: boolean;
  readonly onRecipientChange: (providerId: string, model: string) => void;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}): ReactNode {
  return (
    <section className="cv-preview" role="region" aria-label="Disclosure preview" data-disclosure-preview>
      <h4>
        {preview.mode === "check_connection" ? "Check connection with a model" : "Ask a model about selected material"}
      </h4>
      <p className="muted" data-disclosure-scope>
        Scope: <strong>{preview.scope_label}</strong>
      </p>
      <ul>
        {preview.scope_items.map((item, idx) => (
          <li key={`${item.kind}-${idx}`}>
            <strong>{item.label}</strong> — {item.detail}
          </li>
        ))}
      </ul>
      <p>
        Question: <span dir="auto">{preview.question}</span>
      </p>
      <label className="row">
        <span>Recipient</span>
        <select
          aria-label="Disclosure recipient"
          value={String(
            Math.max(
              0,
              preview.recipients.findIndex(
                (r) => r.provider_id === preview.recipient.provider_id && r.model === preview.recipient.model,
              ),
            ),
          )}
          disabled={busy}
          onChange={(e) => {
            const chosen = preview.recipients[Number(e.target.value)];
            if (chosen) onRecipientChange(chosen.provider_id, chosen.model);
          }}
        >
          {preview.recipients.map((r, idx) => (
            <option key={`${r.provider_id}\0${r.model}`} value={String(idx)}>
              {r.display_name} · {r.model} ({r.base_url_origin})
            </option>
          ))}
        </select>
      </label>
      <p className="muted" data-disclosure-recipient>
        Sending to: <strong>{preview.recipient.display_name}</strong> ({preview.recipient.model} at{" "}
        {preview.recipient.base_url_origin})
      </p>
      <p className="muted">{preview.notice}</p>
      <div className="row">
        <button type="button" className="primary" disabled={busy} onClick={onConfirm}>
          {busy ? "Sending…" : "Confirm and send"}
        </button>
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  );
}

export function DisclosureResultCard({
  result,
  onClose,
}: {
  readonly result: DisclosureAnswerView;
  readonly onClose: () => void;
}): ReactNode {
  return (
    <section className="cv-preview" role="region" aria-label="Scoped model answer" data-disclosure-result>
      <div className="row">
        <h4>
          {result.mode === "check_connection" ? "Connection check" : "Scoped answer"} · {result.provider_id}/
          {result.model}
        </h4>
        <button type="button" onClick={onClose}>
          Close answer
        </button>
      </div>
      <p className="muted">
        About: {result.scope_label}. Shown here only — never kept in conversation history or applied to notes,
        connections, or cases.
      </p>
      <div dir="auto" data-disclosure-answer>
        {result.answer}
      </div>
    </section>
  );
}
