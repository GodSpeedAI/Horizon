/** @jsxImportSource react */
/** What the agent given a step is doing, and what it says, marked as its own account. */
import type { ReactNode } from "react";

import type { AgentRunView } from "./agent-run.ts";

/** `status` adds the sentence; a row says it in its own stages already. */
export function AgentRun({ run, status = true }: { readonly run: AgentRunView; readonly status?: boolean }): ReactNode {
  return (
    <div className="agent-run" data-agent-state={run.state}>
      {status ? <p>{run.words}</p> : null}
      {run.stale === undefined ? null : (
        <p className="muted" role="status">
          {run.stale}
        </p>
      )}
      {run.answer === undefined ? null : (
        <figure className="agent-says">
          <figcaption>The agent says (not checked)</figcaption>
          <blockquote>{run.answer}</blockquote>
          {run.answerCut === true ? <p className="muted">Cut short here. The rest is in Workbench.</p> : null}
        </figure>
      )}
      {run.by === undefined && run.cost === undefined ? null : <p className="muted">{[run.by, run.cost === undefined ? undefined : `cost ${run.cost}`].filter((x) => x !== undefined).join(" · ")}</p>}
      {run.href === undefined ? null : (
        <p>
          <a href={run.href} target="_blank" rel="noreferrer" data-agent-link>
            Open in Workbench
          </a>
        </p>
      )}
    </div>
  );
}
