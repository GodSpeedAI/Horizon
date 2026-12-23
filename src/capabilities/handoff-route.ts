/** Who a hand off goes to, and the previews that say so. */
import type { DurableStore } from "@godspeedai/cognate-events";

import { UI_STATE_COLLECTION } from "./workspace-records.ts";
import type { AssignmentApproval } from "../adapters/sea-forge-case.ts";

/** The model the agent resolves to, as Workbench names it. Absent where Workbench cannot list it. */
export interface ModelRoute {
  readonly providerId: string;
  readonly baseURL: string;
  readonly model: string;
}

export type AgentRoute =
  | { readonly kind: "expert"; readonly expertId: string; readonly workspaceId: string; readonly taskId: string | null; readonly model: ModelRoute | null; readonly definition: string }
  | { readonly kind: "delegate"; readonly principal: string; readonly sessionId: string; readonly taskId: string | null; readonly approval: AssignmentApproval; readonly model: ModelRoute | null; readonly definition: string };

const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, v) => (typeof v === "object" && v !== null && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v));

/** What the person is shown about the agent. */
export interface ShownAgent {
  readonly agent: string;
  readonly model: string;
  readonly folder: string;
  readonly access: string;
  readonly task: string;
  /** What the Expert is told and may use, as Workbench would run it; "" for a delegate, which is the person's own. */
  readonly instructions: string;
  readonly tools: string;
  readonly limits: string;
}

/**
 * One preview, as it was shown. Safety does not rest on it: the digest of what was shown travels with the request and
 * Workbench checks it when it admits the act. This is only so that a confirmation can say which preview it confirms.
 */
export interface PreviewRecord {
  readonly draftId: string;
  readonly caseId: string;
  /** A digest of the words handed off; the words themselves are not kept. */
  readonly text: string;
  /** null when it is not a review; "" while the step to review was not yet picked. */
  readonly review: string | null;
  readonly route: AgentRoute;
  /** Dropped once the preview is confirmed: a repeat needs only what is sent. */
  readonly shown?: ShownAgent;
  /** Set for "send it again" and "try again": the step, what Workbench had last said of it, and the try it follows. */
  readonly again?: { readonly kind: "resend" | "retry"; readonly planItemId: string; readonly looked: string; readonly attempt: number };
}

export const sameAgent = (a: { readonly route: AgentRoute; readonly shown?: ShownAgent }, b: { readonly route: AgentRoute; readonly shown?: ShownAgent }): boolean =>
  stable([a.route, a.shown]) === stable([b.route, b.shown]);

export const textDigest = (text: string): string => new Bun.CryptoHasher("sha256").update(text).digest("hex");

export const PREVIEW_LIFE_MS = 60 * 60 * 1000;
export const PREVIEW_TOO_OLD = "This preview is too old: open it again.";

interface Kept { readonly slot: string; readonly at: number; readonly record: PreviewRecord }
type Previews = { readonly value?: { readonly open?: Record<string, Kept> }; readonly version?: number } | null | undefined;

const previewsKey = (tenant: string, operator: string): string => `handoff-previews:${tenant}:${operator}`;
/** A confirmed preview is kept on its own and never expires: its id is how a repeat finds what was done. */
const confirmedKey = (tenant: string, operator: string, id: string): string => `handoff-confirmed:${tenant}:${operator}:${id}`;

/** Changes the person's open previews in one write, dropping the expired ones with it. `also` commits in the same write. */
async function changePreviews(store: DurableStore, tenant: string, operator: string, now: number,
  change: (open: Record<string, Kept>) => ReadonlyArray<{ readonly id: string; readonly value: unknown }> | void): Promise<void> {
  const id = previewsKey(tenant, operator);
  for (let tries = 0; ; tries++) {
    const found = (await store.getRecord(UI_STATE_COLLECTION, id)) as Previews;
    const open = Object.fromEntries(Object.entries(found?.value?.open ?? {}).filter(([, kept]) => now - kept.at <= PREVIEW_LIFE_MS));
    const also = change(open) ?? [];
    try {
      await store.commit({ appends: [], records: [
        { collection: UI_STATE_COLLECTION, id, expectedVersion: found?.version ?? 0, value: { open } as never },
        ...also.map((record) => ({ collection: UI_STATE_COLLECTION, id: record.id, expectedVersion: 0, value: record.value as never })),
      ] });
      return;
    } catch (error) {
      if (tries >= 20) throw error;
    }
  }
}

/** One open preview for each draft or step, purpose and tab: a new one takes the place of the last. */
export async function savePreview(store: DurableStore, tenant: string, operator: string, record: PreviewRecord, tab: string, now: number): Promise<string> {
  const slot = JSON.stringify(record.again ? ["again", record.caseId, record.again.planItemId, tab] : ["send", record.draftId, tab]);
  // The id carries its time, so an expired one that is already gone can still be told from one that never was.
  const id = `${now.toString(36)}.${crypto.randomUUID()}`;
  await changePreviews(store, tenant, operator, now, (open) => {
    for (const [other, kept] of Object.entries(open)) if (kept.slot === slot) delete open[other];
    open[id] = { slot, at: now, record };
  });
  return id;
}

const confirmed = async (store: DurableStore, tenant: string, operator: string, id: string): Promise<PreviewRecord | undefined> =>
  ((await store.getRecord(UI_STATE_COLLECTION, confirmedKey(tenant, operator, id))) as { readonly value?: PreviewRecord } | null | undefined)?.value;

/** The preview, "too-old", or undefined. One without `shown` has been confirmed, and is found however late. */
export async function readPreview(store: DurableStore, tenant: string, operator: string, id: unknown, now: number): Promise<PreviewRecord | "too-old" | undefined> {
  if (typeof id !== "string" || id === "") return undefined;
  const done = await confirmed(store, tenant, operator, id);
  if (done) return done;
  const at = Number.parseInt(id.split(".")[0] ?? "", 36);
  if (now - at > PREVIEW_LIFE_MS) return "too-old";
  return ((await store.getRecord(UI_STATE_COLLECTION, previewsKey(tenant, operator))) as Previews)?.value?.open?.[id]?.record;
}

/**
 * Claims the preview for the confirmation, in one conditional write, before anything is sent. From here on it cannot
 * expire and repeating it is the same attempt. False: it expired or was replaced first, so nothing may be sent.
 */
export async function claimPreview(store: DurableStore, tenant: string, operator: string, id: string, now: number): Promise<boolean> {
  if (await confirmed(store, tenant, operator, id)) return true;
  let claimed = false;
  await changePreviews(store, tenant, operator, now, (open) => {
    const kept = open[id];
    claimed = kept !== undefined;
    if (!kept) return;
    const { shown: _shown, ...record } = kept.record;
    delete open[id];
    return [{ id: confirmedKey(tenant, operator, id), value: record }];
  }).catch(async (error) => {
    // A second press at the same moment wrote it first.
    if (!(await confirmed(store, tenant, operator, id))) throw error;
    claimed = true;
  });
  return claimed || (await confirmed(store, tenant, operator, id)) !== undefined;
}
