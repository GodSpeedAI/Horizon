/**
 * Who a hand off goes to, recorded once when it is previewed. Confirming sends exactly this, and sending the same
 * draft again sends it again, whatever the settings say by then.
 */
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

export const sameRoute = (a: AgentRoute, b: AgentRoute): boolean => stable(a) === stable(b);

const keyOf = (tenant: string, operator: string, draftId: string): string => `preview-route:${tenant}:${operator}:${draftId}`;

export async function rememberPreviewRoute(store: DurableStore, tenant: string, operator: string, draftId: string, route: AgentRoute | null): Promise<void> {
  const id = keyOf(tenant, operator, draftId);
  const current = await store.getRecord(UI_STATE_COLLECTION, id);
  await store.commit({ appends: [], records: [{ collection: UI_STATE_COLLECTION, id, expectedVersion: current?.version ?? 0, value: { route } as never }] });
}

export async function previewedRoute(store: DurableStore, tenant: string, operator: string, draftId: string): Promise<AgentRoute | null> {
  const record = (await store.getRecord(UI_STATE_COLLECTION, keyOf(tenant, operator, draftId))) as { readonly value?: { readonly route?: AgentRoute | null } } | null | undefined;
  return record?.value?.route ?? null;
}
