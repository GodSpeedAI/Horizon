/**
 * A note's source: one paragraph Workbench observed and keeps (REQ-SRC-001..009). Horizon stores which
 * capture it is and the digest of its words, never the words, the address or the title.
 */
import { createHash } from "node:crypto";
import { z } from "zod";

const Id = z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/);

export const PinnedSource = z
  .object({ run_ref: Id, browser_session_ref: Id, capture_ref: Id, content_digest: z.string().regex(/^sha256:[0-9a-f]{64}$/) })
  .strict();
export type PinnedSource = z.infer<typeof PinnedSource>;

/** What Workbench answers for one capture. Shown to the person, never stored here. */
export interface SourceContent {
  readonly text: string;
  readonly url: string;
  readonly title: string;
  readonly observed_at: string;
}

/** Why a source cannot be shown now. The pin stays as it is in every case. */
export type SourceMissing = "not_connected" | "not_allowed" | "missing" | "unreachable" | "mismatch";
export type SourceRead = { readonly ok: true; readonly source: SourceContent } | { readonly ok: false; readonly reason: SourceMissing };
export type ReadSource = (pin: PinnedSource) => Promise<SourceRead>;

export const SOURCE_WORDS: Readonly<Record<SourceMissing, string>> = {
  not_connected: "Horizon has no key to read what Workbench keeps. In Workbench, open Settings and press Connect Horizon.",
  not_allowed: "Workbench no longer lets Horizon read this source. Its key has expired or was withdrawn. In Workbench, press Connect Horizon to renew it.",
  missing: "Workbench has no such paragraph for you.",
  unreachable: "Workbench did not answer, so this source cannot be shown now.",
  mismatch: "What Workbench returned is not the paragraph this note was saved with, so it is not shown.",
};

const PREFIX = "workbench-capture:";

/** The reference copied from Workbench Inspect (`src/browser/captureReference.ts` there): ids and digest only. */
export function parseCaptureReference(raw: unknown): PinnedSource | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (!text.startsWith(PREFIX) || text.length > 900) return null;
  const parts = text.slice(PREFIX.length).split("/");
  if (parts.length !== 4) return null;
  const pin = PinnedSource.safeParse({ run_ref: parts[0], browser_session_ref: parts[1], capture_ref: parts[2], content_digest: `sha256:${parts[3]}` });
  return pin.success ? pin.data : null;
}

export const contentDigest = (text: string): string => `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
