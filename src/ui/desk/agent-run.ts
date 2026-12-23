/**
 * What the desk shows of an agent working on a step handed to it. Workbench owns these facts; the desk
 * reads them live and never keeps them as its own. The agent's answer is a claim: only the case keeper
 * can say that a step finished.
 */
export type AgentRunState = "queued" | "working" | "waiting" | "stopping" | "answered" | "failed" | "cancelled" | "uncertain" | "missing" | "unreachable";

export interface AgentRunView {
  readonly state: AgentRunState;
  /** What the person can do about it from here: send a step that never arrived, or try an ended one again. */
  readonly again?: { readonly kind: "resend" | "retry"; readonly caseId: string; readonly planItemId: string };
  /** Two or three words for the row. */
  readonly label: string;
  /** One sentence: what is happening and, when it matters, what the person can do. */
  readonly words: string;
  /** The agent's own words. Never the result. */
  readonly answer?: string;
  readonly answerCut?: boolean;
  /** Agent, model and folder, when Workbench said. */
  readonly by?: string;
  readonly cost?: string;
  /** Where to see the work. Absent when this surface cannot open it. */
  readonly href?: string;
  /** Set when Workbench could not be asked: how old what is shown is. */
  readonly stale?: string;
}

/** How a row's mark reads while its step is not finished. */
export const AGENT_RUN_TONE: Readonly<Record<AgentRunState, "unseen" | "partial" | "refused">> = {
  missing: "refused",
  queued: "unseen",
  working: "unseen",
  waiting: "partial",
  answered: "partial",
  failed: "refused",
  stopping: "partial",
  cancelled: "refused",
  uncertain: "partial",
  unreachable: "unseen",
};

/** The same view for a phone: the desk's own address means nothing there, so the link goes through this remote. */
export function forPhone(view: AgentRunView): AgentRunView {
  const { href, ...rest } = view;
  const at = href?.indexOf("/#") ?? -1;
  return href === undefined || at < 0 ? rest : { ...rest, href: `/workbench${href.slice(at)}` };
}
