/**
 * Reads one kept paragraph from Workbench with the capture key (REQ-SRC-003). That key opens
 * `POST /capture/read` and nothing else; it is read from its file for each request and never leaves this module.
 */
import type { DurableStore } from "@godspeedai/cognate-events";
import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { WorkshopConfig } from "../config/types.ts";
import { contentDigest, type PinnedSource, type SourceRead } from "../domain/source.ts";

export const captureKeyPath = (config: WorkshopConfig): string => join(dirname(config.key_path), "workbench-capture.key");

const Answer = z.object({
  runId: z.string(),
  browserSessionId: z.string(),
  captureId: z.string(),
  digest: z.string(),
  text: z.string().min(1),
  url: z.string(),
  title: z.string(),
  observedAt: z.string(),
});

function readKey(path: string): { readonly token: string; readonly writtenAt: number } | null {
  try {
    const file = statSync(path);
    if (process.platform !== "win32" && (file.mode & 0o077) !== 0) return null;
    const token = readFileSync(path, "utf8").trim();
    return token === "" ? null : { token, writtenAt: file.mtimeMs };
  } catch {
    return null;
  }
}

export const CONNECTION_COLLECTION = "horizon-source-connections";

const DESK_OWNER = "desk-owner";
const OPERATORS_COLLECTION = "identity-operators";
type Who = { readonly tenant: string; readonly operator: string };
const same = (a: Who, b: Record<string, unknown>): boolean => a.tenant === b.tenant && a.operator === b.operator;

/** At every start: who this desk belongs to, and since when. A change of operator or tenant is noticed here. */
export async function noteDeskOwner(store: DurableStore, who: Who, now: Date): Promise<void> {
  const row = await store.getRecord(CONNECTION_COLLECTION, DESK_OWNER);
  if (row !== undefined && same(who, row.value)) return;
  // The first start that keeps this record. Whoever else the store knows as its operator may have connected Workbench before.
  const others = row === undefined && (await store.listRecords(OPERATORS_COLLECTION, {})).length > 1;
  await store.commit({ appends: [], records: [{ collection: CONNECTION_COLLECTION, id: DESK_OWNER, expectedVersion: row?.version ?? 0, value: { ...who, since: row === undefined && !others ? 0 : now.getTime() } }] });
}

/**
 * A capture key opens one person's captures, and the file does not say whose. It belongs to whoever the desk belonged to
 * when the file was written: after a change of operator or tenant it is not used until Workbench is connected again.
 */
export async function ownsCaptureKey(store: DurableStore, who: Who, writtenAt: number): Promise<boolean> {
  const owner = (await store.getRecord(CONNECTION_COLLECTION, DESK_OWNER))?.value;
  return owner !== undefined && same(who, owner) && writtenAt >= Number(owner.since);
}

/** The key and the words go out only encrypted, or without leaving this computer. */
export const keepsToItself = (url: URL): boolean => url.protocol === "https:" || url.hostname === "localhost" || url.hostname === "[::1]" || /^127(\.\d{1,3}){3}$/.test(url.hostname);

export async function readCapture(config: WorkshopConfig | undefined, pin: PinnedSource, mayUse: (writtenAt: number) => Promise<boolean>, timeoutMs = 5_000): Promise<SourceRead> {
  const key = config === undefined ? null : readKey(captureKeyPath(config));
  if (config === undefined || key === null) return { ok: false, reason: "not_connected" };
  if (!(await mayUse(key.writtenAt))) return { ok: false, reason: "not_connected" };
  if (!keepsToItself(new URL(config.url))) return { ok: false, reason: "not_connected" };
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(new URL("/capture/read", config.url), {
      method: "POST",
      redirect: "error",
      headers: { authorization: `Bearer ${key.token}`, "content-type": "application/json" },
      body: JSON.stringify({ runId: pin.run_ref, browserSessionId: pin.browser_session_ref, captureId: pin.capture_ref, digest: pin.content_digest }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status === 401) return { ok: false, reason: "not_allowed" };
    if (response.status === 404) return { ok: false, reason: "missing" };
    if (!response.ok) return { ok: false, reason: "unreachable" };
    body = await response.json();
  } catch {
    return { ok: false, reason: "unreachable" };
  }
  const answer = Answer.safeParse(body);
  if (!answer.success) return { ok: false, reason: "mismatch" };
  const { runId, browserSessionId, captureId, digest, text, url, title, observedAt } = answer.data;
  const exact = runId === pin.run_ref && browserSessionId === pin.browser_session_ref && captureId === pin.capture_ref && digest === pin.content_digest;
  if (!exact || contentDigest(text) !== pin.content_digest) return { ok: false, reason: "mismatch" };
  return { ok: true, source: { text, url, title, observed_at: observedAt } };
}
