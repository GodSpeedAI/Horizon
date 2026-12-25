/** @jsxImportSource react */
/** What agents did in Workbench, in the same view Workbench uses. It is only read here; acting on it happens there. */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { TrajectoryList, TrajectoryView, type TrajectoryTab } from "@godspeedai/cognate-ui-astryx/trajectory-view";
import type { Trajectory, TrajectorySummary } from "@godspeedai/cognate-ui-astryx/trajectory";
import type { AgentWorkAnswer } from "../../adapters/workshop-trajectory.ts";

async function ask(params: Record<string, string>): Promise<AgentWorkAnswer> {
  const reply = await fetch(`/desk/agent-work?${new URLSearchParams(params)}`, { credentials: "same-origin" });
  if (reply.status === 403) throw new Error("This is hidden while you are presenting.");
  const answer = (await reply.json().catch(() => ({ state: "stopped", message: "The desk did not answer. Try again." }))) as AgentWorkAnswer;
  if (answer.state === "stopped") throw new Error(answer.message);
  return answer;
}
const words = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The records are read again this often while something is under way, and not while the page is hidden. */
const EVERY_MS = 5_000;

export function AgentWork(): ReactNode {
  const [id, setId] = useState<string>(), [all, setAll] = useState<readonly TrajectorySummary[]>(), [t, setT] = useState<Trajectory>();
  const [problem, setProblem] = useState(""), [again, setAgain] = useState(0), [tab, setTab] = useState<TrajectoryTab>("story");
  const read = useCallback(async (which: string) => { const a = await ask({ id: which }); if (a.state !== "opened") throw new Error("There is no such work."); return a.trajectory; }, []);
  const now = t?.id === id ? t : undefined;
  const live = id ? !now || ["running", "waiting"].includes(now.state) : (all ?? []).some((x) => x.state === "running" || x.state === "waiting");
  useEffect(() => {
    let on = true;
    const failed = (e: unknown) => { if (on) setProblem(words(e)); };
    if (id) read(id).then((next) => { if (on) { setT(next); setProblem(""); } }, failed);
    else ask({}).then((a) => { if (on && a.state === "read") { setAll(a.work); setProblem(""); } }, failed);
    return () => { on = false; };
  }, [id, again, read]);
  useEffect(() => {
    if (!live || problem) return;
    const timer = setTimeout(function look() { if (document.hidden) document.addEventListener("visibilitychange", () => setAgain((n) => n + 1), { once: true }); else setAgain((n) => n + 1); }, EVERY_MS);
    return () => clearTimeout(timer);
  }, [live, problem, again, t, all]);
  const retry = () => { setProblem(""); setAgain((n) => n + 1); };
  if (!id) return <div className="agent-work"><TrajectoryList title="What agents did" all={all} problem={all ? "" : problem} onPick={setId} retry={retry} /></div>;
  return (
    <div className="agent-work">
      <p className="agent-work-bar">
        <button type="button" onClick={() => { setId(undefined); setProblem(""); }}>All agent work</button>
        <a href={`/workbench/#trajectories/${encodeURIComponent(id)}`} target="_blank" rel="noreferrer">Open in Workbench</a>
      </p>
      <TrajectoryView trajectory={now} loading={!now && !problem} problem={now ? "" : problem} retry={retry} {...(all ? { all } : {})} read={read} tab={tab} onTab={setTab}
        step={async (record) => { const a = await ask({ run: record.runId ?? "", event: record.eventId ?? "" }); return a.state === "step" ? a : {}; }} />
    </div>
  );
}
