/** @jsxImportSource react */
/** What the agent given a step is doing, and what it says, marked as its own account. */
import { TAB_ID } from "./tab.ts";
import { personFetch } from "./client/person-fetch.ts";
import { useState, type ReactNode } from "react";

import type { AgentRunView } from "./agent-run.ts";

/** Send again, or try again: the first press only says what would happen; the second does it. */
function Again({ again }: { readonly again: NonNullable<AgentRunView["again"]> }): ReactNode {
  const [asked, setAsked] = useState<{ readonly words: string; readonly confirm?: string; readonly definition?: { readonly tools: string; readonly instructions: string } } | null>(null);
  const [busy, setBusy] = useState(false);
  const call = async (confirm?: string): Promise<void> => {
    setBusy(true);
    try {
      const response = await personFetch("/desk/handoff/again", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ case_id: again.caseId, step_id: again.planItemId, tab: TAB_ID, ...(confirm === undefined ? {} : { preview_id: confirm }) }),
      });
      const body = (await response.json()) as { readonly message?: string; readonly preview_id?: string; readonly definition?: { readonly tools: string; readonly instructions: string } };
      setAsked({ words: body.message ?? "That did not work.", ...(body.preview_id === undefined ? {} : { confirm: body.preview_id }), ...(body.definition?.instructions ? { definition: body.definition } : {}) });
    } catch {
      // Confirming the same preview again is the same attempt, so it stays offered.
      setAsked({ words: "The desk did not answer. It is not known whether anything was sent.", ...(confirm === undefined ? {} : { confirm }) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="agent-again">
      {asked === null ? null : <p role="status">{asked.words}</p>}
      {asked?.definition === undefined ? null : (
        <details>
          <summary>What it is told, and may use: {asked.definition.tools}</summary>
          <p>{asked.definition.instructions}</p>
        </details>
      )}
      {asked?.confirm === undefined ? (
        <button type="button" disabled={busy} onClick={() => void call()}>
          {again.kind === "resend" ? "Send it again" : "Try again"}
        </button>
      ) : (
        <>
          <button type="button" disabled={busy} onClick={() => void call(asked.confirm)}>
            Confirm
          </button>{" "}
          <button type="button" disabled={busy} onClick={() => setAsked(null)}>
            Not now
          </button>
        </>
      )}
    </div>
  );
}

/** `status` adds the sentence; a row says it in its own stages already. */
export function AgentRun({ run, status = true }: { readonly run: AgentRunView; readonly status?: boolean }): ReactNode {
  return (
    <div className="agent-run" data-agent-state={run.state}>
      {status ? <p>{run.words}</p> : null}
      {run.again === undefined ? null : <Again again={run.again} />}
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
