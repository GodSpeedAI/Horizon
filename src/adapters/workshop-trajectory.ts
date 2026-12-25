/**
 * The work agents did in Workbench, read for the desk. Workbench keeps the records and decides what this person may
 * read; nothing is copied here, and nothing here can change or start work.
 */
import type { Trajectory, TrajectorySummary } from "@godspeedai/cognate-ui-astryx/trajectory";
import { guarded, type Access } from "./workshop.ts";

const WAIT_MS = 15_000;
const NAMED = /^(session|assignment|task|gauntlet):[^\u0000-\u001f]{1,300}$/;

export type AgentWorkAnswer =
  | { readonly state: "read"; readonly work: readonly TrajectorySummary[] }
  | { readonly state: "opened"; readonly trajectory: Trajectory }
  | { readonly state: "step"; readonly sent?: string; readonly got?: string }
  | { readonly state: "stopped"; readonly message: string };

export async function agentWork(access: Access, asked: URLSearchParams): Promise<AgentWorkAnswer> {
  if (access.kind !== "ready") return { state: "stopped", message: access.words };
  const id = asked.get("id"), run = asked.get("run"), event = asked.get("event");
  const read = async <T>(capability: string, input: Record<string, string>): Promise<T> => (await guarded(access.client.invoke(capability, input), WAIT_MS)) as T;
  if (run && event) return { state: "step", ...(await read<{ sent?: string; got?: string }>("trajectory.step", { runId: run, eventId: event })) };
  if (!id) return { state: "read", work: (await read<{ trajectories: readonly TrajectorySummary[] }>("trajectory.list", {})).trajectories };
  if (!NAMED.test(id)) return { state: "stopped", message: "There is no such work." };
  return { state: "opened", trajectory: (await read<{ trajectory: Trajectory }>("trajectory.read", { id })).trajectory };
}
