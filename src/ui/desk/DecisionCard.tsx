/** @jsxImportSource react */
/**
 * One decision card (design 5.5). Only the card at the cursor is highlighted; the others wait as "2 of 3". It shows how long
 * it has waited, the safe choice first, and what each choice does is in the preview, never decided from the card itself.
 */
import { AgentRun } from "./AgentRun.tsx";
import type { ReactNode } from "react";
import type { Action, UiState } from "./attention.ts";
import { Preview } from "./Preview.tsx";
import { ageWords, type DecisionCardData } from "./model.ts";
import { NeedBody, NeedFlag } from "./organization/Need.tsx";

export interface CardProps {
  readonly card: DecisionCardData;
  readonly position: number;
  readonly total: number;
  readonly highlighted: boolean;
  readonly nowMs: number;
  readonly ui: UiState;
  readonly dispatch: (action: Action) => void;
  readonly confirm: () => void;
  readonly release: (cardId: string) => void;
}

/** A record keeps its exact time. A person reads the same moment in their own words. */
const plainTimes = (fact: string): string =>
  fact.replace(/\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d)/g, (iso) => { const at = new Date(iso); return Number.isNaN(+at) ? iso : at.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }); });

export function DecisionCard({ card, position, total, highlighted, nowMs, ui, dispatch, confirm, release }: CardProps): ReactNode {
  const open = ui.decision !== null && ui.decision.cardId === card.id ? ui.decision : null;
  const held = card.held !== null;
  // The other app answers on this computer only.
  const here = typeof location !== "undefined" && ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname);
  const humanStep = card.kind === "human_step";
  // A choice that is not available is not drawn. One line says why instead.
  const acceptOk = card.preview.accept !== null && card.blocked === null;
  const rejectOk = card.preview.reject !== null && card.blocked === null;
  const acceptLabel = humanStep && card.preview.accept ? card.preview.accept.button : "Accept";
  const rejectLabel = "Reject";
  const whyNot: string[] = [];
  if (!acceptOk) whyNot.push(card.blocked ?? "Accepting is not available here.");
  if (!rejectOk && !humanStep) whyNot.push(card.blocked ?? "Rejecting is not available here.");
  if (humanStep && acceptOk) whyNot.push("Only a person can do this step, so the choices are to mark it done or to hold it.");
  // What blocks the whole card is said once, above the choices.
  const reasons = whyNot.filter((x, i, all) => all.indexOf(x) === i && x !== card.blocked);
  return (
    <article className="decision-card" data-card-id={card.id} data-kind={card.kind} data-highlight={highlighted ? "true" : "false"} data-held={held ? "yes" : "no"} aria-labelledby={`${card.id}-h`} aria-current={highlighted ? "true" : undefined}>
      {card.organization !== undefined && !held ? <NeedFlag matter={card.organization} position={position} total={total} highlighted={highlighted} at={card.requested_at} nowMs={nowMs} /> : (
        <p className="card-flag">
          <strong>{held ? "ON HOLD" : highlighted ? "NEEDS YOU" : "Waiting"}</strong>
          {held ? null : (
            <>
              {" "}
              · <span data-position>{position} of {total}</span>
            </>
          )}{" "}
          · <span data-age>{ageWords(card.requested_at, nowMs)}</span>
        </p>
      )}
      <h2 id={`${card.id}-h`}>{card.title}</h2>
      {card.organization !== undefined && !held ? null : <ul className="facts">
        {card.facts.map((fact) => (
          <li key={fact}>{plainTimes(fact)}</li>
        ))}
      </ul>}
      {card.agent === undefined ? null : <AgentRun run={card.agent} />}
      {held ? (
        <p data-held-reason>
          Held: {card.held!.reason}{" "}
          <button type="button" onClick={() => release(card.id)}>
            Release the hold
          </button>
        </p>
      ) : card.organization !== undefined ? <NeedBody card={card} matter={card.organization} highlighted={highlighted} dispatch={dispatch} /> : (
        <>
          {card.blocked !== null ? (
            <p className="muted" data-blocked>
              {card.blocked}
            </p>
          ) : null}
          <div className="row choices">
            {card.elsewhere && here ? <a className="button-link" href={card.elsewhere.url}>Open {card.elsewhere.name}</a> : null}
            <button type="button" onClick={() => dispatch({ type: "preview-open", cardId: card.id, choice: "hold" })} data-choice="hold" title="Hold: nothing changes, the step keeps waiting.">
              Hold… (H)
            </button>
            {rejectOk ? (
              <button type="button" onClick={() => dispatch({ type: "preview-open", cardId: card.id, choice: "reject" })} data-choice="reject" title={`${rejectLabel}: opens the preview first.`}>
                {rejectLabel}… (R)
              </button>
            ) : null}
            {acceptOk ? (
              <button type="button" className={highlighted ? "primary" : undefined} onClick={() => dispatch({ type: "preview-open", cardId: card.id, choice: "accept" })} data-choice="accept" title={`${acceptLabel}: opens the preview first.`}>
                {acceptLabel}… (A)
              </button>
            ) : null}
          </div>
          {reasons.length > 0 ? <p className="muted" data-why-not>{reasons.join(" ")}</p> : null}
          <p className="muted">{`Holding changes nothing: the step keeps waiting until you release it.${acceptOk || rejectOk ? " Nothing else is decided until you confirm in the preview." : ""}`}</p>
        </>
      )}
      {open !== null ? (
        <Preview
          card={card}
          decision={open}
          onReason={(text) => dispatch({ type: "reason", text })}
          onConfirm={confirm}
          onCancel={() => dispatch({ type: "preview-close" })}
          onRefresh={() => dispatch({ type: "preview-open", cardId: card.id, choice: open.choice })}
        />
      ) : null}
    </article>
  );
}
