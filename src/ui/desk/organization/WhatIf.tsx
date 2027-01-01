/** @jsxImportSource react */
/** What would happen if a standing responsibility were changed. Always marked as not real, and it changes nothing. */
import { useRef, useState, type ReactNode } from "react";
import type { IfAnswer, IfChange } from "../../../capabilities/organization-what-if.ts";
import { change, type Answer } from "./client.ts";

const RESTS_ON = { set: "from what was set down", seen: "counted so far", guess: "if it goes on as before" } as const;
export function IfShown({ found }: { readonly found: IfAnswer }): ReactNode {
  return (
    <div className="org-if" data-hypothetical data-standing={found.standing} role="group" aria-label={`${found.title}. Not real`}>
      <p><strong>Not real. Nothing was changed.</strong> Worked out from what is set down and what was seen so far.</p>
      <h3>{found.title}</h3>
      <ul>{found.lines.map((l) => <li key={l.words}>{l.words} <small>({RESTS_ON[l.basis]})</small></li>)}</ul>
      {found.teamConsequences && <><h3>For each team, if so</h3><ul>{found.teamConsequences.map((c) => <li key={c.institutionId} data-team-consequence={c.institutionId} data-standing={c.standing}><b>{c.team}</b> (not real): {c.summary}</li>)}</ul></>}
      {found.unknown.length > 0 && <><h3>What cannot be told</h3><ul>{found.unknown.map((u) => <li key={u}>{u}</li>)}</ul></>}
    </div>
  );
}
/** Each way a clash could be settled, tried out before it is chosen. */
export function BothWays({ between: [a, b] }: { readonly between: readonly { readonly id: string; readonly title: string }[] }): ReactNode {
  const [found, setFound] = useState<readonly IfAnswer[] | null>(null), [bad, setBad] = useState(""), [busy, setBusy] = useState(false);
  if (!a) return null;
  const ways: readonly (readonly [string, IfChange])[] = b ? [[a.id, { kind: "first", over: b.id }], [b.id, { kind: "first", over: a.id }]] : [[a.id, { kind: "pause" }]];
  const look = async (): Promise<void> => {
    setBusy(true); setBad("");
    const all = await Promise.all(ways.map(([duty, what]) => change({ op: "what_if", duty, change: what }, "/together") as unknown as Promise<Answer<{ if: IfAnswer }>>)), wrong = all.find((x) => !x.ok);
    setBusy(false);
    if (wrong && !wrong.ok) setBad(wrong.message); else setFound(all.flatMap((x) => (x.ok ? [x.if] : [])));
  };
  return (
    <div className="org-what-if" data-both-ways>
      {!found && <p><button type="button" disabled={busy} onClick={() => void look()}>{b ? "See what each way would do" : `See what pausing “${a.title}” would do`}</button></p>}
      <div role="status" aria-busy={busy}>{bad ? <p className="error">{bad}</p> : found ? found.map((f) => <IfShown key={f.title} found={f} />) : busy ? <p className="muted">Working it out…</p> : null}</div>
    </div>
  );
}
export function WhatIf({ duty, rivals, change: use }: { readonly duty: { readonly id: string; readonly perDay: number; readonly paused: boolean }; readonly rivals: readonly { readonly id: string; readonly title: string }[]; /** Goes on to the real change. */ readonly change?: (perDay: number) => void }): ReactNode {
  const [found, setFound] = useState<IfAnswer | null>(null), [bad, setBad] = useState(""), [busy, setBusy] = useState(false), [perDay, setPerDay] = useState(String(Math.max(1, Math.floor(duty.perDay / 2)))), turn = useRef(0);
  const look = async (what: IfChange): Promise<void> => {
    const mine = ++turn.current; setBusy(true); setBad("");
    const a = (await change({ op: "what_if", duty: duty.id, change: what }, "/together")) as unknown as Answer<{ if: IfAnswer }>;
    if (mine !== turn.current) return; // a later question has been asked
    setBusy(false);
    if (a.ok) setFound(a.if); else { setFound(null); setBad(a.message); }
  };
  const on = (kind: IfChange["kind"]): boolean => found?.change.kind === kind;
  return (
    <div className="org-what-if">
      <p className="org-actions" role="group" aria-label="What would happen if">
        <span>What would happen if</span>
        {!duty.paused && <button type="button" aria-pressed={on("pause")} onClick={() => void look({ kind: "pause" })}>it were paused</button>}
        <button type="button" aria-pressed={on("end")} onClick={() => void look({ kind: "end" })}>it ended</button>
        <span className="org-edit"><input type="number" min={1} max={200} aria-label="Cases a day to try" value={perDay} onChange={(e) => setPerDay(e.target.value)} /><button type="button" aria-pressed={on("daily")} disabled={!(Number(perDay) >= 1 && Number(perDay) <= 200)} onClick={() => void look({ kind: "daily", perDay: Math.round(Number(perDay)) })}>cases a day were its limit</button></span>
        {rivals.map((r) => <button key={r.id} type="button" onClick={() => void look({ kind: "first", over: r.id })}>it went before “{r.title}”</button>)}
      </p>
      <div role="status" aria-busy={busy}>{bad ? <p className="error">{bad}</p> : found ? <IfShown found={found} /> : busy ? <p className="org-quiet">Working it out…</p> : null}</div>
      {use && found?.change.kind === "daily" && <p className="org-actions"><button type="button" onClick={() => use((found.change as { perDay: number }).perDay)}>Make this change…</button></p>}
    </div>
  );
}
