/** @jsxImportSource react */
/**
 * Standing responsibilities of one working copy: what it looks after between cases, how each is doing, and the ways to change,
 * rest or end one. A person proposes and starts them; nothing here runs anything by itself.
 */
import { STANDING } from "./Need.tsx";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Duty, Resource, Terms, Watch, WorkingInstitution, WorkView } from "../../../capabilities/organization-work.ts";
import type { OrganizationView } from "./client.ts";
import { shortName, whenSaid } from "./intentions.ts";
import { goTo, look, usePlace } from "./place.ts";
import { DAYS, Promised, differences, shareUsed, stateWords, when, whyWords, type Tone } from "./Terms.tsx";
import { WhatIf } from "./WhatIf.tsx";
import { personName, readable } from "./words.ts";

type Model = NonNullable<OrganizationView["approved"]>["institution"];
export type Send = (body: Record<string, unknown>, done?: string) => Promise<boolean>;
/** Writes a responsibility down and starts it. True when nothing is left to do here. */
export type Start = (terms: Record<string, unknown>) => Promise<boolean>;

/** How one is doing, in a word a person can act on. Asleep is well: it means nothing has happened that it looks after. */
export function healthOf(d: Duty, owed = 0): { readonly tone: Tone; readonly words: string } {
  const last = d.episodes.toSorted((a, b) => b.at.localeCompare(a.at))[0];
  if (owed > 0) return { tone: "wait", words: owed === 1 ? "A case waits for you" : `${owed} cases wait for you` };
  if (d.state === "held" || d.state === "paused") return { tone: "wait", words: stateWords(d) };
  if (d.status === "active" && last?.status === "stopped") return { tone: "bad", words: "The last case did not go well" };
  return { tone: d.state === "working" ? "good" : "calm", words: stateWords(d) };
}
/** What was ended while this page is open, by working copy. Workbench lists no ended ones, and a person who ended one by mistake wants it back. */
const endedHere = new Map<string, readonly Duty[]>();
/** How a last case ended, for every list that says so. Each way has its own words, so that none is taken for another. */
export const LAST: Readonly<Record<Duty["episodes"][number]["status"], string>> = { open: "is open, ", settled: "went well, ", stopped: "stopped, ", supposed: "is not one that happened, " };
const lastWords = (d: Duty): string => {
  const last = d.episodes.toSorted((a, b) => b.at.localeCompare(a.at))[0];
  return !last ? "It has not started a case yet" : `Last case ${LAST[last.status]}begun ${when(last.at)}`;
};

export function Duties({ organization = "", work, open, model, busy, send, start, title = "" }: { readonly organization?: string; readonly work: WorkView; readonly open: WorkingInstitution; readonly model: Model; readonly busy: boolean; readonly send: Send; readonly start?: Start; readonly title?: string }): ReactNode {
  const [writing, write] = useState<{ readonly from: Duty | null; readonly replaces: boolean; readonly perDay?: number } | null>(() => (isCarried(organization) ? { from: null, replaces: false } : null)), id = open.institution.institutionId;
  if (work.duties === undefined) return null;
  if (work.duties === null) return <p className="org-quiet">Standing responsibilities could not be listed by Workbench.</p>;
  const listed = work.duties.filter((d) => d.institutionId === id), all = [...listed, ...(endedHere.get(id) ?? []).filter((e) => !listed.some((d) => d.mandateId === e.mandateId))], mine = all.filter((d) => d.status !== "ended"), ended = all.filter((d) => d.status === "ended"), elsewhere = work.duties.length - listed.length;
  const teamName = (other: string): string => work.teams?.find((t) => t.id === other)?.title ?? "another team";
  const holder = (role: string): string => { const b = open.institution.revisions.at(-1)?.bindings.find((x) => x.role === role); return b?.participant && b.substrate === "person" ? `${b.participant}, as ${personName(role)}` : personName(role); };
  const add = open.institution.status === "active" && !writing && <button type="button" disabled={busy} onClick={() => write({ from: null, replaces: false })}>Add</button>;
  const other = elsewhere > 0 && <p className="org-quiet">{elsewhere} more on another working copy.</p>;
  if (all.length === 0 && !writing) return <><p className="org-quiet">No standing responsibilities yet: cases start only when you give one. {add}</p>{other}</>;
  const one = (d: Duty): ReactNode => <One key={d.mandateId} folderName={(id) => work.folders?.find((f) => f.id === id)?.name ?? id} d={d} owed={d.episodes.filter((e) => open.cases.some((c) => c.caseId === e.caseId && c.status === "waiting")).length} was={d.status === "proposed" ? mine.find((x) => x.mandateId !== d.mandateId && x.status !== "proposed" && x.terms.title === d.terms.title) ?? null : null} siblings={mine} team={title || d.institution} owner={holder(d.terms.owner)} teamName={teamName} busy={busy} change={(perDay) => write({ from: d, replaces: d.status !== "ended", ...(perDay === undefined ? {} : { perDay }) })} send={async (body, done) => { const ok = await send({ institution: id, duty: d.mandateId, ...body }, done); if (ok && body.action === "end" && d.status !== "proposed") endedHere.set(id, [{ ...d, status: "ended" as const, state: "ended" as const, overlaps: [], digest: null }, ...(endedHere.get(id) ?? [])].slice(0, 10)); return ok; }} />;
  return (
    <section aria-labelledby="org-duties">
      <div className="org-head"><h2 id="org-duties">Standing responsibilities</h2>{add}</div>
      {writing && <Propose key={writing.from?.mandateId ?? "new"} organization={organization} work={work} open={open} model={model} busy={busy} teamName={teamName} holder={holder} from={writing.from} replaces={writing.replaces} {...(writing.perDay === undefined ? {} : { perDay: writing.perDay })} cancel={() => write(null)}
        propose={async (terms, now) => { if (now && start ? await start(terms) : await send({ op: "duty", institution: id, terms, ...(writing.from && writing.replaces ? { like: writing.from.mandateId } : {}) }, writing.replaces ? "The change is written down. The old one goes on until you use the new one." : "Written down. It starts nothing until you start it.")) write(null); }} />}
      <div className="org-rows">{mine.map(one)}</div>
      {ended.length > 0 && <details className="org-more"><summary>{ended.length} ended just now</summary><div className="org-rows">{ended.map(one)}</div></details>}
      {other}
      <Shared resources={work.resources ?? []} claimed={mine.flatMap((d) => d.terms.claims.map((c) => c.resource))} busy={busy} send={(body) => send({ op: "resource", institution: id, ...body }, "The limit was changed.")} />
    </section>
  );
}

function One({ folderName, d, was, siblings, team, owner, teamName, busy, change, send, owed }: { readonly folderName: (id: string) => string; /** Its cases that a person has to answer. */ readonly owed: number; readonly d: Duty; /** The one at work that this proposal would change. */ readonly was: Duty | null; readonly siblings: readonly Duty[]; readonly team: string; readonly owner: string; readonly teamName: (id: string) => string; readonly busy: boolean; readonly change: (perDay?: number) => void; readonly send: Send }): ReactNode {
  const place = usePlace(), [alongside, setAlongside] = useState(false), [asking, ask] = useState<"end" | "if" | null>(null), row = useRef<HTMLDetailsElement>(null);
  const t = d.terms, chosen = place.duty === d.mandateId, open = chosen || (d.status === "proposed" && (place.duty === null || place.duty === was?.mandateId)), health = healthOf(d, owed), stays = d.paused?.why !== "tokens" && d.paused?.why !== "expired";
  useEffect(() => { if (chosen && !place.case) row.current?.scrollIntoView({ block: "nearest" }); if (chosen) look({ duty: d.mandateId, institution: d.institutionId, title: t.title, words: `the standing responsibility "${t.title}" (${t.direction}) of ${team}: ${d.settled} settled, ${d.stopped} stopped` }); }, [chosen]);
  const changes = was ? differences(was.terms, t, teamName, folderName) : [], overlaps = d.overlaps.filter((o) => o.mandateId !== was?.mandateId);
  const act = (body: Record<string, unknown>, done: string): void => { ask(null); goTo({ duty: d.mandateId }); void send(body, done); };
  return (
    <details ref={row} id={`duty-${d.mandateId}`} className="org-duty" data-state={d.state} open={open} onToggle={(e) => { const now = e.currentTarget.open; if (now && !open) goTo({ duty: d.mandateId, case: null }); else if (!now && chosen) goTo({ duty: "" }); }}>
      <summary><b>{t.title}</b> <span className="org-state" data-tone={health.tone}>{health.words}</span>{d.status !== "proposed" && <small>{lastWords(d)}{d.next && d.status === "active" && !stateWords(d).includes(when(d.next)) ? `. Next: ${when(d.next)}` : ""}</small>}</summary>
      <div className="org-inside">
        {was && <><p>This would change “{was.terms.title}”. {was.status === "active" ? "The old one goes on until you use the new one, and ends then." : "The old one is paused, and ends once you use the new one."}</p>
          {changes.length > 0 ? <div className="org-results"><table><thead><tr><th>What changes</th><th>Now</th><th>Then</th></tr></thead><tbody>{changes.map((c) => <tr key={c.what}><th scope="row">{c.what}</th><td>{c.was}</td><td>{c.now}</td></tr>)}</tbody></table></div> : <p className="org-quiet">Nothing is different.</p>}</>}
        <Promised terms={{ ...t, expiresAt: d.expiresAt }} owner={owner} teamName={teamName} more={d.status === "proposed" ? [["AI allowance", `${d.allowed.toLocaleString()} tokens in all`]] : [
          ["May do", "Its AI workers read and answer. They cannot act outside Workbench"],
          ["Results", `${d.settled} settled, ${d.stopped} stopped${d.waiting ? `, ${d.waiting} waiting to start` : ""}`],
          ["AI allowance", <>{shareUsed(d.used, d.allowed)} <small>({d.used} of {d.allowed} allowed tokens)</small></>],
        ]} />
        {d.episodes.length > 0 && <ul className="org-told">{d.episodes.toSorted((a, b) => b.at.localeCompare(a.at)).slice(0, 5).map((e) => <li key={e.caseId}><button type="button" className="org-cite" onClick={() => goTo({ duty: d.mandateId, case: e.caseId })}>{e.status === "open" ? "Open case" : e.status === "settled" ? "Settled case" : e.status === "supposed" ? "Not a case that happened" : "Stopped case"}</button> {when(e.at)}: {whyWords(e.why)}</li>)}</ul>}
        {d.status === "proposed" && overlaps.length > 0 && <><ul className="org-told">{overlaps.map((o) => <li key={o.mandateId} data-blocks="true">{o.institution} already looks after this ({o.title}). {readable(o.same)}.</li>)}</ul>{!was && <label className="org-check"><input type="checkbox" checked={alongside} onChange={(e) => setAlongside(e.target.checked)} /> Both should look after it</label>}</>}
        {asking === "end" ? <div className="org-sure" role="group" aria-label="End it for good?"><p>{d.status === "proposed" ? "Drop this proposal?" : "End it for good? It starts no more cases and cannot go on again. You could set up the same one anew."}</p><p className="org-actions"><button type="button" autoFocus disabled={busy} onClick={() => ask(null)}>Keep it</button><button type="button" className="danger" disabled={busy} onClick={() => act({ op: "manage_duty", action: "end" }, d.status === "proposed" ? "Dropped. Nothing was started." : "Ended. It starts nothing more. If that was a mistake, set it up again from “ended just now”, while this page is open.")}>{d.status === "proposed" ? "Drop it" : "End it for good"}</button></p></div>
          : <p className="org-actions">
            {d.status === "proposed" && d.digest !== null && (was ? <button type="button" className="primary" disabled={busy || overlaps.length > 0} onClick={() => act({ op: "replace_duty", digest: d.digest, replaces: was.mandateId }, "Changed. The new one is at work and the old one has ended.")}>Use the new one</button> : <button type="button" className="primary" disabled={busy || (overlaps.length > 0 && !alongside)} onClick={() => act({ op: "start_duty", digest: d.digest, alongside }, "Started.")}>Start it</button>)}
            {d.status === "active" && <button type="button" key="rest" disabled={busy} onClick={() => act({ op: "manage_duty", action: "pause" }, "Paused. It starts no new cases until you press Resume; any case already open or waiting stays open until settled.")}>Pause</button>}
            {d.status === "paused" && stays && <button type="button" key="rest" disabled={busy} onClick={() => act({ op: "manage_duty", action: "resume" }, "It goes on under the same limits.")}>Resume</button>}
            {(d.status === "active" || d.status === "paused") && <><button type="button" disabled={busy} onClick={() => change()}>Change</button><button type="button" aria-expanded={asking === "if"} onClick={() => ask(asking === "if" ? null : "if")}>What if…</button></>}
            {d.status === "ended" ? <button type="button" disabled={busy} onClick={() => change()}>Set it up again</button> : <button type="button" disabled={busy} onClick={() => ask("end")}>{d.status === "proposed" ? "Drop it" : "End it"}</button>}
          </p>}
        {d.status === "paused" && !stays && <p className="org-quiet">What it needs from you is asked in Needs You.</p>}
        {asking === "if" && <WhatIf duty={{ id: d.mandateId, perDay: t.limits.perDay, paused: d.status === "paused" }} rivals={siblings.filter((o) => o.mandateId !== d.mandateId && o.terms.claims.some((c) => t.claims.some((x) => x.resource === c.resource))).map((o) => ({ id: o.mandateId, title: o.terms.title }))} change={(perDay) => { ask(null); change(perDay); }} />}
      </div>
    </details>
  );
}

const WATCH_FIELDS = ["trigger", "time", "weekday", "minutes", "source", "event", "team", "outcome"] as const;
type WatchFields = Readonly<Record<(typeof WATCH_FIELDS)[number], string>>;
/** A first trigger the person did not touch is kept as it was: the form cannot say all that one can hold. */
export const keptWatch = <W,>(had: W | undefined, start: WatchFields, now: WatchFields, built: W): W => (had !== undefined && WATCH_FIELDS.every((k) => start[k] === now[k]) ? had : built);
/** The end keeps its hour when the date was not changed. */
export const keptEnd = (had: string | undefined, date: string): string => (had?.slice(0, 10) === date ? had : `${date}T23:59:00`);
const inDays = (days: number): string => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
/** The rule, measure or step whose own words are nearest to what was typed. Only a first choice: it is shown and can be changed. */
function nearest(words: string, serves: readonly (readonly [string, string])[]): number {
  const said = words.toLowerCase().match(/[\p{L}\d]{4,}/gu) ?? [], near = serves.map(([, name]) => { const own = readable(name).toLowerCase(); return said.filter((w) => own.includes(w.slice(0, 5))).length; }), best = Math.max(0, ...near);
  return best > 0 ? near.indexOf(best) : 0;
}
const WENT_WELL = "What was asked for is written down, and someone else could check it";

/** What lets a team's Experts read who does what, and their own earlier cases. */
const LOOK = "organization.overview";
function Propose({ organization, work, open, model, busy, teamName, holder, from, replaces, perDay, propose, cancel }: { readonly organization: string; readonly work: WorkView; readonly open: WorkingInstitution; readonly model: Model; readonly busy: boolean; readonly teamName: (id: string) => string; readonly holder: (role: string) => string; readonly from: Duty | null; readonly replaces: boolean; readonly perDay?: number; readonly propose: (terms: Record<string, unknown>, now: boolean) => Promise<void>; readonly cancel: () => void }): ReactNode {
  const people = (open.institution.revisions.at(-1)?.bindings ?? []).filter((b) => b.substrate === "person");
  const serves = useMemo(() => [...model.policies.map((p) => ["policy", p.name] as const), ...model.measures.map((m) => ["measure", m.name] as const), ...model.interactions.map((i) => ["step", i.id] as const)], [model]);
  const others = (work.teams ?? []).filter((t) => t.id !== open.institution.institutionId), folders = work.folders ?? [], f = from?.terms, first = f?.watches[0], r = first?.kind === "calendar" ? first.recurrence : null;
  const [v, setV] = useState(() => ({ title: f?.title ?? "", direction: f?.direction ?? usedWords(organization), serves: f ? String(Math.max(0, serves.findIndex(([k, n]) => k === f.serves.kind && n === f.serves.name))) : "", owner: f?.owner ?? people[0]?.role ?? "",
    trigger: !first ? "" : first.kind === "repository" ? "folder" : first.kind === "calendar" ? (r!.kind === "weekly" ? "weekly" : "daily") : first.source.startsWith("institution:") ? "team" : "event", time: r && "time" in r ? r.time : "", weekday: "", minutes: first?.kind === "repository" ? String(first.everyMinutes) : "60",
    source: first?.kind === "event" && !first.source.startsWith("institution:") ? first.source : "", event: first?.kind === "event" ? first.type : "", team: first?.kind === "event" && first.source.startsWith("institution:") ? first.source.slice("institution:".length) : others[0]?.id ?? "", outcome: first?.kind === "event" && first.source.startsWith("institution:") ? first.type : "settled",
    done: f?.doneWhen.join("\n") ?? "", open: String(f?.limits.open ?? 1), perDay: String(perDay ?? f?.limits.perDay ?? 5), tokens: String(f?.limits.tokens ?? 200_000), ends: from && Date.parse(from.expiresAt) > Date.now() + 86_400_000 ? from.expiresAt.slice(0, 10) : inDays(90), resource: f?.claims[0]?.resource ?? "", amount: String(f?.claims[0]?.amount ?? 1), priority: String(f?.priority ?? 0), workspace: f?.workspaceId ?? folders[0]?.id ?? "", now: false, look: f?.allows?.includes(LOOK) ?? false }));
  const [start] = useState(() => v);
  const set = (name: keyof typeof v) => (e: { readonly target: { readonly value: string } }): void => { const value = e.target.value; setV((was) => ({ ...was, [name]: value })); };
  if (people.length === 0) return <p className="org-quiet">Someone has to answer for it: give a person one of the roles first. <button type="button" onClick={cancel}>Cancel</button></p>;
  if (folders.length === 0) return <p className="org-quiet">Open a folder in Workbench first; the cases are worked in it. <button type="button" onClick={cancel}>Cancel</button></p>;
  // What was not chosen is taken from the words as they are typed, and shown below before anything is approved.
  const said = whenSaid(v.direction), timezone = r && "timezone" in r ? r.timezone : Intl.DateTimeFormat().resolvedOptions().timeZone;
  const title = v.title.trim() || shortName(v.direction), trigger = v.trigger || (said && said.weekday !== null ? "weekly" : "daily"), time = v.time || said?.time || "09:00", weekday = v.weekday || String((r?.kind === "weekly" ? r.weekdays[0] : said?.weekday) ?? 1), at = v.serves === "" ? nearest(v.direction, serves) : Number(v.serves), done = (v.done.trim() || WENT_WELL).split("\n").map((l) => l.trim()).filter(Boolean);
  const watch: Watch = trigger === "daily" ? { kind: "calendar", recurrence: { kind: "daily", time, timezone } }
    : trigger === "weekly" ? { kind: "calendar", recurrence: { kind: "weekly", time, timezone, weekdays: r?.kind === "weekly" && !v.weekday ? r.weekdays : [Number(weekday)] } }
    : trigger === "folder" ? { kind: "repository", everyMinutes: Number(v.minutes) }
    : trigger === "event" ? { kind: "event", source: v.source.trim(), type: v.event.trim(), when: first?.kind === "event" ? first.when : null }
    : { kind: "event", source: `institution:${v.team}`, type: v.outcome, when: null };
  // One that has more than this form can show keeps the rest: only the first trigger and the first need are changed here.
  const watches = [keptWatch(first, start, v, watch), ...(f?.watches.slice(1) ?? [])], claims = [...(v.resource.trim() ? [{ resource: v.resource.trim(), amount: Number(v.amount) }] : []), ...(f?.claims.slice(1) ?? [])];
  const [kind, called] = serves[at] ?? serves[0]!, limits = { open: Number(v.open), perDay: Number(v.perDay), tokens: Number(v.tokens) }, ready = v.direction.trim() !== "" && title !== "" && (trigger !== "event" || (v.source.trim() !== "" && v.event.trim() !== ""));
  const terms: Terms = { title, direction: v.direction.trim(), serves: { kind: kind as "policy", name: called }, owner: v.owner, watches, doneWhen: done, facts: f?.facts ?? {}, workspaceId: v.workspace, startNow: v.now, limits, failuresBeforePause: f?.failuresBeforePause ?? 2, claims, priority: Number(v.priority), expiresAt: keptEnd(from?.expiresAt, v.ends), allows: [...(replaces ? f?.allows ?? [] : []).filter((a) => a !== LOOK), ...(v.look ? [LOOK] : [])] };
  const name = "[A-Za-z0-9][A-Za-z0-9_.:\\/\\-]*";
  const number = (label: string, field: "open" | "perDay" | "tokens" | "priority" | "minutes" | "amount", min: number, max: number): ReactNode => <label>{label}<input type="number" required min={min} max={max} value={v[field]} onChange={set(field)} /></label>;
  return (
    <form className="org-draw org-new" aria-label={replaces ? `Change ${title}` : "New standing responsibility"} onSubmit={(e) => {
      e.preventDefault();
      const now = ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value !== "later";
      void propose({ title, direction: terms.direction, serves: { kind, name: called }, owner: v.owner, watches, done_when: done, limits, claims, priority: terms.priority, ends: terms.expiresAt, workspace: v.workspace, start_now: v.now, may_look: v.look }, now && !replaces);
    }}>
      <h3>{replaces ? "Change it" : "What should be looked after?"}</h3>
      <label>{replaces ? "What it looks after" : "Say it in your own words, with when it should happen"}<textarea autoFocus required rows={3} maxLength={2000} value={v.direction} onChange={set("direction")} placeholder="Every Monday look at the open defects and name the three that hurt customers most." /></label>
      {ready && (from && replaces ? <div aria-live="polite">{(() => { const changes = differences(from.terms, terms, teamName, (id) => folders.find((f) => f.id === id)?.name ?? id); return changes.length ? <ul className="org-diff">{changes.map((c) => <li key={c.what}><b>{c.what}</b>: {c.now} <small>(was {c.was || "nothing"})</small></li>)}</ul> : <p className="org-quiet">Nothing is different yet.</p>; })()}</div>
        : <div className="org-reads"><h3>{title}</h3><Promised terms={{ ...terms, direction: "" }} owner={holder(v.owner)} teamName={teamName} /></div>)}
      <details className="org-more" open={replaces || undefined}><summary>{replaces ? "All of it" : "Change the details"}</summary><div className="org-fields">
        {!replaces && <label>Short name<input maxLength={100} value={v.title} onChange={set("title")} placeholder={title} /></label>}
        <label>What sets it off<select value={trigger} onChange={set("trigger")}><option value="daily">A time each day</option><option value="weekly">A time each week</option><option value="folder">Something new saved in the folder</option><option value="event">An event reported by name</option>{others.length > 0 && <option value="team">Another team's case ends</option>}</select></label>
        {trigger === "weekly" && <label>Day<select value={weekday} onChange={set("weekday")}>{DAYS.map((d, n) => <option key={d} value={n}>{d}</option>)}</select></label>}
        {(trigger === "daily" || trigger === "weekly") && <label>Time<input type="time" required value={time} onChange={set("time")} /></label>}
        {trigger === "folder" && number("Look every (minutes)", "minutes", 1, 10_080)}
        {trigger === "event" && <><label>Reported by<input required maxLength={120} pattern={name} title="One word, with no spaces" value={v.source} onChange={set("source")} /></label><label>Event name<input required maxLength={120} pattern={name} title="One word, with no spaces" value={v.event} onChange={set("event")} /></label></>}
        {trigger === "team" && <><label>Team<select value={v.team} onChange={set("team")}>{others.map((t) => <option key={t.id} value={t.id}>{teamName(t.id)} ({STANDING[t.standing]!.toLowerCase()})</option>)}</select></label><label>When its case is<select value={v.outcome} onChange={set("outcome")}><option value="settled">settled</option><option value="stopped">stopped</option></select></label></>}
        <label>A case went well when<textarea rows={2} value={v.done} onChange={set("done")} placeholder={`${WENT_WELL}. One on each line`} /></label>
        <label>Who answers for it<select value={v.owner} onChange={set("owner")}>{people.map((b) => <option key={b.role} value={b.role}>{holder(b.role)}</option>)}</select></label>
        <label>Which of your approved rules, measures or steps it serves<select value={at} onChange={set("serves")}>{serves.map(([kind, called], n) => <option key={`${kind}:${called}`} value={n}>{`${kind === "policy" ? "Rule" : kind === "measure" ? "Measure" : "Step"}: ${readable(called)}`}</option>)}</select></label>
        {folders.length > 1 && <label>Folder<select value={v.workspace} onChange={set("workspace")}>{folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>}
        {number("Cases open at once", "open", 1, 5)}
        {number("Cases a day", "perDay", 1, 200)}
        <label>Ends on<input type="date" required min={inDays(1)} max={inDays(365)} value={v.ends} onChange={set("ends")} /></label>
        {number("AI allowance in all (tokens)", "tokens", 1000, 1_000_000_000)}
        <label>Shared resource it needs, if any<input maxLength={120} pattern={name} title="One word, with no spaces" value={v.resource} onChange={set("resource")} /></label>
        {v.resource.trim() !== "" && number("How much of it", "amount", 1, 1_000_000)}
        {number("Priority (9 goes first)", "priority", 0, 9)}
        <label className="org-check"><input type="checkbox" checked={v.look} onChange={(e) => setV({ ...v, look: e.target.checked })} /> Its Experts may look at the organization and their earlier cases. They need this to suggest a change</label>
        {!replaces && <label className="org-check"><input type="checkbox" checked={v.now} onChange={(e) => setV({ ...v, now: e.target.checked })} /> Open a first case as soon as it starts</label>}
      </div></details>
      {!replaces && f && (f.intervene || f.endWhen || f.allows?.some((a) => a !== LOOK) || f.limits.payment) && <p className="org-quiet">What it could pay, when it asked you first and what it could do without asking are not taken over from the one that ended.</p>}
      <p className="org-actions">{replaces ? <button type="submit" className="primary" disabled={busy || !ready}>Write the change down</button> : <><button type="submit" className="primary" value="now" disabled={busy || !ready}>Start it</button><button type="submit" value="later" disabled={busy || !ready}>Keep it as a proposal</button></>}<button type="button" onClick={cancel}>Cancel</button></p>
    </form>
  );
}

/** Words a person typed elsewhere and wants to go on with here, taken once. */
let carried: { readonly organization: string; readonly words: string } | null = null;
export const carry = (organization: string, words: string): void => { carried = { organization, words }; };
export const isCarried = (organization: string): boolean => carried?.organization === organization;
const usedWords = (organization: string): string => { const words = carried?.organization === organization ? carried.words : ""; if (words) carried = null; return words; };

function Shared({ resources, claimed, busy, send }: { readonly resources: readonly Resource[]; readonly claimed: readonly string[]; readonly busy: boolean; readonly send: (b: Record<string, unknown>) => Promise<boolean> }): ReactNode {
  const [editing, edit] = useState<string | null>(null), [amount, setAmount] = useState("1"), [why, setWhy] = useState("");
  const rows = [...resources, ...[...new Set(claimed)].filter((c) => !resources.some((r) => r.resource === c)).map((resource) => ({ resource, amount: null, why: "Nobody has said how much there is", used: 0 }))];
  if (rows.length === 0) return null;
  return (
    <div className="org-results">
      <table>
        <caption>Shared resources</caption>
        <thead><tr><th>Resource</th><th>Limit</th><th>In use</th><th>Why</th><th /></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.resource}><th scope="row">{r.resource}</th><td>{r.amount ?? "–"}</td><td>{r.used}</td>
          {editing === r.resource
            ? <td colSpan={2}><form className="org-edit" onSubmit={(e) => { e.preventDefault(); void send({ resource: r.resource, amount: Number(amount), why: why.trim() }).then((ok) => { if (ok) edit(null); }); }}><input type="number" required min={0} max={1_000_000} aria-label={`Limit for ${r.resource}`} value={amount} onChange={(e) => setAmount(e.target.value)} /><input required maxLength={300} aria-label={`Why this limit for ${r.resource}`} placeholder="Why" value={why} onChange={(e) => setWhy(e.target.value)} /><button type="submit" disabled={busy || !why.trim()}>Save</button><button type="button" onClick={() => edit(null)}>Cancel</button></form></td>
            : <><td>{r.why}</td><td><button type="button" aria-label={`Change the limit for ${r.resource}`} onClick={() => { edit(r.resource); setAmount(String(r.amount ?? 1)); setWhy(""); }}>Change</button></td></>}
        </tr>)}</tbody>
      </table>
    </div>
  );
}
