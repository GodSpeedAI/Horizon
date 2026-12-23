/**
 * Puts what agents are doing onto the desk's rows, decision cards and phone cards. Nothing here is
 * stored: each view is read from Workbench when the desk is read.
 */
import { agentRunView, type StepRef, type agentRuns, type ReadRuns } from "./agent-runs.ts";
import type { AgentRunView } from "../ui/desk/agent-run.ts";
import type { ConversationRow, RowStage } from "../ui/desk/conversation-model.ts";

export const AGENT_STAGE = "Given to an agent";

const stepKey = (s: StepRef): string => `${s.caseId}/${s.planItemId}`;

/** The step a row handed to an agent, whether or not the send said it arrived. */
export function agentStepOf(row: ConversationRow): StepRef | null {
  if (row.kind !== "handoff" || row.refs.case_id === undefined || row.refs.step_id === undefined) return null;
  return row.stages?.some((g) => g.name === AGENT_STAGE) === true ? { caseId: row.refs.case_id, planItemId: row.refs.step_id } : null;
}

export interface DeskRunsDeps {
  readonly runs: ReturnType<typeof agentRuns>;
  readonly tenant: string;
  /** A reader for Workbench as it is connected now; null when it is not. */
  readonly reader: () => ReadRuns | null;
  /** Where Workbench opens from a surface. */
  readonly base: string | null;
}

export async function agentViews(deps: DeskRunsDeps, steps: readonly StepRef[], base: string | null = deps.base): Promise<ReadonlyMap<string, AgentRunView>> {
  if (steps.length === 0) return new Map();
  const found = await deps.runs(deps.tenant, steps, deps.reader());
  const views = new Map<string, AgentRunView>();
  for (const step of steps) {
    const view = agentRunView(found(step), base);
    if (view !== undefined) views.set(stepKey(step), view);
  }
  return views;
}

/** What a send that could not confirm the hand off wrote at the end of its row. */
const SENDERS_DOUBT = / (?:It was not given to an agent:|It is not known yet whether an agent took it:)[\s\S]*$/;

function agentStage(stage: RowStage, view: AgentRunView): RowStage {
  // The send may have failed to report and the agent still have the step: what Workbench says now wins.
  if (view.state === "unreachable") return stage;
  return { name: AGENT_STAGE, status: view.state === "failed" || view.state === "cancelled" || view.state === "missing" ? "refused" : "done", words: view.words };
}

/** The case keeper has the step as finished. */
export const resultSeen = (row: ConversationRow): boolean => row.stages?.some((g) => g.name === "Result seen" && g.status === "done") === true;

/** Adds each handed-over row's agent view. A finished step keeps its answer to read, and nothing more. */
export async function withAgentRuns(deps: DeskRunsDeps, rows: ConversationRow[]): Promise<ConversationRow[]> {
  // Newest first, so a long history never crowds out the work in hand.
  const steps = [...rows].reverse().flatMap((r) => agentStepOf(r) ?? []);
  const views = await agentViews(deps, steps);
  return rows.map((row) => {
    const step = agentStepOf(row);
    const view = step === null ? undefined : views.get(stepKey(step));
    if (view === undefined) return row;
    const arrived = view.state !== "missing" && view.state !== "unreachable";
    return { ...row, ...(arrived ? { outcome: row.outcome.replace(SENDERS_DOUBT, " It was given to an agent.") } : {}), agent: resultSeen(row) ? { ...view, again: undefined } : view, stages: row.stages!.map((g) => (g.name === AGENT_STAGE ? agentStage(g, view) : g)) };
  });
}

export const agentViewKey = stepKey;
