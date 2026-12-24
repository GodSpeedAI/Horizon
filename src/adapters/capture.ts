/**
 * Reads one kept paragraph from Workbench with the capture key (REQ-SRC-003). That key opens
 * `POST /capture/read` and nothing else; it is read from its file for each request and never leaves this module.
 */
import { createHash } from "node:crypto";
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

function readKey(path: string): string | null {
  try {
    if (process.platform !== "win32" && (statSync(path).mode & 0o077) !== 0) return null;
    return readFileSync(path, "utf8").trim() || null;
  } catch {
    return null;
  }
}

export const CONNECTION_COLLECTION = "horizon-source-connections";

/**
 * A capture key opens one person's captures, and the file does not say whose. The first person to use a key here is
 * its owner; after a change of operator or tenant the key is not used until Workbench is connected again.
 */
export async function ownsCaptureKey(store: DurableStore, who: { readonly tenant: string; readonly operator: string }, keyDigest: string): Promise<boolean> {
  for (let attempt = 0; ; attempt += 1) {
    const owner = (await store.getRecord(CONNECTION_COLLECTION, keyDigest))?.value;
    if (owner !== undefined) return owner.tenant === who.tenant && owner.operator === who.operator;
    try {
      await store.commit({ appends: [], records: [{ collection: CONNECTION_COLLECTION, id: keyDigest, expectedVersion: 0, value: { tenant: who.tenant, operator: who.operator } }] });
    } catch (error) {
      if (attempt > 0) throw error; // someone else was first: read whose it is
    }
  }
}

export async function readCapture(config: WorkshopConfig | undefined, pin: PinnedSource, mayUse: (keyDigest: string) => Promise<boolean>, timeoutMs = 5_000): Promise<SourceRead> {
  const key = config === undefined ? null : readKey(captureKeyPath(config));
  if (config === undefined || key === null) return { ok: false, reason: "not_connected" };
  if (!(await mayUse(createHash("sha256").update(key).digest("hex")))) return { ok: false, reason: "not_connected" };
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(new URL("/capture/read", config.url), {
      method: "POST",
      redirect: "error",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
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
