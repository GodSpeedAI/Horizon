/**
 * Reads how the agents given steps are doing, in one batch, and turns it into what a person is told.
 * Kept in memory only, so that a Workbench that stops answering leaves the last known state on screen
 * with its age. A read that fails is never turned into a failed run.
 */
import type { AgentRunState, AgentRunView } from "../ui/desk/agent-run.ts";

export interface StepRef {
  readonly caseId: string;
  readonly planItemId: string;
}

/** One entry of Workbench's `case.handoff.status`. */
export interface RunEntry extends StepRef {
  readonly state: string;
  /** Further executions of the same step. */
  readonly others?: readonly { readonly state: string }[];
  readonly needs?: string;
  readonly agent?: string;
  readonly model?: string;
  readonly workspace?: string;
  readonly answer?: string;
  readonly answerTruncated?: boolean;
  readonly reason?: string;
  readonly cost?: { readonly usd: number };
  readonly link: string;
  readonly runId?: string;
  /** Workbench will start an ended step again when asked. */
  readonly retry?: boolean;
  readonly attempt?: number;
  /** What the agent given the step may do in the folder. */
  readonly access?: string;
  /** For a step that may be tried again: what that would run. */
  readonly definition?: { readonly digest: string; readonly name: string; readonly instructions: string; readonly tools: readonly string[]; readonly model: { readonly providerId: string; readonly baseURL: string; readonly model: string }; readonly access: string; readonly changed: boolean; readonly maxSteps: number; readonly budget?: { readonly maxTotalTokens?: number; readonly maxCostUsd?: number } };
}

export type ReadRuns = (steps: readonly StepRef[]) => Promise<readonly RunEntry[] | null>;

export const BATCH = 50;
const FIRST_WAIT_MS = 2_000;
const BUSY_WAIT_MS = 30_000;
const SETTLED_WAIT_MS = 60_000;

interface Known {
  entry: RunEntry | null;
  readAt: number;
  dueAt: number;
  /** Reads in a row that brought nothing new, or failed. */
  quiet: number;
  failing: boolean;
}

const keyOf = (s: StepRef): string => `${s.caseId}\u0000${s.planItemId}`;
const settled = (state: string): boolean => state === "answered" || state === "failed" || state === "cancelled" || state === "not-found";
const backoff = (quiet: number, cap: number): number => Math.min(FIRST_WAIT_MS * 2 ** Math.min(quiet, 8), cap);

/** How long a page waits for Workbench before showing what it already knows. A slower answer is still kept. */
const PATIENCE_MS = 4_000;

export function agentRuns(now: () => number, patienceMs = PATIENCE_MS) {
  const known = new Map<string, Known>();
  const inFlight = new Set<string>();
  /** Steps something was done to while a read of them was on its way. */
  const redo = new Set<string>();

  const read = async function read(tenant: string, steps: readonly StepRef[], reader: ReadRuns | null): Promise<(step: StepRef) => { entry: RunEntry | null; age: number | null; failing: boolean } | undefined> {
    const at = now();
    const key = (s: StepRef): string => `${tenant}\u0000${keyOf(s)}`;
    const wanted = [...new Map(steps.map((s) => [key(s), s])).values()];
    const due = wanted.filter((s) => !inFlight.has(key(s)) && (known.get(key(s))?.dueAt ?? 0) <= at).slice(0, BATCH);
    const take = async (): Promise<void> => {
      let entries: readonly RunEntry[] | null = null;
      try {
        entries = reader === null ? null : await reader(due.map(({ caseId, planItemId }) => ({ caseId, planItemId })));
      } catch (error) {
        entries = null;
        // Once per failing stretch, so the host's log says why the rows went stale.
        if (due.some((step) => known.get(key(step))?.failing !== true)) console.warn(`horizon: reading ${due.length} agent step(s) from Workbench failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      const byStep = new Map((entries ?? []).map((e) => [keyOf(e), e]));
      for (const step of due) {
        const before = known.get(key(step));
        // Something was done to the step after this was asked: what came back is shown, and it is asked again at once.
        const overtaken = redo.delete(key(step));
        const entry = byStep.get(keyOf(step));
        if (entry === undefined) {
          const quiet = before?.failing === true ? before.quiet + 1 : 0;
          known.set(key(step), { entry: before?.entry ?? null, readAt: before?.readAt ?? at, dueAt: overtaken ? 0 : at + backoff(quiet, SETTLED_WAIT_MS), quiet, failing: true });
          continue;
        }
        const quiet = before?.entry?.state === entry.state && !before.failing ? before.quiet + 1 : 0;
        const wait = settled(entry.state) ? SETTLED_WAIT_MS : backoff(quiet, BUSY_WAIT_MS);
        known.set(key(step), { entry, readAt: at, dueAt: overtaken ? 0 : at + wait, quiet, failing: false });
      }
      while (known.size > 1_000) known.delete(known.keys().next().value!);
    };
    if (due.length > 0) {
      for (const step of due) inFlight.add(key(step));
      const reading = take().finally(() => {
        for (const step of due) inFlight.delete(key(step));
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([reading, new Promise<void>((resolve) => { timer = setTimeout(resolve, patienceMs); })]).finally(() => clearTimeout(timer));
    }
    return (step) => {
      const k = known.get(key(step));
      const late = inFlight.has(key(step));
      if (k === undefined) return late ? { entry: null, age: null, failing: true } : undefined;
      return { entry: k.entry, age: k.entry === null ? null : at - k.readAt, failing: k.failing || late };
    };
  };
  /** After something was done to a step, it is read again at once; what was known stays until then. */
  return Object.assign(read, {
    refresh: (tenant: string, step: StepRef): void => {
      const key = `${tenant}\u0000${keyOf(step)}`;
      const k = known.get(key);
      if (k !== undefined) k.dueAt = 0;
      if (inFlight.has(key)) redo.add(key);
    },
  });
}

const LABEL: Readonly<Record<AgentRunState, string>> = {
  queued: "Agent not started",
  working: "Agent working",
  waiting: "Agent needs you",
  answered: "Agent answered",
  failed: "Agent failed",
  stopping: "Agent stopping",
  cancelled: "Agent stopped",
  uncertain: "Check the agent's work",
  missing: "Agent did not get it",
  unreachable: "Workbench not reached",
};

function sentence(entry: RunEntry, state: AgentRunState): string {
  switch (state) {
    case "queued": return entry.needs === undefined ? "The agent has the step and has not started on it yet." : `Workbench has the step. ${entry.needs}`;
    case "working": return "The agent is working on the step.";
    case "waiting": return `The agent is waiting for you. ${entry.needs ?? "Open it in Workbench."}`;
    case "answered": return "The agent has answered. That is its own account: check it before you mark the step done.";
    case "failed": return `The agent failed. ${entry.reason ?? "Workbench recorded no reason."} ${entry.retry === true ? "You can try again, or do the step yourself." : "You can do the step yourself."}`;
    case "stopping": return "You stopped it. The run has not ended yet.";
    case "cancelled": return "The agent was stopped before it finished.";
    case "uncertain": return `The agent was interrupted, and what its last action did is not known. ${entry.needs ?? "Check it in Workbench."}`;
    case "missing": return "It did not arrive: Workbench has no record of this step. You can send it again.";
    case "unreachable": return "Workbench has not answered, so how the agent is doing is not known.";
  }
}

const ageWords = (ms: number): string => (ms < 60_000 ? "under a minute ago" : ms < 3_600_000 ? `${Math.floor(ms / 60_000)} min ago` : `${Math.floor(ms / 3_600_000)} h ago`);

const isState = (s: string): s is AgentRunState => Object.hasOwn(LABEL, s) && s !== "unreachable";

/**
 * The view of one step, or nothing when there is no agent run to speak of. `base` is where Workbench
 * opens from this surface (`http://127.0.0.1:…` on the desk, `/workbench` on a phone), or null.
 */
/** A step run more than once says so: one run never stands silently for the rest. */
function alsoRan(given: RunEntry["others"]): string {
  const others = (Array.isArray(given) ? given : []).filter((run) => typeof run?.state === "string");
  if (others.length === 0) return "";
  const labels = others.map((run) => (isState(run.state) ? LABEL[run.state as AgentRunState] : "Not known").toLowerCase());
  return ` This step was given to an agent ${others.length + 1} times; also: ${labels.join(", ")}.`;
}

export function agentRunView(found: { entry: RunEntry | null; age: number | null; failing: boolean } | undefined, base: string | null): AgentRunView | undefined {
  if (found === undefined) return undefined;
  const { entry, failing } = found;
  if (entry === null) return failing ? { state: "unreachable", label: LABEL.unreachable, words: sentence({ caseId: "", planItemId: "", state: "", link: "" }, "unreachable") } : undefined;
  const said = entry.state === "not-found" ? "missing" : entry.state;
  if (!isState(said)) return undefined;
  const state = said;
  // Only the desk can do it: the phone reaches Workbench under a path of its own.
  const kind = base?.startsWith("/") === true ? null : state === "missing" ? "resend" : (state === "failed" || state === "cancelled") && entry.retry === true ? "retry" : null;
  const by = [entry.agent, entry.model, entry.workspace === undefined ? undefined : `folder ${entry.workspace}`].filter((x) => x !== undefined && x !== "").join(" · ");
  // Only a place inside Workbench is linked: the other product does not choose the host.
  const href = base !== null && /^#handoffs\/[^\s"'<>]+$/.test(entry.link) ? `${base.replace(/\/+$/, "")}/${entry.link}` : undefined;
  return {
    state,
    label: LABEL[state],
    words: sentence(entry, state) + alsoRan(entry.others),
    ...(kind === null ? {} : { again: { kind, caseId: entry.caseId, planItemId: entry.planItemId } }),
    ...(typeof entry.answer === "string" && entry.answer !== "" ? { answer: entry.answer.slice(0, 4_000) } : {}),
    ...(entry.answerTruncated === true ? { answerCut: true } : {}),
    ...(by === "" ? {} : { by }),
    ...(typeof entry.cost?.usd === "number" ? { cost: `$${entry.cost.usd.toFixed(entry.cost.usd > 0 && entry.cost.usd < 0.01 ? 4 : 2)}` } : {}),
    ...(href === undefined ? {} : { href }),
    ...(failing ? { stale: `Workbench did not answer just now. This is what it said ${ageWords(found.age ?? 0)}.` } : {}),
  };
}
