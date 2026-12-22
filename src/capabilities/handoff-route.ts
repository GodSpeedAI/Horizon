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
  | { readonly kind: "expert"; readonly expertId: string; readonly workspaceId: string; readonly taskId: string | null; readonly model: ModelRoute | null }
  | { readonly kind: "delegate"; readonly principal: string; readonly sessionId: string; readonly taskId: string | null; readonly approval: AssignmentApproval; readonly model: ModelRoute | null };

const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, v) => (typeof v === "object" && v !== null && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v));

/** What the person is shown about the agent. */
export interface ShownAgent {
  readonly agent: string;
  readonly model: string;
  readonly folder: string;
  readonly access: string;
  readonly task: string;
}

/**
 * One preview, exactly as it was shown. It is written once under its own id and never changed; a confirmation names
 * the id, so another preview (the same draft, another tab) changes nothing about it.
 */
export interface PreviewRecord {
  readonly draftId: string;
  readonly caseId: string;
  readonly text: string;
  /** null when it is not a review; "" while the step to review was not yet picked. */
  readonly review: string | null;
  readonly route: AgentRoute;
  readonly shown: ShownAgent;
  /** Set for "send it again" and "try again": the step, and what Workbench had last said of it. */
  readonly again?: { readonly kind: "resend" | "retry"; readonly planItemId: string; readonly looked: string; readonly follows: string };
}

export const sameAgent = (a: { readonly route: AgentRoute; readonly shown: ShownAgent }, b: { readonly route: AgentRoute; readonly shown: ShownAgent }): boolean =>
  stable([a.route, a.shown]) === stable([b.route, b.shown]);

const previewKey = (tenant: string, operator: string, id: string): string => `handoff-preview:${tenant}:${operator}:${id}`;
const attemptKey = (tenant: string, operator: string, id: string): string => `handoff-attempt:${tenant}:${operator}:${id}`;

export async function savePreview(store: DurableStore, tenant: string, operator: string, record: PreviewRecord): Promise<string> {
  const id = crypto.randomUUID();
  await store.commit({ appends: [], records: [{ collection: UI_STATE_COLLECTION, id: previewKey(tenant, operator, id), expectedVersion: 0, value: record as never }] });
  return id;
}

export async function readPreview(store: DurableStore, tenant: string, operator: string, id: unknown): Promise<PreviewRecord | undefined> {
  if (typeof id !== "string" || id === "") return undefined;
  const found = (await store.getRecord(UI_STATE_COLLECTION, previewKey(tenant, operator, id))) as { readonly value?: PreviewRecord } | null | undefined;
  return found?.value;
}

/** Whether this confirmation has already been acted on, so that repeating it is the same attempt. */
export async function attempted(store: DurableStore, tenant: string, operator: string, id: string): Promise<boolean> {
  return (await store.getRecord(UI_STATE_COLLECTION, attemptKey(tenant, operator, id))) != null;
}

export async function markAttempted(store: DurableStore, tenant: string, operator: string, id: string): Promise<void> {
  if (await attempted(store, tenant, operator, id)) return;
  await store.commit({ appends: [], records: [{ collection: UI_STATE_COLLECTION, id: attemptKey(tenant, operator, id), expectedVersion: 0, value: { at: new Date().toISOString() } }] })
    // A second press at the same moment wrote it first.
    .catch(() => {});
}
