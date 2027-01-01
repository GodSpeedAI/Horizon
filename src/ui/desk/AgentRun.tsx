/** @jsxImportSource react */
/** What the agent given a step is doing, and what it says, marked as its own account. */
import { TAB_ID } from "./tab.ts";
import { personFetch } from "./client/person-fetch.ts";
import { useState, type ReactNode } from "react";

import type { AgentRunView } from "./agent-run.ts";

type Asked = { readonly words: string; readonly confirm?: string; readonly definition?: { readonly tools: string; readonly instructions: string } };

/** Answers that mean the person has still to prove it is theirs. The preview is unclaimed, so the same one is confirmed again. */
const STILL_ASKING = new Set(["awaiting_local_confirmation", "passkey_closed", "proof_refused"]);

/** What is offered after an answer. `confirmed` is the preview that was being confirmed, if any. */
export function afterAgain(
  body: { readonly ok?: boolean; readonly code?: string; readonly message?: string; readonly preview_id?: string; readonly definition?: { readonly tools: string; readonly instructions: string } },
  confirmed?: string,
): Asked {
  const confirm = body.preview_id ?? (body.code !== undefined && STILL_ASKING.has(body.code) ? confirmed : undefined);
  return { words: body.message ?? "That did not work.", ...(confirm === undefined ? {} : { confirm }), ...(body.definition?.instructions ? { definition: body.definition } : {}) };
}

/** Send again, or try again: the first press only says what would happen; the second does it. */
function Again({ again }: { readonly again: NonNullable<AgentRunView["again"]> }): ReactNode {
  const [asked, setAsked] = useState<Asked | null>(null);
  const [busy, setBusy] = useState(false);
  const call = async (confirm?: string): Promise<void> => {
    setBusy(true);
    try {
      const response = await personFetch("/desk/handoff/again", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ case_id: again.caseId, step_id: again.planItemId, tab: TAB_ID, ...(confirm === undefined ? {} : { preview_id: confirm }) }),
      });
      setAsked(afterAgain((await response.json()) as Parameters<typeof afterAgain>[0], confirm));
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
