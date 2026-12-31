/** @jsxImportSource react */
/**
 * Every team at once: how each is, what it looks after, what it waits for in others and what clashes. A few teams read as a
 * short list; many are grouped by how they are and found by typing. Each line leads to the work behind it.
 */
import { useDeferredValue, useMemo, type ReactNode } from "react";
import type { DutyGlance, OverviewView, TeamGlance, TeamState, Tie } from "../../../capabilities/organization-overview.ts";
import { STANDING } from "./Need.tsx";
import { goTo, placeNow, usePlace } from "./place.ts";
import { stateWords, type Tone } from "./Terms.tsx";

const STATES: Readonly<Record<TeamState, { readonly word: string; readonly one: string; readonly many: string; readonly tone: Tone }>> = {
  waiting: { word: "Waiting for you", one: "waits for you", many: "wait for you", tone: "wait" }, held: { word: "Held back", one: "is held back", many: "are held back", tone: "wait" }, paused: { word: "Paused", one: "is paused", many: "are paused", tone: "wait" },
  working: { word: "Working", one: "is working", many: "are working", tone: "good" }, asleep: { word: "Asleep", one: "is asleep", many: "are asleep", tone: "calm" }, idle: { word: "Nothing under way", one: "has nothing under way", many: "have nothing under way", tone: "calm" },
  ready: { word: "Not at work yet", one: "is approved but not at work", many: "are approved but not at work", tone: "calm" }, draft: { word: "Being worked out", one: "is being worked out", many: "are being worked out", tone: "calm" }, unknown: { word: "Not known just now", one: "cannot be seen just now", many: "cannot be seen just now", tone: "calm" },
};
const ORDER = Object.keys(STATES) as readonly TeamState[];
/** Up to so many are one plain list. */ const FEW = 12;
const PAGE = 30;
export const dutyWords = (d: DutyGlance): string => (d.needs > 0 ? "a case waits for you" : (() => { const w = stateWords({ state: d.state, next: d.next, wait: d.wait, paused: d.paused === null ? null : { words: d.paused } }); return w[0]!.toLowerCase() + w.slice(1); })());
export const openTeam = (t: Pick<TeamGlance, "id" | "state">, more: { readonly duty?: string; readonly case?: string } = {}): void => goTo({ team: t.id, institution: null, part: null, duty: more.duty ?? null, case: more.case ?? null, from: null });

interface Asked { readonly card: string; readonly title: string; /** The running institution it is about. */ readonly institution?: string | null }
interface Asks { readonly waiting?: readonly Asked[]; readonly toNeeds?: (card?: string) => void }

function Line({ t, waiting = [], toNeeds }: { readonly t: TeamGlance } & Asks): ReactNode {
  const s = STATES[t.state], urgent = t.duties.toSorted((a, b) => b.needs - a.needs), asked = waiting.filter((w) => w.institution && t.institutions.includes(w.institution));
  return (
    <li data-team={t.id} data-state={t.state} data-standing={t.standing}>
      <button type="button" className="org-open" onClick={() => openTeam(t)}><b>{t.title}</b> <span className="org-state" data-tone={s.tone}>{t.needs > 1 ? `${t.needs} things wait for you` : s.word}</span> <span className="org-quiet" data-standing={t.standing}>({(STANDING[t.standing] ?? t.standing).toLowerCase()})</span></button>
      {asked.length > 0 && toNeeds && <ul>{asked.slice(0, 2).map((w) => <li key={w.card}>Asks you: <button type="button" className="link" onClick={() => toNeeds(w.card)}>{w.title}</button></li>)}{asked.length > 2 && <li>and {asked.length - 2} more</li>}</ul>}
      {t.duties.length > 0 ? <ul>{urgent.slice(0, 2).map((d) => <li key={d.id} data-standing={d.standing}><button type="button" className="link" onClick={() => openTeam(t, { duty: d.id })}>{d.title}</button>, {dutyWords(d)} <span className="org-quiet">({(STANDING[d.standing] ?? d.standing).toLowerCase()})</span></li>)}{t.duties.length > 2 && <li>and {t.duties.length - 2} more</li>}</ul>
        : <small>{t.synthetic ? "Made-up example. " : ""}{t.about ? `${t.about.slice(0, 120).replace(/\s+\S*$/, "")}${t.about.length > 120 ? "…" : ""}` : ""}</small>}
    </li>
  );
}
function Some({ of, name, ...asks }: { readonly of: readonly TeamGlance[]; readonly name: string } & Asks): ReactNode {
  const upTo = usePlace().shown[name] ?? PAGE;
  return <><ul className="org-teams">{of.slice(0, upTo).map((t) => <Line key={t.id} t={t} {...asks} />)}</ul>{of.length > upTo && <p><button type="button" onClick={() => goTo({ shown: { ...placeNow().shown, [name]: upTo + PAGE } })}>Show {Math.min(PAGE, of.length - upTo)} more of {(of.length - upTo).toLocaleString()}</button></p>}</>;
}

interface TeamCache {
  readonly index: readonly (readonly [TeamGlance, string])[];
  readonly groups: readonly { readonly state: TeamState; readonly teams: readonly TeamGlance[] }[];
  readonly byInstitution: ReadonlyMap<string, TeamGlance>;
}
const teamCache = new WeakMap<readonly TeamGlance[], TeamCache>();
function cachedTeams(teams: readonly TeamGlance[]): TeamCache {
  const hit = teamCache.get(teams);
  if (hit) return hit;
  const built: TeamCache = {
    index: teams.map((t) => [t, `${t.title} ${t.about} ${t.duties.map((d) => d.title).join(" ")}`.toLowerCase()] as const),
    groups: ORDER.map((state) => ({ state, teams: teams.filter((t) => t.state === state) })).filter((g) => g.teams.length > 0),
    byInstitution: new Map(teams.flatMap((t) => t.institutions.map((i) => [i, t] as const))),
  };
  teamCache.set(teams, built);
  return built;
}

export function Teams({ view, ...asks }: { readonly view: OverviewView } & Asks): ReactNode {
  const place = usePlace(), words = useDeferredValue(place.find).trim().toLowerCase(), many = view.teams.length > FEW;
  const { index, groups } = useMemo(() => cachedTeams(view.teams), [view.teams]);
  const found = useMemo(() => (words ? index.filter(([, has]) => words.split(/\s+/).every((w) => has.includes(w))).map(([t]) => t) : view.teams), [index, words, view.teams]);
  const sum = groups.map((g) => `${g.teams.length.toLocaleString()} ${g.teams.length === 1 ? STATES[g.state].one : STATES[g.state].many}`);
  return (
    <section aria-labelledby="org-teams">
      <h2 id="org-teams">{view.teams.length === 1 ? "Your team" : `Your ${view.teams.length.toLocaleString()} teams`}</h2>
      {view.teams.length > 1 && <p className="org-quiet" data-sum>{sum.join(", ")}.</p>}
      {many && <input type="search" className="org-find" aria-label="Find a team or a responsibility" placeholder="Find a team or a responsibility" value={place.find} onChange={(e) => goTo({ find: e.target.value, shown: { ...place.shown, found: PAGE } })} />}
      {words ? <div role="status" className="org-quiet">{found.length === 0 ? <>No team matches “{place.find.trim()}”. <button type="button" onClick={() => goTo({ find: "" })}>Show all</button></> : `${found.length.toLocaleString()} ${found.length === 1 ? "matches" : "match"}`}</div> : null}
      {words ? <Some {...asks} of={found} name="found" /> : !many ? <Some {...asks} of={view.teams} name="all" /> : groups.map((g) => {
        const name = `group:${g.state}`, first = g.state === groups[0]!.state, open = place.shown[`open:${g.state}`] === undefined ? first : place.shown[`open:${g.state}`] === 1;
        return <details key={g.state} className="org-group" open={open} onToggle={(e) => { const now = e.currentTarget.open; if (now !== open) goTo({ shown: { ...placeNow().shown, [`open:${g.state}`]: now ? 1 : 0 } }); }}><summary><h3>{STATES[g.state].word}</h3> <span>{g.teams.length.toLocaleString()}</span></summary>{open && <Some {...asks} of={g.teams} name={name} />}</details>;
      })}
    </section>
  );
}

const TIED = 6;
/** How teams hang together, one plain sentence each. For one team only what touches it. */
export function Ties({ view, team, toNeeds }: { readonly view: OverviewView; readonly team?: string; readonly toNeeds: (card: string) => void }): ReactNode {
  const place = usePlace(), by = useMemo(() => cachedTeams(view.teams).byInstitution, [view.teams]);
  const mine = team === undefined ? null : new Set(view.teams.find((t) => t.id === team)?.institutions ?? []);
  const ties = view.ties.filter((t) => mine === null || mine.has(t.from) || mine.has(t.to)), clashes = view.clashes.filter((c) => mine === null || mine.has(c.institution)), all = place.shown.ties === 1, name = team === undefined ? "org-ties" : "org-team-ties";
  // The list is cut before it is narrowed to one team, so an empty one may only mean that team's ties were cut.
  const cut = view.tiesInAll > view.ties.length;
  if (ties.length === 0 && clashes.length === 0 && !(mine !== null && cut)) return null;
  const link = (institution: string, duty: string | null): ReactNode => { const t = by.get(institution); return !t ? "a team that is not here" : t.id === team ? "This team" : <button type="button" className="link" onClick={() => openTeam(t, duty ? { duty } : {})}>{t.title}</button>; };
  const said = (t: Tie): ReactNode => t.kind === "waits-for" ? <>{link(t.from, t.duty)} waits for {link(t.to, null)}: “{t.dutyTitle}” starts when a case there is {t.what}.</>
    : t.kind === "counts-on" ? <>{link(t.from, t.duty)} counts on {link(t.to, t.toDuty)}: “{t.dutyTitle}” needs {t.what.replace(/[-_.]/g, " ")}.</>
    : <>{link(t.from, t.duty)} and {link(t.to, t.toDuty)} use the same {t.what}{t.tight ? ", and there is not enough for everyone at once" : ""}.</>;
  return (
    <section aria-labelledby={name}>
      <h2 id={name}>{team === undefined ? "How they hang together" : "What it hangs together with"}</h2>
      <ul className="org-ties">
        {clashes.map((c) => <li key={c.item} data-clash><b>{c.title}</b> <span>{c.because}{c.standing && STANDING[c.standing] ? ` (${STANDING[c.standing]!.toLowerCase()})` : ""}</span> <button type="button" onClick={() => toNeeds(`organization:${c.item}`)}>Settle it in Needs You</button></li>)}
        {(all ? ties : ties.slice(0, TIED)).map((t, n) => <li key={`${t.kind}:${t.duty}:${t.to}:${t.what}:${n}`} data-tight={t.tight || undefined} data-standing={t.standing}>{said(t)} <span className="org-quiet">({(STANDING[t.standing] || t.standing).toLowerCase()})</span></li>)}
      </ul>
      {ties.length > TIED && !all && <p><button type="button" onClick={() => goTo({ shown: { ...place.shown, ties: 1 } })}>Show all {ties.length}</button></p>}
      {all && mine === null && cut && <p className="org-quiet">{view.tiesInAll - view.ties.length} more are not listed here.</p>}
      {mine !== null && cut && <p className="org-quiet">Not every tie between teams is listed, so this may not be all of them.</p>}
    </section>
  );
}
