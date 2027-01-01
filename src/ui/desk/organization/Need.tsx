/** @jsxImportSource react */
/**
 * One matter that waits for a person. The first look says what happened, what is asked and what happens if nobody answers. Who
 * asks, why this person, what hangs on it, where each choice leads and the work behind it are one step away.
 */
import type { ReactNode } from "react";
import type { Action } from "../attention.ts";
import { ageWords, type DecisionCardData, type OrganizationMatter } from "../model.ts";
import { NEEDS } from "./needs.ts";
import { goTo } from "./place.ts";
import { Proposal } from "./Terms.tsx";
import { BothWays } from "./WhatIf.tsx";
import { readable } from "./words.ts";

/** What something rests on when it was not seen: said in words, never by colour alone. */
export const STANDING: Readonly<Record<string, string>> = {
  observed: "Observed on record",
  declared: "Said by a team, not seen",
  inferred: "Worked out, not seen",
  hypothetical: "Not real: this is what would happen",
  unknown: "Not said how this is known",
};

export function NeedFlag({ matter, position, total, highlighted, at, nowMs }: { readonly matter: OrganizationMatter; readonly position: number; readonly total: number; readonly highlighted: boolean; readonly at: string | null; readonly nowMs: number }): ReactNode {
  return (
    <p className="card-flag">
      <strong data-need={matter.need}>{NEEDS[matter.need].word}</strong> · {matter.institution}{matter.standing ? <> · <span data-standing={matter.standing}>{STANDING[matter.standing]}</span></> : null} · <span data-age>{ageWords(at, nowMs)}</span>
      {total > 1 && position > 0 ? <span className="need-place" data-position aria-label={`${highlighted ? "Marked, " : ""}${position} of ${total}`}>{position} of {total}</span> : null}
    </p>
  );
}

export function NeedBody({ card, matter, highlighted, dispatch }: { readonly card: DecisionCardData; readonly matter: OrganizationMatter; readonly highlighted: boolean; readonly dispatch: (action: Action) => void }): ReactNode {
  const open = (choice: "accept" | "reject" | "hold" | `option:${string}`): void => dispatch({ type: "preview-open", cardId: card.id, choice });
  const toWork = (): void => { goTo({ institution: matter.place.institution, team: null, part: "work", duty: matter.place.duty, case: matter.place.case, from: "decide", card: card.id }); dispatch({ type: "view", view: "organization" }); };
  const facts: readonly (readonly [string, string | null])[] = [["Asked by", matter.asks], ["Why you", matter.why], ["What hangs on it", matter.stake]];
  return (
    <>
      <p className="need-happened">{matter.happened}</p>
      {matter.alike > 0 && <p data-alike>{matter.alike} more just like it. One answer settles all {matter.alike + 1}.</p>}
      {matter.recommend && <p data-recommend><b>Recommended: {matter.recommend.label}.</b> {matter.recommend.because.replace(/\.$/, "")}.</p>}
      {matter.if_nothing && <p className="need-nothing" data-if-nothing>If you do nothing: {matter.if_nothing[0]!.toLowerCase() + matter.if_nothing.slice(1).replace(/\.$/, "")}.</p>}
      {card.blocked && <p className="muted" data-blocked>{card.blocked}</p>}
      <div className="row choices">
        {!card.blocked && matter.choices.map((c, n) => {
          const id = n === 0 ? "accept" : n === 1 ? "reject" : (`option:${c.id}` as const);
          return <button key={c.id} type="button" data-choice={id} data-answer={c.id} {...(n < 2 ? { "aria-keyshortcuts": n === 0 ? "A" : "R" } : {})} title={`${c.then}. Shown to you once more before it is done.`} className={highlighted && matter.recommend?.label === c.label ? "primary" : undefined} onClick={() => open(id)}>{c.label}</button>;
        })}
        <button type="button" className="quiet" data-choice="hold" aria-keyshortcuts="H" title="Nothing changes. It waits under On hold until you bring it back." onClick={() => open("hold")}>Put it aside</button>
      </div>
      <details className="need-more"><summary>Why, and what it rests on</summary>
        <dl className="org-promise">{facts.map(([name, words]) => words && <div key={name}><dt>{name}</dt><dd>{words}</dd></div>)}
          <div><dt>Where each choice leads</dt><dd><ul>{matter.choices.map((c) => <li key={c.id}><strong>{c.label}</strong>: {c.then}</li>)}</ul></dd></div></dl>
        {matter.between && <BothWays between={matter.between} />}
        {matter.change && <Proposal change={matter.change} />}
        {matter.evidence.length > 0 && <h3>The work behind it</h3>}
        {matter.evidence.map((e) => (
          <details key={e.step} data-evidence>
            <summary>{readable(e.step)}: {e.by}{e.verdict === null ? "" : e.verdict === "holds" ? ", says it holds up" : ", says it does not hold up"}</summary>
            {e.output ? <pre>{e.output}</pre> : <p className="muted">Nothing was written down.</p>}
            {e.assignmentId === null ? null : <a href={`/workbench/#trajectories/${encodeURIComponent(e.assignmentId.includes(":") ? e.assignmentId : `assignment:${e.assignmentId}`)}`} target="_blank" rel="noreferrer">Everything it did, in Workbench</a>}
          </details>
        ))}
      </details>
      {matter.place.institution && <p className="need-more"><button type="button" className="link" data-to-work onClick={toWork}>{matter.place.case ? "See the case" : matter.place.duty ? "See the responsibility" : "See the team"}</button></p>}
    </>
  );
}
