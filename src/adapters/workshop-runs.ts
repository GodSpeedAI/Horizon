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

/** The agent, model, folder and task a hand-off would go to, by name. Null when Workbench cannot be read. */
export async function describeAgent(access: Access, ids: { readonly expertId?: string; readonly workspaceId?: string; readonly taskId?: string; readonly sessionId?: string }): Promise<(AgentChoice & { readonly route: ModelRoute | null; readonly access: string; readonly workspaceId: string }) | null> {
  if (access.kind !== "ready" || access.client.readRows === undefined) return null;
  const read = access.client.readRows;
  try {
    const [experts, workspaces, workbench, models, sessions] = (await guarded(
      Promise.all(["experts", "workspaces", "workbench", "model-config", ...(ids.sessionId === undefined ? [] : ["sessions"])].map((name) => read(name))),
      READ_TIMEOUT_MS,
    )) as [Row[], Row[], Row[], Row[], Row[] | undefined];
    const row = (rows: Row[], key: string) => rows.find((r) => r.key === key || r.key.endsWith(`/${key}`))?.value;
    const expert = row(experts, "current")?.experts?.[ids.expertId ?? ""];
    // A delegate works in the folder of the session it was given.
    const workspaceId: string = ids.sessionId === undefined ? ids.workspaceId ?? "" : String(row(sessions ?? [], ids.sessionId)?.workspaceId ?? "");
    const folder = row(workspaces, `record/${workspaceId}`);
    const tools: unknown = expert?.definition?.tools;
    const may = !Array.isArray(tools) ? "Not stated" : tools.some((t) => t === "edit" || t === "bash" || t === "run_code") ? "Can change files and run commands" : "Can read, not change";
    const task = ids.taskId === undefined ? undefined : row(workbench, `task/${ids.taskId}`);
    const resolved = expert?.definition?.route ?? row(models, "current");
    const route = typeof resolved?.providerId === "string" && typeof resolved.baseURL === "string" && typeof resolved.model === "string"
      ? { providerId: resolved.providerId, baseURL: resolved.baseURL, model: resolved.model }
      : null;
    return {
      route,
      access: may,
      workspaceId,
      agent: String(expert?.name ?? UNKNOWN),
      model: String(expert?.definition?.route?.model ?? row(models, "current")?.model ?? UNKNOWN),
      folder: String(folder?.root ?? folder?.title ?? UNKNOWN),
      task: ids.taskId === undefined ? "No task is named" : String(task?.title ?? UNKNOWN),
    };
  } catch {
    return null;
  }
}
