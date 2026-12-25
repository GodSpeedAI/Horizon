/** @jsxImportSource react */
/** What agents did in Workbench, in the same view Workbench uses. It is only read here; acting on it happens there. */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { TrajectoryList, TrajectoryView, type TrajectoryTab } from "@godspeedai/cognate-ui-astryx/trajectory-view";
import { running, type Trajectory, type TrajectorySummary } from "@godspeedai/cognate-ui-astryx/trajectory";
import { Hidden, seen } from "./hidden.ts";
import type { AgentWorkAnswer } from "../../adapters/workshop-trajectory.ts";

async function ask(params: Record<string, string>): Promise<AgentWorkAnswer> {
  const reply = await fetch(`/desk/agent-work?${new URLSearchParams(params)}`, { credentials: "same-origin" });
  seen(reply);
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
  // Leaving the work closes the view, and with it every copy the view made: the comparison, the steps it opened.
  const guard = useCallback(async <T,>(work: Promise<T>): Promise<T> => { try { return await work; } catch (e) { if (e instanceof Hidden) { setId(undefined); setT(undefined); setAll(undefined); setProblem(e.message); } throw e; } }, []);
  const read = useCallback(async (which: string) => { const a = await guard(ask({ id: which })); if (a.state !== "opened") throw new Error("There is no such work."); return a.trajectory; }, [guard]);
  const now = t?.id === id ? t : undefined;
  // One reading at a time: the next is asked for after the last one was answered, however long that took.
  useEffect(() => {
    let on = true, timer: ReturnType<typeof setTimeout> | undefined;
    const next = (): void => { if (document.hidden) document.addEventListener("visibilitychange", next, { once: true }); else void look(); };
    const look = async (): Promise<void> => {
      let wait = 0;
      try {
        if (id) { const found = await read(id); if (on) setT(found); wait = running(found.state) ? EVERY_MS : 0; }
        else { const a = await guard(ask({})); if (a.state === "read") { if (on) setAll(a.work); wait = a.work.some((x) => running(x.state)) ? EVERY_MS : 0; } }
        if (on) setProblem("");
      } catch (e) { if (on) setProblem(words(e)); wait = EVERY_MS * 3; }
      if (on && wait) timer = setTimeout(next, wait);
    };
    void look();
    return () => { on = false; clearTimeout(timer); document.removeEventListener("visibilitychange", next); };
  }, [id, again, read, guard]);
  const retry = () => { setProblem(""); setAgain((n) => n + 1); };
  // What was read before stays in view, and says that it is not the latest.
  const stale = problem && (id ? now : all) ? <p role="status" className="agent-work-stale">This may be out of date. {problem} <button type="button" onClick={retry}>Try again</button></p> : null;
  if (!id) return <div className="agent-work">{stale}<TrajectoryList title="What agents did" all={all} problem={all ? "" : problem} onPick={setId} retry={retry} /></div>;
  return (
    <div className="agent-work">
      <p className="agent-work-bar">
        <button type="button" onClick={() => { setId(undefined); setProblem(""); }}>All agent work</button>
        <a href={`/workbench/#trajectories/${encodeURIComponent(id)}`} target="_blank" rel="noreferrer">Open in Workbench</a>
      </p>
      {stale}
      <TrajectoryView trajectory={now} loading={!now && !problem} problem={now ? "" : problem} retry={retry} {...(all ? { all } : {})} read={read} tab={tab} onTab={setTab}
        step={async (record) => { const a = await guard(ask({ run: record.runId ?? "", event: record.eventId ?? "" })); return a.state === "step" ? a : {}; }} />
    </div>
  );
}
