/** @jsxImportSource react */
/**
 * Standing responsibilities of one working copy: what it looks after between cases, what sets it off and what it may use.
 * A person proposes one and starts it; nothing here runs anything by itself.
 */
import { useState, type ReactNode } from "react";
import type { Duty, Resource, Watch, WorkingInstitution, WorkView } from "../../../capabilities/organization-work.ts";
import type { OrganizationView } from "./client.ts";
import { personName, readable } from "./words.ts";

type Model = NonNullable<OrganizationView["approved"]>["institution"];
type Send = (body: Record<string, unknown>, done?: string) => Promise<boolean>;
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const when = (iso: string): string => { const at = new Date(iso); return Number.isNaN(+at) ? iso : at.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }); };
const day = (iso: string): string => { const at = new Date(iso); return Number.isNaN(+at) ? iso : at.toLocaleDateString(undefined, { dateStyle: "medium" }); };

export function stateWords(d: Duty): string {
  if (d.state === "proposed") return "Not started";
  if (d.state === "ended") return "Ended";
  if (d.state === "working") return "Working";
  if (d.state === "paused") return `Paused: ${d.paused?.words ?? "waiting for you"}`;
  if (d.state === "held") {
    const w = d.wait;
    return !w ? "Held back: today's limit or the cases already open" : w.kind === "unset" ? `Held back: nobody has said how much ${w.resource} there is` : w.kind === "too-little" ? `Held back: it needs ${w.amount} of ${w.resource}, more than there is` : `Held back: waiting its turn for ${w.resource}`;
  }
  return d.next ? `Asleep until ${when(d.next)}` : "Asleep until something happens";
}
export function watchWords(w: Watch, teamName: (id: string) => string): string {
  if (w.kind === "repository") return `The folder changes (looked at every ${w.everyMinutes} minutes)`;
  if (w.kind === "calendar") {
    const r = w.recurrence;
    return r.kind === "once" ? `Once, at ${when(r.at)}` : r.kind === "daily" ? `Every day at ${r.time}` : `Every ${r.weekdays.map((d) => DAYS[d]).join(", ")} at ${r.time}`;
  }
  if (w.source.startsWith("institution:")) return `A case of ${teamName(w.source.slice("institution:".length))} is ${w.type}`;
  return `${w.type} is reported by ${w.source}${w.when ? `, when ${w.when}` : ""}`;
}

export function Duties({ work, open, model, busy, send }: { readonly work: WorkView; readonly open: WorkingInstitution; readonly model: Model; readonly busy: boolean; readonly send: Send }): ReactNode {
  const [adding, setAdding] = useState(false), id = open.institution.institutionId;
  if (work.duties === undefined) return null;
  if (work.duties === null) return <p className="org-quiet">Standing responsibilities could not be listed by Workbench.</p>;
  const mine = work.duties.filter((d) => d.institutionId === id), elsewhere = work.duties.length - mine.length;
  const teamName = (other: string): string => work.teams?.find((t) => t.id === other)?.title ?? "another team";
  const add = open.institution.status === "active" && !adding && <button type="button" disabled={busy} onClick={() => setAdding(true)}>Add</button>;
  const other = elsewhere > 0 && <p className="org-quiet">{elsewhere} more on another working copy.</p>;
  if (mine.length === 0 && !adding) return <><p className="org-quiet">No standing responsibilities yet: cases start only when you give one. {add}</p>{other}</>;
  return (
    <section aria-labelledby="org-duties">
      <h2 id="org-duties">Standing responsibilities</h2>
      {mine.map((d) => <One key={d.mandateId} d={d} teamName={teamName} busy={busy} send={(body, done) => send({ institution: id, duty: d.mandateId, ...body }, done)} />)}
      <p className="org-actions">{add}</p>
      {other}
      {adding && <Propose work={work} open={open} model={model} busy={busy} teamName={teamName} cancel={() => setAdding(false)} propose={async (terms) => { if (await send({ op: "duty", institution: id, terms }, "Proposed. Read it over, then start it.")) setAdding(false); }} />}
      <Shared resources={work.resources ?? []} claimed={mine.flatMap((d) => d.terms.claims.map((c) => c.resource))} busy={busy} send={(body) => send({ op: "resource", institution: id, ...body }, "The limit was changed.")} />
    </section>
  );
}

function One({ d, teamName, busy, send }: { readonly d: Duty; readonly teamName: (id: string) => string; readonly busy: boolean; readonly send: Send }): ReactNode {
  const [alongside, setAlongside] = useState(false), t = d.terms;
  const show = (caseId: string): void => { const el = document.getElementById(`case-${caseId}`); if (el) { el.setAttribute("open", ""); el.scrollIntoView({ block: "nearest" }); } };
  return (
    <details className="org-case" open={d.status !== "active"}>
      <summary><b>{t.title}</b> <span>{stateWords(d)}</span></summary>
      <div className="org-card">
        <dl>
          <dt>For</dt><dd>{t.direction} (serves {readable(t.serves.name)})</dd>
          <dt>Answers for it</dt><dd>{personName(t.owner)}</dd>
          <dt>Set off when</dt><dd>{t.watches.map((w) => watchWords(w, teamName)).join("; ")}</dd>
          <dt>Done when</dt><dd>{t.doneWhen.join("; ")}</dd>
          <dt>Used</dt><dd>{d.used} of {d.allowed} allowed tokens</dd>
          <dt>Cases</dt><dd>{d.settled} settled, {d.stopped} stopped</dd>
          <dt>Ends</dt><dd>{day(d.expiresAt)}</dd>
        </dl>
        {d.episodes.length > 0 && <ul className="org-told">{d.episodes.slice(0, 5).map((e) => <li key={e.caseId}><button type="button" className="org-cite" onClick={() => show(e.caseId)}>{e.status === "open" ? "Open case" : e.status === "settled" ? "Settled case" : "Stopped case"}</button> {when(e.at)}: {e.why.replace(/^New commit /, "The folder changed: ")}</li>)}</ul>}
        {d.status === "proposed" && d.overlaps.length > 0 && <><ul className="org-told">{d.overlaps.map((o) => <li key={o.mandateId} data-blocks="true">{o.institution} already looks after this ({o.title}). {o.same}.</li>)}</ul><label className="org-check"><input type="checkbox" checked={alongside} onChange={(e) => setAlongside(e.target.checked)} /> Both should look after it</label></>}
        <p className="org-actions">
          {d.status === "proposed" && d.digest !== null && <button type="button" className="primary" disabled={busy || (d.overlaps.length > 0 && !alongside)} onClick={() => void send({ op: "start_duty", digest: d.digest, alongside }, "Started.")}>Start it</button>}
          {d.status === "active" && <button type="button" disabled={busy} onClick={() => void send({ op: "manage_duty", action: "pause" }, "Paused. It starts nothing until you say so.")}>Pause</button>}
          {d.status === "paused" && d.paused?.why !== "tokens" && d.paused?.why !== "expired" && <button type="button" disabled={busy} onClick={() => void send({ op: "manage_duty", action: "resume" }, "It goes on under the same limits.")}>Resume</button>}
          {d.status !== "ended" && <button type="button" disabled={busy} onClick={() => void send({ op: "manage_duty", action: "end" }, "Ended.")}>End it</button>}
        </p>
      </div>
    </details>
  );
}

const inDays = (days: number): string => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

function Propose({ work, open, model, busy, teamName, propose, cancel }: { readonly work: WorkView; readonly open: WorkingInstitution; readonly model: Model; readonly busy: boolean; readonly teamName: (id: string) => string; readonly propose: (terms: Record<string, unknown>) => Promise<void>; readonly cancel: () => void }): ReactNode {
  const people = (open.institution.revisions.at(-1)?.bindings ?? []).filter((b) => b.substrate === "person");
  const serves = [...model.policies.map((p) => ["policy", p.name] as const), ...model.measures.map((m) => ["measure", m.name] as const), ...model.interactions.map((i) => ["step", i.id] as const)];
  const others = (work.teams ?? []).filter((t) => t.id !== open.institution.institutionId), folders = work.folders ?? [];
  const [v, setV] = useState(() => ({ title: "", direction: "", serves: "0", owner: people[0]?.role ?? "", trigger: "daily", time: "09:00", weekday: "1", minutes: "60", source: "", event: "", team: others[0]?.id ?? "", outcome: "settled", done: "", open: "1", perDay: "5", tokens: "200000", ends: inDays(90), resource: "", amount: "1", priority: "0", workspace: folders[0]?.id ?? "", now: false }));
  const set = (name: keyof typeof v) => (e: { readonly target: { readonly value: string } }): void => { const value = e.target.value; setV((was) => ({ ...was, [name]: value })); };
  if (people.length === 0) return <p className="org-quiet">Someone has to answer for it: give a person one of the roles first. <button type="button" onClick={cancel}>Cancel</button></p>;
  if (folders.length === 0) return <p className="org-quiet">Open a folder in Workbench first; the cases are worked in it. <button type="button" onClick={cancel}>Cancel</button></p>;
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const watch: Watch = v.trigger === "daily" ? { kind: "calendar", recurrence: { kind: "daily", time: v.time, timezone } }
    : v.trigger === "weekly" ? { kind: "calendar", recurrence: { kind: "weekly", time: v.time, timezone, weekdays: [Number(v.weekday)] } }
    : v.trigger === "folder" ? { kind: "repository", everyMinutes: Number(v.minutes) }
    : v.trigger === "event" ? { kind: "event", source: v.source.trim(), type: v.event.trim(), when: null }
    : { kind: "event", source: `institution:${v.team}`, type: v.outcome, when: null };
  const name = "[A-Za-z0-9][A-Za-z0-9_.:\\/\\-]*";
  const number = (label: string, field: "open" | "perDay" | "tokens" | "priority" | "minutes" | "amount", min: number, max: number): ReactNode => <label>{label}<input type="number" required min={min} max={max} value={v[field]} onChange={set(field)} /></label>;
  return (
    <form className="org-draw" aria-label="New standing responsibility" onSubmit={(e) => {
      e.preventDefault();
      const [kind, called] = serves[Number(v.serves)]!;
      void propose({ title: v.title.trim(), direction: v.direction.trim(), serves: { kind, name: called }, owner: v.owner, watches: [watch], done_when: v.done.split("\n").map((l) => l.trim()).filter(Boolean), limits: { open: Number(v.open), perDay: Number(v.perDay), tokens: Number(v.tokens) }, claims: v.resource.trim() ? [{ resource: v.resource.trim(), amount: Number(v.amount) }] : [], priority: Number(v.priority), ends: `${v.ends}T23:59:00`, workspace: v.workspace, start_now: v.now });
    }}>
      <h3>New standing responsibility</h3>
      <label>Short name<input required maxLength={100} value={v.title} onChange={set("title")} /></label>
      <label>What it looks after<textarea required rows={3} maxLength={2000} value={v.direction} onChange={set("direction")} /></label>
      <label>Which of your approved rules, measures or steps it serves<select value={v.serves} onChange={set("serves")}>{serves.map(([kind, called], n) => <option key={`${kind}:${called}`} value={n}>{`${kind === "policy" ? "Rule" : kind === "measure" ? "Measure" : "Step"}: ${readable(called)}`}</option>)}</select></label>
      <label>Who answers for it<select value={v.owner} onChange={set("owner")}>{people.map((b) => <option key={b.role} value={b.role}>{`${b.participant} (${personName(b.role)})`}</option>)}</select></label>
      <label>What sets it off<select value={v.trigger} onChange={set("trigger")}><option value="daily">A time each day</option><option value="weekly">A time each week</option><option value="folder">Something new saved in the folder</option><option value="event">An event reported by name</option>{others.length > 0 && <option value="team">Another team's case ends</option>}</select></label>
      {v.trigger === "weekly" && <label>Day<select value={v.weekday} onChange={set("weekday")}>{DAYS.map((d, n) => <option key={d} value={n}>{d}</option>)}</select></label>}
      {(v.trigger === "daily" || v.trigger === "weekly") && <label>Time<input type="time" required value={v.time} onChange={set("time")} /></label>}
      {v.trigger === "folder" && number("Look every (minutes)", "minutes", 1, 10_080)}
      {v.trigger === "event" && <><label>Reported by<input required maxLength={120} pattern={name} title="One word, with no spaces" value={v.source} onChange={set("source")} /></label><label>Event name<input required maxLength={120} pattern={name} title="One word, with no spaces" value={v.event} onChange={set("event")} /></label></>}
      {v.trigger === "team" && <><label>Team<select value={v.team} onChange={set("team")}>{others.map((t) => <option key={t.id} value={t.id}>{teamName(t.id)}</option>)}</select></label><label>When its case is<select value={v.outcome} onChange={set("outcome")}><option value="settled">settled</option><option value="stopped">stopped</option></select></label></>}
      <label>A case went well when<textarea required rows={2} value={v.done} onChange={set("done")} placeholder="One on each line" /></label>
      {folders.length > 1 && <label>Folder<select value={v.workspace} onChange={set("workspace")}>{folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>}
      {number("Cases open at once", "open", 1, 5)}
      {number("Cases a day", "perDay", 1, 200)}
      {number("Tokens in all", "tokens", 1000, 1_000_000_000)}
      <label>Ends on<input type="date" required min={inDays(1)} max={inDays(365)} value={v.ends} onChange={set("ends")} /></label>
      <label>Shared resource it needs, if any<input maxLength={120} pattern={name} title="One word, with no spaces" value={v.resource} onChange={set("resource")} /></label>
      {v.resource.trim() !== "" && number("How much of it", "amount", 1, 1_000_000)}
      {number("Priority (9 goes first)", "priority", 0, 9)}
      <label className="org-check"><input type="checkbox" checked={v.now} onChange={(e) => setV({ ...v, now: e.target.checked })} /> Open a first case as soon as it starts</label>
      <p className="org-actions"><button type="submit" className="primary" disabled={busy}>Propose it</button><button type="button" onClick={cancel}>Cancel</button></p>
    </form>
  );
}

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
