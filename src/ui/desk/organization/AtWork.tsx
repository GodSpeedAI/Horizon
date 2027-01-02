/** @jsxImportSource react */
/** A team at work: what it looks after, each case step by step with what came back, and who holds each role. Nothing is decided here: what waits for a person is answered in Needs You. */
import { STANDING } from "./Need.tsx";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { RoleHolder, Team, WorkCase, WorkingInstitution, WorkView } from "../../../capabilities/organization-work.ts";
import { ask, change, changeWithCode, startDuty, type Answer, type OrganizationView } from "./client.ts";
import { Duties } from "./Duties.tsx";
import { Lanes } from "./Lanes.tsx";
import { slugOf } from "./names.ts";
import { goTo, usePlace } from "./place.ts";
import { factsAsked } from "./scenario.ts";
import { when, whyWords } from "./Terms.tsx";
import { inWords, personName, readable } from "./words.ts";

const KINDS = [["person", "A person"], ["expert", "An AI expert"], ["program", "A fixed check"], ["institution", "Another team"], ["unassigned", "Nobody yet"]] as const;
type Base = NonNullable<OrganizationView["approved"]>["institution"];
type Holder = { substrate: RoleHolder["substrate"]; participant: string; actorId?: string; instructions: string };
const CHECKS = [["facts.present", "these facts are given"], ["facts.compare", "this comparison is true"]] as const;
const STATE = { pending: "Not yet", waiting: "Waiting for you", working: "Working", done: "Done", skipped: "Not needed", failed: "Did not pass" } as const;
const CASE = { running: "Under way", waiting: "Waiting for you", stopped: "Stopped", done: "Finished" } as const;

type Say = (s: { tone: "ok" | "bad" | "wait"; words: string; /** Stops waiting for a code. */ stop?: () => void } | null) => void;
export function AtWork({ o, say, onOrganization, toNeeds, ties, needs }: { readonly o: OrganizationView; readonly say: Say; readonly onOrganization: (o: OrganizationView) => void; /** Goes to where a matter is answered. */ readonly toNeeds: (where: { readonly case?: string; readonly duty?: string }) => void; /** How this team hangs together with others. */ readonly ties?: ReactNode; /** Changes when something was answered elsewhere. */ readonly needs?: string }): ReactNode {
  const place = usePlace(), [giving, give] = useState(false), alive = useRef(true), turn = useRef(0);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const [work, setWork] = useState<WorkView | null>(null), [lost, setLost] = useState(""), [busy, setBusy] = useState(false), [chosen, choose] = useState<string | null>(null), [setting, setSetting] = useState(false);
  const base = o.approved!.institution;
  const load = useCallback(async () => { const a = await ask<WorkView>(`/work?id=${encodeURIComponent(o.id)}`); if (a.ok) { setWork(a); setLost(""); } else setLost(a.message); }, [o.id]);
  useEffect(() => { void load(); }, [load, needs]);
  // A case that was followed here from somewhere else belongs to one working copy, which is the one to show.
  const holds = (i: WorkingInstitution): boolean => i.cases.some((c) => c.caseId === place.case);
  const send = async (body: Record<string, unknown>, done?: string): Promise<boolean> => {
    const told = open?.model ?? base;
    setBusy(true); say(null);
    const mine = ++turn.current, still = (): boolean => alive.current && mine === turn.current;
    const a = await changeWithCode({ id: o.id, ...body }, (words) => say({ tone: "wait", words, stop: () => { turn.current++; setBusy(false); say(null); } }), still);
    if (!still()) return false;
    setBusy(false);
    if (!a.ok) { say({ tone: "bad", words: inWords(a.message, told.interactions.map((i) => i.id), told.roles.map((r) => r.name)) }); return false; }
    if (a.work) setWork(a.work);
    if (a.organization) onOrganization(a.organization);
    if (done) say({ tone: "ok", words: done });
    return true;
  };
  const start = async (terms: Record<string, unknown>): Promise<boolean> => {
    if (!open) return false;
    setBusy(true); say(null);
    const mine = ++turn.current, still = (): boolean => alive.current && mine === turn.current;
    const got = await startDuty({ id: o.id, institution: open.institution.institutionId }, terms, (words) => say({ tone: "wait", words, stop: () => { turn.current++; setBusy(false); say({ tone: "ok", words: "Not started. It is kept as a proposal." }); void load(); goTo({ duty: null }); } }), still);
    if (!still()) return true;
    setBusy(false);
    if (got.work) setWork(got.work);
    if (got.duty) goTo({ duty: got.duty, case: null });
    say({ tone: got.state === "started" ? "ok" : got.state === "proposed" ? "wait" : "bad", words: got.message });
    return got.state !== "refused";
  };
  const copies = work?.institutions.filter((i) => i.institution.status !== "retired") ?? [];
  const open = work?.institutions.find((i) => i.institution.institutionId === chosen) ?? copies.find(holds) ?? copies.find((i) => i.current) ?? copies[0] ?? null;
  const moving = open?.cases.some((c) => !c.ready && (c.status === "running" || c.steps.some((s) => s.status === "working"))) ?? false;
  useEffect(() => { if (!moving) return; const timer = setInterval(() => void load(), 5000); return () => clearInterval(timer); }, [moving, load]);
  if (lost) return <div className="org-first" role="alert"><p>{lost}</p><p className="org-quiet">What this team is doing is not known here until that works. Nothing you set up is lost.</p><button type="button" onClick={() => void load()}>Try again</button></div>;
  if (!work) return <div className="org-waiting" role="status">Asking Workbench how this team is…</div>;
  if (!work.connected) return <div className="org-first"><p>{work.words}</p><p className="org-quiet">Once Workbench is connected, people, AI experts and fixed checks can hold the roles you approved, and carry real cases through the steps.</p></div>;
  if (!open || setting) return <Assign teams={(work.teams ?? []).filter((t) => t.id !== open?.institution.institutionId)} base={base} busy={busy} {...(open ? { cancel: () => setSetting(false), from: open.institution.revisions.at(-1)!.bindings } : {})} propose={async (bindings) => { if (await send({ op: "propose", bindings })) { setSetting(false); choose(null); } }} />;
  const compare = (also?: readonly { system: string; text: string }[]) => send({ op: "records", institution: open.institution.institutionId, expected_rev: o.rev, ...(also ? { also } : {}) }, "Set beside the model. Look under Records.");
  const improve = async (): Promise<void> => {
    const a = (await change({ id: o.id, op: "improve", institution: open.institution.institutionId, expected_rev: o.rev }, "/work")) as unknown as Answer<{ organization: OrganizationView }>;
    if (!a.ok) { say({ tone: "bad", words: a.message }); return; }
    onOrganization(a.organization);
    const found = a.organization.improvements?.at(-1);
    say({ tone: "ok", words: found ? `${found.words}${found.plan ? " Look under Alternatives." : ""}` : "Nothing was found." });
  };
  const { institution } = open, bindings = institution.revisions.at(-1)!.bindings;
  // A working copy is always read against the model it was made from, which may be an earlier one.
  const model = open.model ?? base, steps = model.interactions.map((i) => i.id), roles = model.roles.map((r) => r.name);
  const version = (worldRef: string): string | number => (worldRef === base.world_ref ? o.approved!.version : o.earlier.find((e) => e.world_ref === worldRef)?.version ?? "an earlier one");
  const busyRole = (role: string): boolean => (!open.current && !open.model) || model.interactions.some((i) => i.performed_by === role), idle = bindings.filter((b) => !busyRole(b.role));
  return (
    <>
      {o.synthetic && <p className="org-quiet" data-standing="hypothetical">This is a made-up example. Nothing that is finished here happened in a real organization.</p>}
      {copies.length > 1 && <label className="org-copies">Working copy<select value={institution.institutionId} onChange={(e) => choose(e.target.value)}>{copies.map((c, n) => <option key={c.institution.institutionId} value={c.institution.institutionId}>{`Version ${version(c.institution.worldRef)}, ${c.institution.status === "active" ? "running" : "not started"}${copies.findIndex((x) => x.institution.worldRef === c.institution.worldRef) === n ? "" : ` (${n + 1})`}`}</option>)}</select></label>}
      {!open.current && <p className="org-quiet">This runs on version {version(institution.worldRef)} of the organization. You have approved a newer one since. <button type="button" onClick={() => setSetting(true)}>Set up the newer version</button></p>}
      {institution.status === "proposed" && <div className="org-approve"><h2>Ready to start?</h2>
        {open.plan.blockers.length > 0 ? <ul className="org-told">{open.plan.blockers.map((b) => <li key={b} data-blocks="true">{inWords(b, steps, roles)}</li>)}</ul> : <p>Nothing runs until you start it. AI experts here can read and answer. They cannot act outside Workbench.</p>}
        <p className="org-actions"><button type="button" className="primary" disabled={busy || !open.plan.canActivate || !open.current} onClick={() => void send({ op: "activate", institution: institution.institutionId, digest: institution.digest }, "Started. You can give it a case now.")}>Start it</button><button type="button" disabled={busy} onClick={() => setSetting(true)}>Change who does what</button></p></div>}
      {(institution.status === "active" || (work.duties?.length ?? 0) > 0) && <Duties key={`duties-${institution.institutionId}`} organization={o.id} title={o.title} work={work} open={open} model={model} busy={busy} send={send} start={start} />}
      <section aria-labelledby="org-cases">
        <div className="org-head"><h2 id="org-cases">Cases</h2>{institution.status === "active" && !giving && <button type="button" onClick={() => give(true)}>Give it a case</button>}</div>
        {giving && institution.status === "active" && <NewCase key={institution.institutionId} asked={factsFor(model, bindings)} busy={busy} cancel={() => give(false)} open={async (body) => { const ok = await send({ op: "open", institution: institution.institutionId, ...body }, "Started. You can follow it here."); if (ok) give(false); return ok; }} />}
        {open.cases.length === 0 && !giving && <p className="org-quiet">{institution.status === "active" ? "No case yet. One opens when a responsibility starts it, or when you give one." : "No case yet."}</p>}
        <Cases key={`cases-${institution.institutionId}`} cases={open.cases} duties={work.duties ?? []} draw={(c, first, name) => <Case key={c.caseId} c={c} name={name} base={model} asked={factsFor(model, institution.revisions.find((r) => r.revision === c.revision)?.bindings ?? bindings)} first={first} busy={busy} toNeeds={() => toNeeds({ case: c.caseId })} send={(body) => send({ institution: institution.institutionId, case: c.caseId, ...body })} />} />
        {open.cases.length > 0 && <p className="org-actions"><button type="button" disabled={busy} onClick={() => void compare()}>Set these cases beside the model</button>
          <button type="button" disabled={busy || !open.current} onClick={() => void improve()}>Look for a simpler way</button>
          <label className="org-file"><input type="file" accept=".csv,.jsonl,.ndjson,text/*" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; if (f) void f.text().then((text) => compare([{ system: slugOf(f.name.replace(/\.[^.]+$/, ""), "records"), text }])); e.target.value = ""; }} />Add what another system recorded about them</label></p>}
      </section>
      {ties}
      <section aria-labelledby="org-who"><h2 id="org-who">Who holds each role</h2><Holders key={institution.institutionId} teams={(work.teams ?? []).filter((t) => t.id !== institution.institutionId)} open={open} bindings={bindings.filter((b) => busyRole(b.role))} busy={busy} send={send} />{idle.length > 0 && <p className="org-quiet">{idle.length === 1 ? "One role has" : `${idle.length} roles have`} no step in this model: {idle.map((b) => personName(b.role)).join(", ")}.</p>}</section>
    </>
  );
}

function HolderFields({ role, value, set, teams }: { readonly teams: readonly Team[]; readonly role: string; readonly value: Holder; readonly set: (v: Holder) => void }): ReactNode {
  const check = value.substrate === "program";
  return <><td><select aria-label={`Who is ${personName(role)}`} value={value.substrate} onChange={(e) => { const substrate = e.target.value as Holder["substrate"]; set({ substrate, participant: substrate === "program" ? "facts.present" : substrate === "expert" ? personName(role) : substrate === "institution" ? teams[0]!.id : "", instructions: "" }); }}>{KINDS.filter(([k]) => k !== "institution" || teams.length > 0 || value.substrate === k).map(([k, words]) => <option key={k} value={k}>{words}</option>)}</select></td>
    <td>{value.substrate === "unassigned" ? null : value.substrate === "institution" ? <select aria-label={`Team for ${personName(role)}`} value={value.participant} onChange={(e) => set({ ...value, participant: e.target.value })}>{teams.map((t) => <option key={t.id} value={t.id}>{t.title} ({STANDING[t.standing]!.toLowerCase()})</option>)}</select> : check ? <select aria-label={`Check for ${personName(role)}`} value={value.participant} onChange={(e) => set({ ...value, participant: e.target.value })}>{CHECKS.map(([k, words]) => <option key={k} value={k}>{words}</option>)}</select> : <input aria-label={`Name for ${personName(role)}`} maxLength={100} value={value.participant} placeholder={value.substrate === "person" ? "Their name" : "What to call it"} onChange={(e) => set({ ...value, participant: e.target.value })} />}</td>
    <td>{(check || value.substrate === "expert") ? <input aria-label={`${check ? "What to check" : "Extra guidance"} for ${personName(role)}`} maxLength={4000} value={value.instructions} placeholder={check ? "risk, weight" : "Guidance, if any"} onChange={(e) => set({ ...value, instructions: e.target.value })} /> : value.substrate === "person" ? <input aria-label={`Sign-in actor id for ${personName(role)}`} maxLength={100} value={value.actorId ?? ""} placeholder="Sign-in actor id (optional)" onChange={(e) => set({ ...value, actorId: e.target.value })} /> : null}</td></>;
}
/** The facts a case needs: those the conditions ask about, and those a fixed check looks at. */
const factsFor = (base: Base, holders: readonly RoleHolder[]): readonly string[] => [...new Set([...Object.keys(factsAsked([base])), ...holders.filter((b) => b.substrate === "program").flatMap((b) => (b.participant === "facts.present" ? b.instructions.split(/[,\n]/) : [b.instructions.split(/[^\w]/)[0] ?? ""])).map((f) => f.trim())])].filter((f) => /^\w{1,60}$/.test(f));
const ready = (h: Holder): boolean => h.substrate === "unassigned" || (h.participant.trim() !== "" && (h.substrate !== "program" || h.instructions.trim() !== ""));

const cleanHolder = (h: Holder): Omit<Holder, "actorId"> & { readonly actorId?: string } => {
  const actorId = h.actorId?.trim() ?? "";
  const { actorId: _drop, ...rest } = h;
  return h.substrate === "person" && actorId !== "" ? { ...rest, actorId } : rest;
};

function Assign({ teams, base, busy, propose, cancel, from }: { readonly teams: readonly Team[]; readonly base: Base; readonly busy: boolean; readonly propose: (b: readonly RoleHolder[]) => Promise<void>; readonly cancel?: () => void; readonly from?: readonly RoleHolder[] }): ReactNode {
  const doing = base.roles.filter((r) => base.interactions.some((i) => i.performed_by === r.name));
  const [held, setHeld] = useState<Readonly<Record<string, Holder>>>(() => Object.fromEntries(base.roles.map((r) => { const b = from?.find((x) => x.role === r.name); return [r.name, b ? { substrate: b.substrate, participant: b.participant, ...(b.actorId ? { actorId: b.actorId } : {}), instructions: b.instructions } : { substrate: "unassigned", participant: "", instructions: "" }]; })));
  return (
    <form onSubmit={(e) => { e.preventDefault(); void propose(base.roles.map((r) => ({ role: r.name, ...cleanHolder(held[r.name]!), reason: "Chosen on the desk" }))); }}>
      <h2>Who does what?</h2>
      <p>Every role can be held by a person, an AI expert or a fixed check. You can change that later: the organization stays the same.</p>
      <div className="org-results"><table className="org-people"><thead><tr><th>Role</th><th>Held by</th><th /><th /></tr></thead><tbody>{doing.map((r) => <tr key={r.name}><th scope="row">{personName(r.name)}<br /><small>{base.interactions.filter((i) => i.performed_by === r.name).map((i) => readable(i.id)).join(", ")}</small></th><HolderFields teams={teams} role={r.name} value={held[r.name]!} set={(v) => setHeld({ ...held, [r.name]: v })} /></tr>)}</tbody></table></div>
      <p className="org-actions"><button type="submit" className="primary" disabled={busy || !doing.every((r) => ready(held[r.name]!))}>Set it up</button>{cancel && <button type="button" onClick={cancel}>Cancel</button>}</p>
    </form>
  );
}

function Holders({ open, bindings, busy, send, teams }: { readonly teams: readonly Team[]; readonly open: WorkingInstitution; readonly bindings: readonly RoleHolder[]; readonly busy: boolean; readonly send: (b: Record<string, unknown>, done?: string) => Promise<boolean> }): ReactNode {
  const [editing, edit] = useState<string | null>(null), [value, setValue] = useState<Holder>({ substrate: "person", participant: "", instructions: "" }), { institution } = open;
  const kind = (s: string): string => KINDS.find(([k]) => k === s)![1];
  return (
    <>
      <div className="org-results"><table className="org-people"><tbody>{bindings.map((b) => <tr key={b.role}><th scope="row">{personName(b.role)}</th>{editing === b.role ? <><HolderFields teams={teams} role={b.role} value={value} set={setValue} /><td><button type="button" disabled={busy || !ready(value)} onClick={() => void send({ op: "rebind", institution: institution.institutionId, expected_revision: institution.revision, binding: { role: b.role, ...cleanHolder(value), reason: "Changed on the desk" } }, `${personName(b.role)} is now ${teams.find((t) => t.id === value.participant)?.title ?? (value.participant || "nobody")}. Cases already open keep who they started with.`).then((ok) => { if (ok) edit(null); })}>Save</button> <button type="button" onClick={() => edit(null)}>Cancel</button></td></> : <><td>{b.substrate === "program" ? `Checks that ${CHECKS.find(([k]) => k === b.participant)?.[1] ?? "its rule holds"}` : b.substrate === "institution" ? teams.find((t) => t.id === b.participant)?.title ?? "Another team" : b.participant || "–"}</td><td>{kind(b.substrate)}</td><td>{institution.status !== "retired" && <button type="button" aria-label={`Change who is ${personName(b.role)}`} onClick={() => { edit(b.role); setValue({ substrate: b.substrate, participant: b.participant, ...(b.actorId ? { actorId: b.actorId } : {}), instructions: b.instructions }); }}>Change</button>}</td></>}</tr>)}</tbody></table></div>
      {institution.revisions.length > 1 && <details><summary>Changed {institution.revisions.length - 1} {institution.revisions.length === 2 ? "time" : "times"} since it was set up</summary><ul>{institution.revisions.slice(1).map((r, n) => <li key={r.revision}>{r.at.slice(0, 16).replace("T", " ")}: {r.bindings.filter((b) => { const was = institution.revisions[n]!.bindings.find((x) => x.role === b.role); return was?.participant !== b.participant || was?.substrate !== b.substrate; }).map((b) => `${personName(b.role)} is now ${b.substrate === "institution" ? teams.find((t) => t.id === b.participant)?.title ?? "another team" : b.participant || "nobody"}`).join(", ") || "guidance changed"}</li>)}</ul></details>}
    </>
  );
}

function NewCase({ asked, busy, open, cancel }: { readonly cancel: () => void; readonly asked: readonly string[]; readonly busy: boolean; readonly open: (b: Record<string, unknown>) => Promise<boolean> }): ReactNode {
  const [text, setText] = useState(""), [facts, setFacts] = useState<Readonly<Record<string, string>>>({}), [until, setUntil] = useState("");
  return (
    <form className="org-draw" aria-label="New case" onSubmit={(e) => { e.preventDefault(); const given = Object.fromEntries(Object.entries(facts).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : v.trim()])); void open({ text: text.trim(), facts: given, done_when: until.split("\n").map((l) => l.trim()).filter(Boolean) }).then((ok) => { if (ok) { setText(""); setFacts({}); } }); }}>
      <label>What needs doing<textarea autoFocus required rows={3} maxLength={8000} value={text} onChange={(e) => setText(e.target.value)} /></label>
      {asked.map((f) => <label key={f}>{readable(f)}<input maxLength={300} value={facts[f] ?? ""} onChange={(e) => setFacts({ ...facts, [f]: e.target.value })} placeholder="Leave empty if you do not know" /></label>)}
      <label>It is done when<textarea rows={2} value={until} onChange={(e) => setUntil(e.target.value)} placeholder="One on each line" /></label>
      <p className="org-actions"><button type="submit" className="primary" disabled={busy || !text.trim()}>Start the case</button><button type="button" onClick={cancel}>Cancel</button></p>
    </form>
  );
}

const CASES = 8;
/** Cases by what they are about. The ones of one responsibility share their words, so what set each off tells them apart. */
function Cases({ cases, duties, draw }: { readonly cases: readonly WorkCase[]; readonly duties: NonNullable<WorkView["duties"]>; readonly draw: (c: WorkCase, first: boolean, name: { readonly title: string; readonly of: string | null }) => ReactNode }): ReactNode {
  const place = usePlace(), [upTo, setUpTo] = useState(CASES), latest = cases.toReversed(), at = latest.findIndex((c) => c.caseId === place.case), shown = latest.slice(0, Math.max(upTo, at + 1));
  const from = new Map(duties.flatMap((d) => d.episodes.map((e) => [e.caseId, { duty: d, why: e.why }] as const)));
  const known = (c: WorkCase): string => Object.entries(c.facts).slice(0, 2).map(([k, v]) => `${k.replace(/_/g, " ")} ${v === true ? "yes" : v === false ? "no" : v}`).join(", ");
  const name = (c: WorkCase) => { const e = from.get(c.caseId), why = e?.why ?? /Why now: (.+?)(?:\n|$)/.exec(c.text)?.[1]; return why ? { title: [whyWords(why).replace(/\.$/, ""), known(c)].filter(Boolean).join(": "), of: e?.duty.terms.title ?? null } : { title: c.text.length > 90 ? `${c.text.slice(0, 88).replace(/\s+\S*$/, "")}…` : c.text, of: null }; };
  return <>{shown.map((c, n) => draw(c, n === 0, name(c)))}{latest.length > shown.length && <p className="org-actions"><button type="button" onClick={() => setUpTo(shown.length + 20)}>Show earlier cases ({latest.length - shown.length})</button></p>}</>;
}

function Case({ c, name, toNeeds, base, asked, first, busy, send }: { readonly name: { readonly title: string; readonly of: string | null }; readonly toNeeds: () => void; readonly c: WorkCase; readonly base: Base; readonly asked: readonly string[]; readonly first: boolean; readonly busy: boolean; readonly send: (b: Record<string, unknown>) => Promise<boolean> }): ReactNode {
  const waiting = c.steps.find((s) => s.answers.length > 0), [picked, pick] = useState<string | null>(null), place = usePlace(), row = useRef<HTMLDetailsElement>(null), wanted = place.case === c.caseId, /** The latest one is open by itself until the person opens or closes one. */ auto = first && place.case === null && c.status !== "done", yours = waiting !== undefined || c.status === "stopped";
  useEffect(() => { if (wanted) row.current?.scrollIntoView({ block: "start" }); }, [wanted]);
  const shown = c.steps.find((s) => s.interaction === (picked ?? waiting?.interaction)) ?? c.steps.findLast((s) => s.output) ?? c.steps[0]!, ids = base.interactions.map((i) => i.id), roles = base.roles.map((r) => r.name);
  const missing = asked.filter((f) => !Object.hasOwn(c.facts, f)), [facts, setFacts] = useState<Readonly<Record<string, string>>>({});
  return (
    <details ref={row} id={`case-${c.caseId}`} className="org-case" open={wanted || auto} onToggle={(e) => { const now = e.currentTarget.open; if (now !== wanted && !(now && auto)) goTo({ case: now ? c.caseId : "" }); }}><summary><b>{name.title}</b> <span className="org-state" data-tone={c.status === "done" ? "calm" : c.status === "running" && !c.ready ? "good" : c.status === "stopped" ? "bad" : "wait"}>{c.ready ? "The experts have stopped. It is your turn" : CASE[c.status]}</span><small>{name.of ? `${name.of}, ` : ""}{when(c.openedAt)}</small></summary>
      {yours && <p className="org-yours"><span>{waiting ? `“${readable(waiting.interaction)}” waits for an answer.` : "This stopped. It can be tried again or left."}</span> <button type="button" className="primary" onClick={toNeeds}>Answer it in Needs You</button></p>}
      {c.reason && !waiting && <p className="org-quiet">{inWords(c.reason, ids, roles)}</p>}
      <Lanes institution={base} selected={shown.interaction} onSelect={pick} label={`Steps of this case`} mark={(id) => { const s = c.steps.find((x) => x.interaction === id); return s ? { tone: s.status === "done" ? "ok" : s.status === "failed" ? "bad" : s.status === "working" ? "new" : "wait", words: STATE[s.status] } : null; }} />
      <div className="org-inside"><h3>{readable(shown.interaction)}</h3>
        <p className="org-quiet">{shown.substrate === "program" ? "A fixed check" : shown.substrate === "institution" ? "Another team" : shown.participant || "Nobody"} as {personName(shown.role)} · {STATE[shown.status]}{shown.verdict ? `, and says the work ${shown.verdict === "holds" ? "holds up" : "does not hold up"}` : ""}{shown.tokens ? ` · ${shown.tokens} tokens` : ""}</p>
        {shown.output && <pre>{shown.output}</pre>}{shown.note && (!shown.output || shown.substrate === "institution") && <p>{inWords(shown.note, ids, roles)}</p>}
        {shown.assignmentId && <p><a href={`/workbench/#trajectories/${encodeURIComponent(shown.assignmentId.includes(":") ? shown.assignmentId : `assignment:${shown.assignmentId}`)}`} target="_blank" rel="noreferrer">Everything it did, in Workbench</a></p>}
      </div>
      {missing.length > 0 && c.status !== "done" && <p className="org-edit">{missing.map((f) => <input key={f} aria-label={readable(f)} placeholder={readable(f)} value={facts[f] ?? ""} onChange={(e) => setFacts({ ...facts, [f]: e.target.value })} />)}<button type="button" disabled={busy || !Object.values(facts).some((v) => v.trim())} onClick={() => void send({ op: "advance", facts: Object.fromEntries(Object.entries(facts).filter(([, v]) => v.trim())) })}>Add what is missing</button></p>}
      {c.ready && <p className="org-actions"><button type="button" className="primary" disabled={busy} onClick={() => void send({ op: "advance", facts: {} })}>Carry on with what came back</button></p>}
    </details>
  );
}
