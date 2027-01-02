/** @jsxImportSource react */
/** What a person wants, in their own words, and what it leads to: a team, a promise to keep up, or something shown at once. And teams on other machines. */
import { STANDING } from "./Need.tsx";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { CellsView } from "../../../capabilities/organization-cells.ts";
import type { DirectionPlan, PlanPart, Shown } from "../../../capabilities/organization-direction.ts";
import type { DecisionMade, OverviewView } from "../../../capabilities/organization-overview.ts";
import { askAgent, change, changeWork, startDuty, untilConfirmed, waitWords, waitsForCode } from "./client.ts";
import { carry, LAST } from "./Duties.tsx";
import { shownFor } from "./intentions.ts";
import { dutyWords, openTeam } from "./Overview.tsx";
import { lastLookedAt } from "./place.ts";
import { Promised, when } from "./Terms.tsx";
import { WhatIf } from "./WhatIf.tsx";
import { readable } from "./words.ts";

export type Say = (s: { tone: "ok" | "bad" | "wait"; words: string; stop?: () => void } | null) => void;
/** What waits for the person, in short, from the one place that lists it. */
export interface Waiting { readonly card: string; readonly title: string; readonly team: string; readonly kind: string; /** What happened, in a line. */ readonly about: string }
const together = <T,>(body: Record<string, unknown>) => change(body, "/together") as unknown as Promise<({ readonly ok: true } & T) | { readonly ok: false; readonly message: string }>;
const tone = (words: string): "wait" | "bad" => (waitsForCode(words) ? "wait" : "bad");
/** What a standing responsibility may use until the person says otherwise. */
const FIRST_LIMITS = { open: 1, perDay: 1, tokens: 200_000 }, FIRST_DAYS = 30;
const EXAMPLES = ["Tell me what needs my attention", "Keep our repositories healthy", "Show me what would happen if we changed a responsibility"] as const;

export function Machinery({ say }: { readonly say: Say }): ReactNode {
  const [cells, setCells] = useState<CellsView | null>(null), [lost, setLost] = useState("");
  const load = useCallback(async () => { const a = await together<{ cells: CellsView }>({ op: "cells" }); if (a.ok) { setCells(a.cells); setLost(a.cells.connected ? "" : a.cells.words); } else setLost(a.message); }, []);
  useEffect(() => { void load(); }, [load]);
  if (lost) return <p className="org-quiet">Teams on other machines could not be shown. <button type="button" onClick={() => void load()}>Try again</button></p>;
  return cells && (cells.teams.length > 0 || cells.hosts.length > 0) ? <Machines cells={cells} setCells={setCells} say={say} /> : null;
}

/** The words, the plan and what was done with it stay while the person looks at a team and comes back. */
interface Kept { readonly words: string; readonly plan: DirectionPlan | null; readonly shown: Shown | null; readonly done: Readonly<Record<number, { readonly words: string; readonly team: string; readonly duty?: string }>> }
let kept: Kept = { words: "", plan: null, shown: null, done: {} };
let arrived = false;
let bringing: ((words: string) => void) | null = null;
/** Words brought here that nothing was done with yet. */
export const broughtWords = (): string => (kept.plan === null && kept.shown === null ? kept.words : "");
/** Words typed somewhere else that are meant for a team. They are put in the box here; the person still says Go. */
export function bringWords(words: string): void { kept = { words, plan: null, shown: null, done: {} }; if (bringing) bringing(words); else arrived = true; }

export function Ask({ say, view, waiting, toNeeds, describe }: { readonly say: Say; readonly view: OverviewView | null; readonly waiting: readonly Waiting[]; readonly toNeeds: (card?: string) => void; /** Goes on to describing a team that does not exist yet. */ readonly describe: (words: string) => void }): ReactNode {
  const [now, setNow] = useState(kept), [busy, setBusy] = useState<"" | "drafting" | "starting">(""), [since, setSince] = useState(0), [bad, setBad] = useState(""), alive = useRef(true), turn = useRef(0);
  const put = (to: Partial<Kept>): void => setNow((was) => (kept = { ...was, ...to }));
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    const focus = (): void => document.getElementById("org-want-words")?.focus();
    const take = (): void => { turn.current++; setBusy(""); setBad(""); setNow(kept); setTimeout(focus, 0); };
    bringing = take;
    if (arrived) { arrived = false; focus(); }
    return () => { if (bringing === take) bringing = null; };
  }, []);
  useEffect(() => { if (busy !== "drafting") return; const at = Date.now(), timer = setInterval(() => setSince(Math.round((Date.now() - at) / 1000)), 1000); setSince(0); return () => clearInterval(timer); }, [busy]);
  const { words, plan, shown, done } = now, about = /\b(?:this|it)\b/i.test(words) ? lastLookedAt() : null, working = view?.teams.filter((t) => t.institution) ?? [];
  const stop = (): void => { turn.current++; setBusy(""); say(null); };
  const draft = async (): Promise<void> => {
    const mine = ++turn.current, still = (): boolean => alive.current && mine === turn.current, direction = words.trim();
    setBusy("drafting"); setBad(""); say(null); put({ plan: null, shown: null, done: {} });
    const asked = await together<{ words: string }>({ op: "ask", direction, ...(about ? { about: about.words.slice(0, 600) } : {}) }), got = asked.ok ? await askAgent(asked.words, still) : asked;
    const read = got.ok ? await together<{ plan: DirectionPlan }>({ op: "read", direction, answer: got.answer }) : got;
    if (!still()) return;
    setBusy("");
    if (!read.ok) setBad(read.message); else if (read.plan.show) put({ shown: read.plan.show }); else put({ plan: read.plan });
  };
  const go = (e: FormEvent): void => { e.preventDefault(); if (!words.trim() || busy) return; const at = shownFor(words); if (at) { setBad(""); say(null); put({ shown: at, plan: null, done: {} }); } else void draft(); };
  const terms = (p: PlanPart): Record<string, unknown> => ({ title: p.title, direction: p.text, serves: p.serves, owner: p.owner, watches: [{ kind: "calendar", recurrence: { ...(typeof p.weekday === "number" ? { kind: "weekly", weekdays: [p.weekday] } : { kind: "daily" }), time: p.daily_at ?? "09:00", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone } }], done_when: p.done_when, limits: FIRST_LIMITS, claims: [], priority: 5, ends: new Date(Date.now() + FIRST_DAYS * 86_400_000).toISOString(), workspace: folder, start_now: false });
  const { folder, problem: folderProblem, retry: readFolder } = useFolder(plan?.parts.find((p) => p.kind === "duty")?.organization ?? null);
  const start = async (p: PlanPart, n: number): Promise<void> => {
    const mine = ++turn.current, still = (): boolean => alive.current && mine === turn.current, at = { id: p.organization, institution: p.institution };
    setBusy("starting"); say(null);
    if (p.kind === "case") {
      const a = await changeWork({ op: "open", ...at, text: p.text, facts: {}, done_when: p.done_when });
      // Another request took this one's place on the page. The case was still given, and that is said.
      if (!still()) { if (alive.current && a.ok) say({ tone: "ok", words: `Given to ${p.team}.` }); return; }
      setBusy("");
      if (!a.ok) say({ tone: tone(a.message), words: a.message }); else put({ done: { ...done, [n]: { words: `Given to ${p.team}.`, team: p.organization } } });
      return;
    }
    const got = await startDuty(at, terms(p), (words) => say({ tone: "wait", words, stop }), still);
    if (!still()) return;
    setBusy("");
    say(got.state === "refused" ? { tone: "bad", words: got.message } : null);
    if (got.state !== "refused") put({ done: { ...done, [n]: { words: got.state === "started" ? `${p.team} looks after this now.` : got.message, team: p.organization, ...(got.duty ? { duty: got.duty } : {}) } } });
  };
  const seeDone = (d: { readonly team: string; readonly duty?: string }): void => openTeam({ id: d.team, state: "working" }, d.duty ? { duty: d.duty } : {});
  return (
    <section className="org-ask" aria-label="Ask for something">
      <form onSubmit={go}>
        <label htmlFor="org-want-words">What do you want to happen?</label>
        <textarea id="org-want-words" rows={2} maxLength={4000} value={words} placeholder="Say it in your own words" onChange={(e) => put({ words: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) go(e); }} />
        <p className="org-actions"><button type="submit" className="primary" disabled={busy !== "" || !words.trim()}>Go</button>
          {!words.trim() && EXAMPLES.map((x) => <button key={x} type="button" className="quiet" onClick={() => { put({ words: x, shown: null, plan: null, done: {} }); document.getElementById("org-want-words")?.focus(); }}>{x}</button>)}
          {about && <small className="org-quiet">“This” is {about.title}.</small>}</p>
      </form>
      {busy === "drafting" && <p role="status" className="org-waiting">An AI worker is finding which team fits. It can take a minute{since >= 5 ? ` (${since} seconds so far)` : ""}. <button type="button" onClick={stop}>Stop</button></p>}
      {bad && <div role="alert" className="org-lost"><p>{bad}</p><p className="org-actions"><button type="button" onClick={() => void draft()}>Try again</button>{working.slice(0, 3).map((t) => <button key={t.id} type="button" onClick={() => { carry(t.id, words); openTeam(t); }}>Write it down for {t.title}</button>)}</p></div>}
      {shown && <div className="org-shown"><Answered shown={shown} words={words} view={view} waiting={waiting} toNeeds={toNeeds} describe={describe} />
        <p><button type="button" className="link" onClick={() => void draft()}>{shown === "commitments" ? "Have a team keep watch over it instead" : "Not what you meant? Ask which team could do something about it"}</button></p></div>}
      {plan && <div className="org-shown">
        {plan.parts.length === 0 && <p>None of your teams fits this.</p>}
        {folderProblem && <p role="alert">{folderProblem} <button type="button" onClick={readFolder}>Try again</button></p>}
        <ul className="org-plan">{plan.parts.map((p, n) => <li key={n}>
          <h3>{p.title}</h3><p className="org-quiet">{p.kind === "case" ? "One piece of work" : "Something to keep up"} for {p.team}{p.because ? `. Why this team: ${p.because.replace(/\.$/, "")}` : ""}.</p>
          {p.kind === "case" ? <><p>{p.text}</p><p className="org-quiet">Done when: {p.done_when.join("; ")}</p></>
            : <Promised teamName={() => "another team"} terms={{ direction: p.text, watches: [{ kind: "calendar", recurrence: typeof p.weekday === "number" ? { kind: "weekly", time: p.daily_at ?? "09:00", timezone: "", weekdays: [p.weekday] } : { kind: "daily", time: p.daily_at ?? "09:00", timezone: "" } }], doneWhen: p.done_when, owner: p.owner!, serves: p.serves!, limits: FIRST_LIMITS, expiresAt: new Date(Date.now() + FIRST_DAYS * 86_400_000).toISOString() }} />}
          <p className="org-actions">{done[n] ? <><span role="status">{done[n]!.words}</span> <button type="button" onClick={() => seeDone(done[n]!)}>See it</button></> : <button type="button" disabled={busy !== "" || (p.kind === "duty" && !folder)} onClick={() => void start(p, n)}>{p.kind === "case" ? "Give it to them" : "Start it"}</button>}</p></li>)}</ul>
        {plan.nobody.length > 0 && <><h3>No team can do this</h3><ul>{plan.nobody.map((w) => <li key={w}>{w}</li>)}</ul><p className="org-actions"><button type="button" onClick={() => describe(words)}>Describe a team for it</button></p></>}
        {plan.dropped.length > 0 && <details><summary>{plan.dropped.length} left out of the draft</summary><ul>{plan.dropped.map((w) => <li key={w}>{w}</li>)}</ul></details>}
        <p className="org-quiet">An AI worker drafted this. Nothing starts until you press a button. <button type="button" className="link" onClick={() => put({ plan: null, done: {} })}>Clear it</button></p>
      </div>}
    </section>
  );
}
/** The folder a team's work is done in, read from the team when there is something to start. A failed read says so. */
function useFolder(organization: string | null): { readonly folder: string; readonly problem: string; readonly retry: () => void } {
  const [read, setRead] = useState({ folder: "", problem: "" }), [again, setAgain] = useState(0);
  useEffect(() => {
    if (!organization) return;
    let here = true; setRead({ folder: "", problem: "" });
    void fetch(`/desk/organization/work?id=${encodeURIComponent(organization)}`, { cache: "no-store" }).then((r) => r.json() as Promise<{ ok?: boolean; message?: string; folders?: readonly { id: string }[] }>)
      .then((w) => { if (!here) return; const folder = w.folders?.[0]?.id ?? ""; setRead({ folder, problem: w.ok === false ? w.message || "The folder could not be read." : folder ? "" : "Open a folder in Workbench first; the cases are worked in it." }); })
      .catch(() => { if (here) setRead({ folder: "", problem: "The folder could not be read." }); });
    return () => { here = false; };
  }, [organization, again]);
  return { ...read, retry: () => setAgain((n) => n + 1) };
}

function Answered({ shown, words, view, waiting, toNeeds, describe }: { readonly shown: Shown; readonly words: string; readonly view: OverviewView | null; readonly waiting: readonly Waiting[]; readonly toNeeds: (card?: string) => void; readonly describe: (words: string) => void }): ReactNode {
  const duties = useMemo(() => (view?.teams ?? []).flatMap((t) => t.duties.filter((d) => d.status !== "proposed").map((d) => ({ t, d }))).sort((a, b) => b.d.needs - a.d.needs || Number(b.d.state === "held" || b.d.state === "paused") - Number(a.d.state === "held" || a.d.state === "paused")), [view]);
  if (shown === "new-team") return <><h3>A team that does not exist yet</h3><p>Describe who is in it and what they do, or bring the document that says so. You approve it before it does anything.</p><p className="org-actions"><button type="button" className="primary" onClick={() => describe(words)}>Describe the team</button></p></>;
  if (shown === "needs-me") return waiting.length === 0 ? <><h3>{view?.connected === false ? "It cannot be told just now" : "Nothing needs you right now"}</h3>{view?.connected === false && <p>{view.words}</p>}</>
    : <><h3>{waiting.length === 1 ? "One thing waits for you" : `${waiting.length} things wait for you`}</h3><ul className="org-plain">{waiting.slice(0, 4).map((w) => <li key={w.card}><button type="button" className="link" onClick={() => toNeeds(w.card)}>{w.title}</button> <small>{w.kind}{w.team ? `, ${w.team}` : ""}{w.about ? `. ${w.about.length > 110 ? `${w.about.slice(0, 108).replace(/\s+\S*$/, "")}…` : w.about}` : ""}</small></li>)}</ul><p className="org-actions"><button type="button" className="primary" onClick={() => toNeeds()}>Open Needs You</button></p></>;
  if (shown === "why") return <Decisions view={view} />;
  if (duties.length === 0) return <p>{view?.connected === false ? view.words : "No team has a standing responsibility yet."}</p>;
  if (shown === "commitments") return <><h3>{duties.length === 1 ? "One standing responsibility" : `${duties.length.toLocaleString()} standing responsibilities`}</h3><ul className="org-plain">{duties.slice(0, 8).map(({ t, d }) => <li key={d.id}><button type="button" className="link" onClick={() => openTeam(t, { duty: d.id })}>{d.title}</button> <small>{t.title}, {dutyWords(d)}{d.last ? `. Last case ${LAST[d.last.status]}begun ${when(d.last.at)}` : ""}</small></li>)}</ul>{duties.length > 8 && <p className="org-quiet">The other {(duties.length - 8).toLocaleString()} are with their teams below.</p>}</>;
  return <IfOne duties={duties.filter(({ d }) => d.status === "active" || d.status === "paused").map(({ t, d }) => ({ id: d.id, title: d.title, team: t, paused: d.status === "paused" }))} />;
}
function IfOne({ duties }: { readonly duties: readonly { readonly id: string; readonly title: string; readonly team: { readonly id: string; readonly state: "working" } | OverviewView["teams"][number]; readonly paused: boolean }[] }): ReactNode {
  const [id, choose] = useState(() => (duties.some((d) => d.id === lastLookedAt()?.duty) ? lastLookedAt()!.duty : duties[0]?.id ?? "")), one = duties.find((d) => d.id === id);
  if (!one) return <p>No responsibility is at work, so there is nothing to try.</p>;
  return <><h3>What would happen if this changed?</h3>{duties.length > 1 ? <label className="org-copies">Responsibility<select value={id} onChange={(e) => choose(e.target.value)}>{duties.slice(0, 200).map((d) => <option key={d.id} value={d.id}>{`${d.title} (${"title" in d.team ? d.team.title : ""})`}</option>)}</select></label> : <p>{one.title}</p>}<WhatIf key={id} duty={{ id, perDay: 5, paused: one.paused }} rivals={[]} /></>;
}
function Decisions({ view }: { readonly view: OverviewView | null }): ReactNode {
  const [found, setFound] = useState<{ readonly decisions: readonly DecisionMade[]; readonly looked: number; readonly teams: number } | null>(null), [bad, setBad] = useState("");
  const load = useCallback(async () => { setBad(""); const a = await together<{ decisions: readonly DecisionMade[]; looked: number; teams: number }>({ op: "decisions" }); if (a.ok) setFound(a); else setBad(a.message); }, []);
  useEffect(() => { void load(); }, [load]);
  if (bad) return <p>{bad} <button type="button" onClick={() => void load()}>Try again</button></p>;
  if (!found) return <p className="org-waiting" role="status">Looking up who decided what…</p>;
  if (found.decisions.length === 0) return <p>No person has decided anything in your teams yet.</p>;
  return <><h3>Decided lately</h3><ul className="org-plain">{found.decisions.map((d) => { const team = view?.teams.find((t) => t.institution === d.institution), known = Object.entries(d.facts).map(([k, v]) => `${k.replace(/_/g, " ")} ${v}`).join(", "); return <li key={`${d.case}/${d.step}`}><b>{d.said}</b>, said {d.by} {when(d.at)}, about “{readable(d.step)}” for {d.team}. {d.standing !== "observed" && <b data-standing={d.standing}>{STANDING[d.standing]}. </b>}{d.note ? `Their reason: ${d.note.replace(/\.$/, "")}.` : "No reason was written down."} {known && <small>Known then: {known}. </small>}{team && <button type="button" className="link" onClick={() => openTeam(team, { case: d.case })}>See the case</button>}</li>; })}</ul>{found.teams > found.looked && <p className="org-quiet">From the {found.looked} teams that worked last, of {found.teams.toLocaleString()}.</p>}</>;
}

function Machines({ cells, setCells, say }: { readonly cells: CellsView; readonly setCells: (c: CellsView) => void; readonly say: Say }): ReactNode {
  const box = useRef<HTMLDetailsElement>(null), [busy, setBusy] = useState(false), [code, setCode] = useState(""), [shown, show] = useState<"invite" | "join" | null>(null);
  const [v, set] = useState({ team: cells.teams[0]?.id ?? "", name: "", url: "", folder: cells.folders[0]?.id ?? "", open: 1, per_day: 5, days: 30, code: "", mine: "" });
  const send = async (body: Record<string, unknown>, words: string): Promise<void> => {
    setBusy(true); say(null);
    const send = () => together<{ cells: CellsView; code?: string }>(body), first = await send();
    if (!first.ok && waitsForCode(first.message)) say({ tone: "wait", words: waitWords(first.message) });
    const a = !first.ok && waitsForCode(first.message) ? ((await untilConfirmed(send, () => document.contains(box.current))) ?? first) : first;
    setBusy(false);
    if (!a.ok) { say({ tone: tone(a.message), words: a.message }); return; }
    setCells(a.cells); setCode(a.code ?? ""); say({ tone: "ok", words }); if (!a.code) show(null);
  };
  const title = (id: string): string => cells.teams.find((t) => t.id === id)?.title ?? "a team that has stopped", until = (at: string): string => `until ${at.slice(0, 10)}`;
  const guests = cells.guests.filter((g) => g.status !== "withdrawn"), hosts = cells.hosts.filter((h) => h.status !== "withdrawn");
  return (
    <details ref={box} className="org-machines" open={shown !== null || undefined}>
      <summary>Teams on other machines{guests.length + hosts.length > 0 ? ` (${guests.length + hosts.length})` : ""}</summary>
      {hosts.length > 0 && <><h3>You can give work to</h3><ul className="org-plain">{hosts.map((h) => <li key={h.cellId}><b>{h.institution}</b> at {h.name} <span className="org-quiet" data-standing={h.standing}>({STANDING[h.standing]!.toLowerCase()})</span>, {h.status === "active" ? until(h.expiresAt) : h.status} <button type="button" disabled={busy} onClick={() => void send({ op: "withdraw", cell: h.cellId }, "You no longer give work there.")}>Stop using it</button></li>)}</ul></>}
      {guests.length > 0 && <><h3>Can give work to you</h3><ul className="org-plain">{guests.map((g) => <li key={g.id}><b>{g.name}</b> may ask {title(g.institutionId)}: {g.limits.open} at a time, {g.limits.perDay} a day, {g.status === "active" ? until(g.expiresAt) : g.status}. {g.openedToday} today <span className="org-quiet" data-standing={g.standing}>(the permission: {STANDING[g.standing]!.toLowerCase()}; </span><span className="org-quiet" data-standing={g.openedStanding}>the count: {STANDING[g.openedStanding]!.toLowerCase()})</span>. <button type="button" disabled={busy} onClick={() => void send({ op: "withdraw", cell: g.id }, `${g.name} can no longer ask, and what it had running here was stopped.`)}>Take this back</button></li>)}</ul></>}
      <p className="org-actions">{cells.teams.length > 0 && <button type="button" aria-expanded={shown === "invite"} onClick={() => { show(shown === "invite" ? null : "invite"); setCode(""); }}>Let another machine give you work</button>}<button type="button" aria-expanded={shown === "join"} onClick={() => show(shown === "join" ? null : "join")}>Use a code you were given</button></p>
      {shown === "invite" && (code ? <div className="org-approve"><h3>Give them this code</h3><textarea readOnly rows={4} aria-label="Invitation code" value={code} onFocus={(e) => e.currentTarget.select()} /><p>It works once. Send it to them privately.</p></div>
        : <form onSubmit={(e) => { e.preventDefault(); void send({ op: "invite", team: v.team, name: v.name, url: v.url, folder: v.folder, open: v.open, per_day: v.per_day, days: v.days }, "The invitation is ready."); }}>
          <label>Who is it for<input required maxLength={100} value={v.name} onChange={(e) => set({ ...v, name: e.target.value })} /></label>
          <label>They may ask<select value={v.team} onChange={(e) => set({ ...v, team: e.target.value })}>{cells.teams.map((t) => <option key={t.id} value={t.id}>{t.title} ({STANDING[t.standing]!.toLowerCase()})</option>)}</select></label>
          <label>Where they reach this machine<input required type="url" maxLength={300} placeholder="https://this-machine.your-tailnet.ts.net" value={v.url} onChange={(e) => set({ ...v, url: e.target.value })} /></label>
          <label>Work in<select value={v.folder} onChange={(e) => set({ ...v, folder: e.target.value })}>{cells.folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>
          <label>At a time<input type="number" min={1} max={20} value={v.open} onChange={(e) => set({ ...v, open: Number(e.target.value) })} /></label>
          <label>A day<input type="number" min={1} max={200} value={v.per_day} onChange={(e) => set({ ...v, per_day: Number(e.target.value) })} /></label>
          <label>For how many days<input type="number" min={1} max={365} value={v.days} onChange={(e) => set({ ...v, days: Number(e.target.value) })} /></label>
          <p className="org-actions"><button type="submit" className="primary" disabled={busy || !v.folder}>Make the code</button></p></form>)}
      {shown === "join" && <form onSubmit={(e) => { e.preventDefault(); void send({ op: "join", code: v.code.trim(), name: v.mine }, "Connected. You can now let that team hold a role."); }}>
        <label>The code<textarea required rows={4} maxLength={4000} value={v.code} onChange={(e) => set({ ...v, code: e.target.value })} /></label>
        <label>What they should call you<input required maxLength={100} value={v.mine} onChange={(e) => set({ ...v, mine: e.target.value })} /></label>
        <p className="org-actions"><button type="submit" className="primary" disabled={busy}>Connect</button></p></form>}
    </details>
  );
}
