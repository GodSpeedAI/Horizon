/**
 * The reads Horizon makes of Workbench about agent work: how the steps it handed over are doing, and who
 * would take the next one. Both only read, with the same key the hand-off uses.
 */
import type { ModelRoute } from "../capabilities/handoff-route.ts";
import type { Json } from "@godspeedai/cognate-events";

import type { ReadRuns, RunEntry } from "../capabilities/agent-runs.ts";
import { guarded, type Access } from "./workshop.ts";

/** Long, because a busy Workbench answers late rather than never; the page does not wait this long. */
const READ_TIMEOUT_MS = 30_000;

/** Where a step came from, shown in Workbench with a way back. */
export interface HandoffOrigin {
  readonly caseTitle: string;
  readonly stepTitle: string;
  readonly returnUrl: string;
}

export function runReader(access: Access): ReadRuns | null {
  if (access.kind !== "ready") return null;
  return async (handoffs) => {
    const result = (await guarded(access.client.invoke("case.handoff.status", { handoffs } as unknown as Json), READ_TIMEOUT_MS)) as { handoffs?: unknown } | null;
    const list = result?.handoffs;
    if (!Array.isArray(list)) return null;
    return list.filter((e): e is RunEntry => typeof e?.caseId === "string" && typeof e.planItemId === "string" && typeof e.state === "string" && typeof e.link === "string");
  };
}

export interface AgentChoice {
  readonly agent: string;
  readonly model: string;
  readonly folder: string;
  readonly task: string;
}

export const UNKNOWN = "Workbench did not say";

type Row = { readonly key: string; readonly value: any };

/** What Workbench says would run, and the digest that goes back with the request so it can check. */
export interface AgentDefinition {
  readonly digest: string;
  readonly name: string;
  readonly instructions: string;
  readonly tools: readonly string[];
  readonly model: ModelRoute;
  readonly workspaceId: string;
  readonly access: string;
  readonly maxSteps: number;
  readonly budget?: { readonly maxInputTokens?: number; readonly maxOutputTokens?: number; readonly maxTotalTokens?: number; readonly maxCostUsd?: number };
}

/** The limits a run works within, in words. */
export const limitsWords = (d: Pick<AgentDefinition, "maxSteps" | "budget">): string =>
  [`${d.maxSteps} steps at most`, ...Object.entries(d.budget ?? {}).filter(([key, value]) => key.startsWith("max") && typeof value === "number").map(([key, value]) => `${key.slice(3).replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()} ${value}`)].join(", ");

/** The agent, its definition, the folder and task a hand-off would go to. Null when Workbench cannot be read. */
export async function describeAgent(access: Access, ids: { readonly expertId?: string; readonly workspaceId?: string; readonly taskId?: string; readonly sessionId?: string; readonly delegateId?: string }): Promise<{ readonly definition: AgentDefinition; readonly folder: string; readonly task: string } | null> {
  if (access.kind !== "ready" || access.client.readRows === undefined) return null;
  const read = access.client.readRows;
  try {
    const agent = ids.sessionId === undefined ? { expertId: ids.expertId ?? "", workspaceId: ids.workspaceId ?? "" } : { sessionId: ids.sessionId, delegateId: ids.delegateId ?? "", ...(ids.taskId === undefined ? {} : { taskId: ids.taskId }) };
    const [answer, workspaces, workbench] = (await guarded(
      Promise.all([access.client.invoke("case.handoff.status", { handoffs: [], agent } as unknown as Json), read("workspaces"), read("workbench")]),
      READ_TIMEOUT_MS,
    )) as [{ agent?: AgentDefinition } | null, Row[], Row[]];
    const definition = answer?.agent;
    if (typeof definition?.digest !== "string" || typeof definition.model?.model !== "string") return null;
    const row = (rows: Row[], key: string) => rows.find((r) => r.key === key || r.key.endsWith(`/${key}`))?.value;
    const folder = row(workspaces, `record/${definition.workspaceId}`);
    const task = ids.taskId === undefined ? undefined : row(workbench, `task/${ids.taskId}`);
    return {
      definition,
      folder: String(folder?.root ?? folder?.title ?? UNKNOWN),
      task: ids.taskId === undefined ? "No task is named" : String(task?.title ?? UNKNOWN),
    };
  } catch {
    return null;
  }
}
