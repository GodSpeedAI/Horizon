/** @jsxImportSource react */
/** All of a person's teams at once: what they want to happen and which team could do it, and teams on other machines. */
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { CellsView } from "../../../capabilities/organization-cells.ts";
import type { DirectionPlan, PlanPart } from "../../../capabilities/organization-direction.ts";
import { askAgent, change } from "./client.ts";
import { personName, readable } from "./words.ts";

type Say = (s: { tone: "ok" | "bad" | "wait"; words: string } | null) => void;
const together = <T,>(body: Record<string, unknown>) => change(body, "/together") as unknown as Promise<({ readonly ok: true } & T) | { readonly ok: false; readonly message: string }>;
const tone = (words: string): "wait" | "bad" => (/^Confirm this on/.test(words) ? "wait" : "bad");
/** What a standing responsibility may use until the person says otherwise. */
const FIRST_LIMITS = { open: 1, perDay: 1, tokens: 200_000 }, FIRST_DAYS = 30;

export function Together({ say, alive }: { readonly say: Say; readonly alive: () => boolean }): ReactNode {
  const [cells, setCells] = useState<CellsView | null>(null), [lost, setLost] = useState("");
  const load = useCallback(async () => { const a = await together<{ cells: CellsView }>({ op: "cells" }); if (a.ok) { setCells(a.cells); setLost(a.cells.connected ? "" : a.cells.words); } else setLost(a.message); }, []);
  useEffect(() => { void load(); }, [load]);
  if (lost) return <p className="org-quiet">Your working teams could not be shown. {lost} <button type="button" onClick={() => void load()}>Try again</button></p>;
  if (!cells) return null;
  return <>{cells.teams.length > 0 && <Direction say={say} alive={alive} folders={cells.folders} />}{(cells.teams.length > 0 || cells.hosts.length > 0) && <Machines cells={cells} setCells={setCells} say={say} />}</>;
}

function Direction({ say, alive, folders }: { readonly say: Say; readonly alive: () => boolean; readonly folders: CellsView["folders"] }): ReactNode {
  const [words, setWords] = useState(""), [plan, setPlan] = useState<DirectionPlan | null>(null), [busy, setBusy] = useState(false), [done, setDone] = useState<Readonly<Record<number, string>>>({}), [folder, setFolder] = useState(folders[0]?.id ?? "");
  const draft = async (e: FormEvent): Promise<void> => {
    e.preventDefault(); setBusy(true); say(null); setPlan(null); setDone({});
    const asked = await together<{ words: string }>({ op: "ask", direction: words.trim() }), got = asked.ok ? await askAgent(asked.words, alive) : asked;
    const read = got.ok ? await together<{ plan: DirectionPlan }>({ op: "read", direction: words.trim(), answer: got.answer }) : got;
    if (!alive()) return;
    setBusy(false);
    if (read.ok) setPlan(read.plan); else say({ tone: "bad", words: read.message });
  };
  const start = async (p: PlanPart, n: number): Promise<void> => {
    setBusy(true); say(null);
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone, at = { id: p.organization, institution: p.institution };
    const a = await change(p.kind === "case" ? { op: "open", ...at, text: p.text, facts: {}, done_when: p.done_when }
      : { op: "duty", ...at, terms: { title: p.title, direction: p.text, serves: p.serves, owner: p.owner, watches: [{ kind: "calendar", recurrence: { kind: "daily", time: p.daily_at ?? "09:00", timezone: zone } }], done_when: p.done_when, limits: FIRST_LIMITS, claims: [], priority: 5, ends: new Date(Date.now() + FIRST_DAYS * 86_400_000).toISOString(), workspace: folder, start_now: false } }, "/work");
    setBusy(false);
    if (!a.ok) { say({ tone: tone(a.message), words: a.message }); return; }
    setDone({ ...done, [n]: p.kind === "case" ? `Given to ${p.team}` : `Written down for ${p.team}. Open it there to read its limits and start it.` });
  };
  return (
    <section className="org-draw" aria-labelledby="org-want">
      <h2 id="org-want">What do you want to happen?</h2>
      <form onSubmit={(e) => void draft(e)}>
        <label>Say it in your own words<textarea required rows={3} maxLength={4000} value={words} onChange={(e) => setWords(e.target.value)} /></label>
        <p className="org-actions"><button type="submit" className="primary" disabled={busy || !words.trim()}>{busy && !plan ? "Finding who could do it…" : "Find who could do it"}</button></p>
      </form>
      {plan && <>
        {plan.parts.length === 0 && <p>None of your teams fits this.</p>}
        {plan.parts.some((p) => p.kind === "duty") && folders.length > 1 && <label>Work in<select value={folder} onChange={(e) => setFolder(e.target.value)}>{folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>}
        <ul className="org-told">{plan.parts.map((p, n) => <li key={n}><b>{p.team}: {p.title}</b> <span>{p.kind === "case" ? "once" : `every day at ${p.daily_at ?? "09:00"}, answered for by the ${personName(p.owner!)}, for ${readable(p.serves!.name)}`}</span><br />{p.text}<br /><small>Done when: {p.done_when.join("; ")}</small>{p.because && <><br /><small>Why this team: {p.because}</small></>}
          <p className="org-actions">{done[n] ? <span role="status">{done[n]}</span> : <button type="button" disabled={busy || (p.kind === "duty" && !folder)} onClick={() => void start(p, n)}>{p.kind === "case" ? "Give it to them" : "Write it down for them"}</button>}</p></li>)}</ul>
        {plan.nobody.length > 0 && <><h3>No team can do this</h3><ul className="org-told">{plan.nobody.map((w) => <li key={w}>{w}</li>)}</ul></>}
        {plan.dropped.length > 0 && <details><summary>{plan.dropped.length} left out of the draft</summary><ul>{plan.dropped.map((w) => <li key={w}>{w}</li>)}</ul></details>}
        <p className="org-quiet">An AI worker drafted this. Nothing starts until you press a button.</p>
      </>}
    </section>
  );
}

function Machines({ cells, setCells, say }: { readonly cells: CellsView; readonly setCells: (c: CellsView) => void; readonly say: Say }): ReactNode {
  const [busy, setBusy] = useState(false), [code, setCode] = useState(""), [shown, show] = useState<"invite" | "join" | null>(null);
  const [v, set] = useState({ team: cells.teams[0]?.id ?? "", name: "", url: "", folder: cells.folders[0]?.id ?? "", open: 1, per_day: 5, days: 30, code: "", mine: "" });
  const send = async (body: Record<string, unknown>, words: string): Promise<void> => {
    setBusy(true); say(null);
    const a = await together<{ cells: CellsView; code?: string }>(body);
    setBusy(false);
    if (!a.ok) { say({ tone: tone(a.message), words: a.message }); return; }
    setCells(a.cells); setCode(a.code ?? ""); say({ tone: "ok", words }); if (!a.code) show(null);
  };
  const title = (id: string): string => cells.teams.find((t) => t.id === id)?.title ?? "a team that has stopped", until = (at: string): string => `until ${at.slice(0, 10)}`;
  const guests = cells.guests.filter((g) => g.status !== "withdrawn"), hosts = cells.hosts.filter((h) => h.status !== "withdrawn");
  return (
    <details className="org-machines" open={shown !== null || undefined}>
      <summary>Teams on other machines{guests.length + hosts.length > 0 ? ` (${guests.length + hosts.length})` : ""}</summary>
      {hosts.length > 0 && <><h3>You can give work to</h3><ul className="org-told">{hosts.map((h) => <li key={h.cellId}><b>{h.institution}</b> at {h.name}, {h.status === "active" ? until(h.expiresAt) : h.status} <button type="button" disabled={busy} onClick={() => void send({ op: "withdraw", cell: h.cellId }, "You no longer give work there.")}>Stop using it</button></li>)}</ul></>}
      {guests.length > 0 && <><h3>Can give work to you</h3><ul className="org-told">{guests.map((g) => <li key={g.id}><b>{g.name}</b> may ask {title(g.institutionId)}: {g.limits.open} at a time, {g.limits.perDay} a day, {g.status === "active" ? until(g.expiresAt) : g.status}. {g.openedToday} today. <button type="button" disabled={busy} onClick={() => void send({ op: "withdraw", cell: g.id }, `${g.name} can no longer ask, and what it had running here was stopped.`)}>Take this back</button></li>)}</ul></>}
      <p className="org-actions">{cells.teams.length > 0 && <button type="button" aria-expanded={shown === "invite"} onClick={() => { show(shown === "invite" ? null : "invite"); setCode(""); }}>Let another machine give you work</button>}<button type="button" aria-expanded={shown === "join"} onClick={() => show(shown === "join" ? null : "join")}>Use a code you were given</button></p>
      {shown === "invite" && (code ? <div className="org-approve"><h3>Give them this code</h3><textarea readOnly rows={4} aria-label="Invitation code" value={code} onFocus={(e) => e.currentTarget.select()} /><p>It works once. Send it to them privately.</p></div>
        : <form onSubmit={(e) => { e.preventDefault(); void send({ op: "invite", team: v.team, name: v.name, url: v.url, folder: v.folder, open: v.open, per_day: v.per_day, days: v.days }, "The invitation is ready."); }}>
          <label>Who is it for<input required maxLength={100} value={v.name} onChange={(e) => set({ ...v, name: e.target.value })} /></label>
          <label>They may ask<select value={v.team} onChange={(e) => set({ ...v, team: e.target.value })}>{cells.teams.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}</select></label>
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
