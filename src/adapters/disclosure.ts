/**
 * Horizon's adapter to Workbench's isolated single-call disclosure endpoints (Horizon #83 / REQ-DESK-006).
 *
 * Uses the paired operator workshop key (`workshop.key_path`, `wbs1.`) at call time under the same 0600
 * rule as every other workshop call—never `workbench-capture.key` (`wbc1.`), which is restricted to
 * `/capture/read` only. Never logs, stores, or exports secrets or disclosed words.
 */
import type { WorkshopConfig } from "../config/types.ts";
import { workshopKeyToken } from "./workshop.ts";

export interface WorkbenchRecipient {
  readonly providerId: string;
  readonly displayName: string;
  readonly model: string;
  readonly protocol: string;
  readonly baseURLOrigin: string;
  readonly isCurrent: boolean;
}

export type RecipientListResult =
  | { readonly available: true; readonly recipients: readonly WorkbenchRecipient[] }
  | { readonly available: false; readonly reason: string };

export type WorkbenchDisclosureItem =
  | {
      readonly kind: "capture";
      readonly label: string;
      readonly key: {
        readonly runId: string;
        readonly browserSessionId: string;
        readonly captureId: string;
        readonly digest: string;
      };
    }
  | {
      readonly kind: "excerpt";
      readonly label: string;
      readonly ref: string;
      readonly rev: number;
      readonly digest: string;
      readonly text: string;
    };

export interface WorkbenchDisclosureRequest {
  readonly requestId: string;
  readonly mode: "ask" | "check_connection";
  readonly question: string;
  readonly recipient: {
    readonly providerId: string;
    readonly model: string;
    readonly baseURLOrigin: string;
  };
  readonly items: readonly WorkbenchDisclosureItem[];
  readonly confirmation: {
    readonly confirmedAt: string;
    readonly digest: string;
  };
}

export type WorkbenchDisclosureResult =
  | {
      readonly ok: true;
      readonly requestId: string;
      readonly providerId: string;
      readonly model: string;
      readonly baseURLOrigin: string;
      readonly answer: string;
      readonly usage?: { readonly inputTokens: number; readonly outputTokens: number };
    }
  | { readonly ok: false; readonly status: number; readonly error: string; readonly message: string };

const TIMEOUT_MS = 90_000;
const LIST_TIMEOUT_MS = 5_000;

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === "localhost" || lower === "127.0.0.1" || lower === "::1" || lower === "[::1]";
}

function workshopBase(workshop: WorkshopConfig | undefined): { readonly url: string; readonly token: string } | null {
  if (!workshop?.url || !workshop.key_path) return null;
  let parsed: URL;
  try {
    parsed = new URL(workshop.url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopbackHost(parsed.hostname))) {
    return null;
  }
  const token = workshopKeyToken(workshop.key_path);
  if (!token || !token.startsWith("wbs1.")) return null;
  return { url: workshop.url.replace(/\/+$/, ""), token };
}

/** Query Workbench for currently callable permitted recipients without sending any material. */
export async function listWorkbenchRecipients(workshop: WorkshopConfig | undefined): Promise<RecipientListResult> {
  const conn = workshopBase(workshop);
  if (!conn) return { available: false, reason: "Workbench is not paired with an operator key." };
  try {
    const res = await fetch(`${conn.url}/disclosure/recipients`, {
      method: "GET",
      headers: { authorization: `Bearer ${conn.token}` },
      redirect: "manual",
      signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
    });
    if (res.status === 404) return { available: false, reason: "Connected Workbench does not support isolated disclosure." };
    if (res.status === 401 || res.status === 403) return { available: false, reason: "Workbench refused the paired operator key." };
    if (!res.ok) return { available: false, reason: `Workbench returned HTTP ${res.status}.` };
    const body = (await res.json().catch(() => null)) as { recipients?: unknown } | null;
    if (!body || !Array.isArray(body.recipients)) return { available: false, reason: "Workbench returned an unreadable recipient list." };
    const recipients = body.recipients.filter(
      (r): r is WorkbenchRecipient =>
        Boolean(r) &&
        typeof r === "object" &&
        typeof (r as WorkbenchRecipient).providerId === "string" &&
        typeof (r as WorkbenchRecipient).displayName === "string" &&
        typeof (r as WorkbenchRecipient).model === "string" &&
        typeof (r as WorkbenchRecipient).protocol === "string" &&
        typeof (r as WorkbenchRecipient).baseURLOrigin === "string" &&
        typeof (r as WorkbenchRecipient).isCurrent === "boolean",
    );
    return { available: true, recipients };
  } catch {
    return { available: false, reason: "Workbench did not answer." };
  }
}

/** Dispatch one operator-confirmed isolated disclosure call to Workbench. */
export async function callWorkbenchDisclosure(
  workshop: WorkshopConfig | undefined,
  payload: WorkbenchDisclosureRequest,
): Promise<WorkbenchDisclosureResult> {
  const conn = workshopBase(workshop);
  if (!conn) return { ok: false, status: 503, error: "not_connected", message: "Workbench is not paired with an operator key." };
  try {
    const res = await fetch(`${conn.url}/disclosure/ask`, {
      method: "POST",
      headers: { authorization: `Bearer ${conn.token}`, "content-type": "application/json" },
      body: JSON.stringify(payload),
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok && typeof body.answer === "string" && typeof body.providerId === "string" && typeof body.model === "string") {
      return {
        ok: true,
        requestId: typeof body.requestId === "string" ? body.requestId : payload.requestId,
        providerId: body.providerId,
        model: body.model,
        baseURLOrigin: typeof body.baseURLOrigin === "string" ? body.baseURLOrigin : payload.recipient.baseURLOrigin,
        answer: body.answer,
        ...(body.usage && typeof body.usage === "object"
          ? { usage: body.usage as { readonly inputTokens: number; readonly outputTokens: number } }
          : {}),
      };
    }
    const code = typeof body.error === "string" ? body.error : `http_${res.status}`;
    const message =
      code === "recipient_changed" || code === "recipient_not_found"
        ? "The model recipient changed since your preview. Refresh the preview and confirm again."
        : code === "recipient_not_allowed"
          ? "That model recipient is not permitted. Nothing was sent."
          : code === "confirmation_mismatch"
            ? "The selection or recipient no longer matches what you confirmed. Refresh the preview."
            : code === "capture_unavailable"
              ? "Workbench could not open one of the pinned sources for you. Nothing was sent."
              : typeof body.message === "string"
                ? body.message
                : "Workbench refused the request. Nothing was sent.";
    return { ok: false, status: res.status, error: code, message };
  } catch {
    return { ok: false, status: 502, error: "unreachable", message: "Workbench did not answer. Nothing was saved." };
  }
}
