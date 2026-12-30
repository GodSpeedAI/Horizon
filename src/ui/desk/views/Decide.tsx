/** @jsxImportSource react */
/** Needs You (design 5.1): "What needs me?" Notices wait at the top, then decision cards oldest first, then the ones put aside. */
import { useEffect, useState, type ReactNode } from "react";
import { DecisionCard } from "../DecisionCard.tsx";
import { NextDecision } from "../NextDecision.tsx";
import { VIEWS, type DecisionCardData } from "../model.ts";
import { NEEDS, needsShown, type NeedGroup, type NeedKind } from "../organization/needs.ts";
import { goTo, usePlace } from "../organization/place.ts";
import type { ViewProps } from "./Today.tsx";
import { Words } from "../Words.tsx";

export interface DecideViewProps extends ViewProps {
  readonly confirm: () => void;
  readonly release: (cardId: string) => void;
  readonly nowMs?: number;
}

/** With this many it is worth sorting them by kind and searching. */
const SORT_FROM = 7;
const LABEL = VIEWS.find((v) => v.id === "decide")!.label;
/** One sentence for all that waits, in the words of the kinds, so a person knows what is ahead before reading a card. */
function ahead(groups: readonly NeedGroup<DecisionCardData>[], cards: number): string {
  const kinds = new Map<NeedKind, number>();
  for (const { lead, rest } of groups) if (lead.organization) kinds.set(lead.organization.need, (kinds.get(lead.organization.need) ?? 0) + 1 + rest.length);
  const said = [...kinds].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${n === 1 ? NEEDS[k].many.replace(/^are proposed changes$/, "is a proposed change").replace(/^are risks$/, "is a risk").replace(/^are /, "is ").replace(/^need /, "needs ") : NEEDS[k].many}`);
  return `${cards === 1 ? "One thing waits" : `${cards} things wait`} for you, oldest first${said.length > 1 ? `: ${said.join(", ")}` : ""}. Nothing is done until you have seen what it does.`;
}

export function Decide({ ui, data, dispatch, confirm, release, nowMs }: DecideViewProps): ReactNode {
  const place = usePlace(), all = data === null ? [] : needsShown(data.decide.cards), groups = data === null ? [] : needsShown(data.decide.cards, place);
  const presenting = data?.status.presenting === true;
  const [answeredLog, setAnsweredLog] = useState<readonly { readonly id: string; readonly message: string; readonly at: string }[]>([]);
  const wanted = place.card;
  useEffect(() => {
    if (presenting) setAnsweredLog([]);
  }, [presenting]);
  useEffect(() => {
    if (presenting || !ui.decideNote?.ok || !ui.decideNote.message) return;
    if (ui.decideNote.choice === "hold" || ui.decideNote.choice === "release") return;
    const message = ui.decideNote.message;
    const id = ui.decideNote.eventId !== undefined ? `ev:${ui.decideNote.eventId}` : `msg:${message}`;
    setAnsweredLog((prev) => (prev.some((entry) => entry.id === id) ? prev : [{ id, message, at: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) }, ...prev].slice(0, 20)));
  }, [presenting, ui.decideNote?.ok, ui.decideNote?.message, ui.decideNote?.choice, ui.decideNote?.eventId]);
  // Back from the work behind a card, or sent here for one: that card is marked and in sight.
  useEffect(() => {
    if (wanted === null || data === null) return;
    const at = groups.findIndex((g) => g.lead.id === wanted || g.rest.some((c) => c.id === wanted));
    // What the person had narrowed to can leave out the card they were sent to: then everything is shown again.
    if (at < 0 && (place.needFind !== "" || place.needOnly !== null) && all.some((g) => g.lead.id === wanted || g.rest.some((c) => c.id === wanted))) { goTo({ needFind: "", needOnly: null }); return; }
    if (at >= place.needUpTo) goTo({ needUpTo: at + 1 });
    requestAnimationFrame(() => goTo({ card: null }));
    if (at < 0) return;
    dispatch({ type: "cursor", delta: at - ui.cursor, length: groups.length });
    requestAnimationFrame(() => document.querySelector(`[data-card-id="${CSS.escape(groups[at]!.lead.id)}"]`)?.scrollIntoView({ block: "nearest" }));
  }, [wanted, data === null, place.needFind, place.needOnly]); // eslint-disable-line
  if (data === null) {
    return (
      <section aria-labelledby="decide-h" className="view" data-view-id="decide">
        <h1 id="decide-h" tabIndex={-1}>{LABEL}</h1>
        <p role="status">Still loading.</p>
      </section>
    );
  }
  const now = nowMs ?? Date.now();
  const cards = data.decide.cards.filter((c) => c.held === null).length;
  const held = data.decide.cards.filter((c) => c.held !== null);
  // Exactly one card is highlighted: the one the keyboard cursor is on.
  const current = Math.min(ui.cursor, Math.max(0, groups.length - 1));
  const upTo = Math.max(place.needUpTo, current + 1), looking = place.needFind.trim() !== "" || place.needOnly !== null;
  const kinds = all.length > SORT_FROM ? [...all.reduce((m, g) => { const k = g.lead.organization?.need; return k ? m.set(k, (m.get(k) ?? 0) + 1) : m; }, new Map<NeedKind, number>())].sort((a, b) => b[1] - a[1]) : [];
  const draw = (card: DecisionCardData, position: number, highlighted: boolean): ReactNode => <DecisionCard key={card.id} card={card} position={position} total={groups.length} highlighted={highlighted} nowMs={now} ui={ui} dispatch={dispatch} confirm={confirm} release={release} />;
  return (
    <section aria-labelledby="decide-h" className="view" data-view-id="decide">
      <h1 id="decide-h" tabIndex={-1}>{LABEL}</h1>
      {cards > 0 && <p className="muted" data-ahead>{ahead(all, cards)}</p>}
      {!presenting && ui.decideNote !== null ? (
        <p role="status" className={ui.decideNote.ok ? "notice" : "error"} data-decide-note>
          <Words text={ui.decideNote.message} />
        </p>
      ) : null}
      {!presenting && answeredLog.length > 0 ? (
        <section aria-label="Answered in this session" data-answered-recap>
          <h2>Answered in this session ({answeredLog.length})</h2>
          <ul>
            {answeredLog.map((entry) => (
              <li key={entry.id}>
                <Words text={entry.message} /> <span className="muted">({entry.at})</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {data.decide.notices.length > 0 ? (
        <div className="notices" role="region" aria-label="Notices">
          <h2>Notices</h2>
          <ul>
            {data.decide.notices.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {kinds.length > 0 || looking ? (
        <div className="need-tools" role="search">
          <input type="search" aria-label="Find among what needs you" placeholder="Find by team or words" value={place.needFind} onChange={(e) => goTo({ needFind: e.target.value, needUpTo: 20 })} />
          {kinds.length > 1 && <div role="group" aria-label="Only one kind">{kinds.map(([k, n]) => <button key={k} type="button" aria-pressed={place.needOnly === k} onClick={() => goTo({ needOnly: place.needOnly === k ? null : k, needUpTo: 20 })}>{NEEDS[k].word} <span>{n}</span></button>)}</div>}
        </div>
      ) : null}
      {groups.length === 0 ? (
        <p className="empty" data-empty>
          {looking
            ? <>Nothing that waits matches this. <button type="button" onClick={() => goTo({ needFind: "", needOnly: null })}>Show all</button></>
            : data.decide.unasked
            ? "Nothing else is listed here, but your organization could not be asked, so something may be waiting for you there. The notice above says why."
            : "Nothing needs you right now. When an agent or a step asks for a decision, it waits here with a preview."}
        </p>
      ) : (
        <div className="cards" data-focus="list" tabIndex={0} aria-label={`${groups.length} decisions waiting`}>
          {groups.slice(0, upTo).map(({ lead, rest }, index) => rest.length === 0 ? draw(lead, index + 1, index === current) : (
            <div key={lead.id} className="need-joined">
              {draw(lead, index + 1, index === current)}
              <Rest cards={rest} draw={(c) => draw(c, 0, false)} />
            </div>
          ))}
          {groups.length > upTo && <p className="row"><button type="button" onClick={() => goTo({ needUpTo: upTo + 20 })}>Show {Math.min(20, groups.length - upTo)} more of {groups.length - upTo}</button></p>}
        </div>
      )}
      <NextDecision next={ui.next} />
      {held.length > 0 ? (
        <div className="held">
          <h2>On hold ({held.length})</h2>
          {held.map((card) => (
            <DecisionCard key={card.id} card={card} position={0} total={0} highlighted={false} nowMs={now} ui={ui} dispatch={dispatch} confirm={confirm} release={release} />
          ))}
        </div>
      ) : null}
      {(data.decide.decided ?? []).length > 0 ? (
        <div className="decided" data-decided>
          <h2>Already decided ({data.decide.decided!.length})</h2>
          <ul>
            {data.decide.decided!.map((line, index) => (
              <li key={`${index}:${line}`}>
                <Words text={line} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

/** The others that ask the same thing about the same responsibility. Each keeps its own answer, because each is its own case. */
function Rest({ cards, draw }: { readonly cards: readonly DecisionCardData[]; readonly draw: (card: DecisionCardData) => ReactNode }): ReactNode {
  const wanted = usePlace().card, at = cards.findIndex((c) => c.id === wanted);
  const [open, setOpen] = useState(at >= 0), [upTo, setUpTo] = useState(Math.max(20, at + 1));
  // The one asked for is brought into sight, also when it is further down than the list goes.
  useEffect(() => { if (at < 0) return; setOpen(true); setUpTo((n) => Math.max(n, at + 1)); requestAnimationFrame(() => document.querySelector(`[data-card-id="${CSS.escape(wanted!)}"]`)?.scrollIntoView({ block: "nearest" })); }, [at]); // eslint-disable-line
  return <details className="need-rest" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}><summary>{cards.length} more like this from the same responsibility</summary>{open && cards.slice(0, upTo).map(draw)}{open && cards.length > upTo && <p><button type="button" onClick={() => setUpTo(upTo + 20)}>Show more ({cards.length - upTo} left)</button></p>}</details>;
}
