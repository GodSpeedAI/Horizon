/** @jsxImportSource react */
/** The approved organization doing work: who holds each role, and each case step by step with what came back. */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { RoleHolder, Team, WorkCase, WorkingInstitution, WorkView } from "../../../capabilities/organization-work.ts";
import { ask, change, type Answer, type OrganizationView } from "./client.ts";
import { Duties } from "./Duties.tsx";
import { Lanes } from "./Lanes.tsx";
import { slugOf } from "./names.ts";
import { factsAsked } from "./scenario.ts";
import { inWords, personName, readable } from "./words.ts";

const KINDS = [["person", "A person"], ["expert", "An AI expert"], ["program", "A fixed check"], ["institution", "Another team"], ["unassigned", "Nobody yet"]] as const;
type Base = NonNullable<OrganizationView["approved"]>["institution"];
type Holder = { substrate: RoleHolder["substrate"]; participant: string; instructions: string };
const CHECKS = [["facts.present", "these facts are given"], ["facts.compare", "this comparison is true"]] as const;
const STATE = { pending: "Not yet", waiting: "Waiting for you", working: "Working", done: "Done", skipped: "Not needed", failed: "Did not pass" } as const;
const CASE = { running: "Under way", waiting: "Waiting for you", stopped: "Stopped", done: "Finished" } as const;
const ANSWERS: Readonly<Record<string, string>> = { do: "It applies, do it", skip: "It does not apply", holds: "It holds up", fails: "It does not hold up", done: "Done", refused: "I will not do this" };

export function AtWork({ o, say, onOrganization }: { readonly o: OrganizationView; readonly say: (s: { tone: "ok" | "bad" | "wait"; words: string } | null) => void; readonly onOrganization: (o: OrganizationView) => void }): ReactNode {
  const [work, setWork] = useState<WorkView | null>(null), [lost, setLost] = useState(""), [busy, setBusy] = useState(false), [chosen, choose] = useState<string | null>(null), [setting, setSetting] = useState(false);
  const base = o.approved!.institution;
  const load = useCallback(async () => { const a = await ask<WorkView>(`/work?id=${encodeURIComponent(o.id)}`); if (a.ok) { setWork(a); setLost(""); } else setLost(a.message); }, [o.id]);
  useEffect(() => { void load(); }, [load]);
  const send = async (body: Record<string, unknown>, done?: string): Promise<boolean> => {
    const told = open?.model ?? base;
    setBusy(true); say(null);
    const a = (await change({ id: o.id, ...body }, "/work")) as unknown as Answer<{ work?: WorkView; organization?: OrganizationView }>;
    setBusy(false);
    if (!a.ok) { say({ tone: /^Confirm this on/.test(a.message) ? "wait" : "bad", words: inWords(a.message, told.interactions.map((i) => i.id), told.roles.map((r) => r.name)) }); return false; }
    if (a.work) setWork(a.work);
    if (a.organization) onOrganization(a.organization);
    if (done) say({ tone: "ok", words: done });
    return true;
  };
  const copies = work?.institutions.filter((i) => i.institution.status !== "retired") ?? [];
  const open = work?.institutions.find((i) => i.institution.institutionId === chosen) ?? copies.find((i) => i.current) ?? copies[0] ?? null;
  const moving = open?.cases.some((c) => !c.ready && (c.status === "running" || c.steps.some((s) => s.status === "working"))) ?? false;
  useEffect(() => { if (!moving) return; const timer = setInterval(() => void load(), 5000); return () => clearInterval(timer); }, [moving, load]);
  if (lost) return <div className="org-first"><p>{lost}</p><button type="button" onClick={() => void load()}>Try again</button></div>;
  if (!work) return <p className="empty">Asking Workbench…</p>;
  if (!work.connected) return <div className="org-first"><h2>Put it to work</h2><p>{work.words}</p><p className="org-quiet">Once Workbench is connected, people, AI experts and fixed checks can hold the roles you approved, and carry real cases through the steps.</p></div>;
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
      {copies.length > 1 && <label className="org-copies">Working copy<select value={institution.institutionId} onChange={(e) => choose(e.target.value)}>{copies.map((c, n) => <option key={c.institution.institutionId} value={c.institution.institutionId}>{`Version ${version(c.institution.worldRef)}, ${c.institution.status === "active" ? "running" : "not started"}${copies.findIndex((x) => x.institution.worldRef === c.institution.worldRef) === n ? "" : ` (${n + 1})`}`}</option>)}</select></label>}
      {!open.current && <p className="org-quiet">This runs on version {version(institution.worldRef)} of the organization. You have approved a newer one since. <button type="button" onClick={() => setSetting(true)}>Set up the newer version</button></p>}
      {institution.status === "proposed" && <div className="org-approve"><h2>Ready to start?</h2>
        {open.plan.blockers.length > 0 ? <ul className="org-told">{open.plan.blockers.map((b) => <li key={b} data-blocks="true">{inWords(b, steps, roles)}</li>)}</ul> : <p>Nothing runs until you start it. AI experts here can read and answer. They cannot act outside Workbench.</p>}
        <p className="org-actions"><button type="button" className="primary" disabled={busy || !open.plan.canActivate || !open.current} onClick={() => void send({ op: "activate", institution: institution.institutionId, digest: institution.digest }, "Started. You can give it a case now.")}>Start it</button><button type="button" disabled={busy} onClick={() => setSetting(true)}>Change who does what</button></p></div>}
      <div className="org-two">
        <section aria-labelledby="org-who"><h2 id="org-who">Who holds each role</h2><Holders key={institution.institutionId} teams={(work.teams ?? []).filter((t) => t.id !== institution.institutionId)} open={open} bindings={bindings.filter((b) => busyRole(b.role))} busy={busy} send={send} />{idle.length > 0 && <p className="org-quiet">{idle.length === 1 ? "One role has" : `${idle.length} roles have`} no step in this model: {idle.map((b) => personName(b.role)).join(", ")}.</p>}</section>
        {institution.status === "active" && <NewCase key={institution.institutionId} asked={factsFor(model, bindings)} busy={busy} open={(body) => send({ op: "open", institution: institution.institutionId, ...body })} />}
      </div>
      {(institution.status === "active" || (work.duties?.length ?? 0) > 0) && <Duties key={`duties-${institution.institutionId}`} work={work} open={open} model={model} busy={busy} send={send} />}
      {open.cases.length > 0 && <section aria-labelledby="org-cases"><h2 id="org-cases">Cases</h2>{open.cases.toReversed().map((c, n) => <Case key={c.caseId} c={c} base={model} asked={factsFor(model, institution.revisions.find((r) => r.revision === c.revision)?.bindings ?? bindings)} first={n === 0} busy={busy} send={(body) => send({ institution: institution.institutionId, case: c.caseId, ...body })} />)}
        <p className="org-actions"><button type="button" disabled={busy} onClick={() => void compare()}>Set these cases beside the model</button>
          <button type="button" disabled={busy || !open.current} onClick={() => void improve()}>Look for a simpler way</button>
          <label className="org-file"><input type="file" accept=".csv,.jsonl,.ndjson,text/*" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; if (f) void f.text().then((text) => compare([{ system: slugOf(f.name.replace(/\.[^.]+$/, ""), "records"), text }])); e.target.value = ""; }} />Add what another system recorded about them</label></p></section>}
    </>
  );
}

function HolderFields({ role, value, set, teams }: { readonly teams: readonly Team[]; readonly role: string; readonly value: Holder; readonly set: (v: Holder) => void }): ReactNode {
  const check = value.substrate === "program";
  return <><td><select aria-label={`Who is ${personName(role)}`} value={value.substrate} onChange={(e) => { const substrate = e.target.value as Holder["substrate"]; set({ substrate, participant: substrate === "program" ? "facts.present" : substrate === "expert" ? personName(role) : substrate === "institution" ? teams[0]!.id : "", instructions: "" }); }}>{KINDS.filter(([k]) => k !== "institution" || teams.length > 0 || value.substrate === k).map(([k, words]) => <option key={k} value={k}>{words}</option>)}</select></td>
    <td>{value.substrate === "unassigned" ? null : value.substrate === "institution" ? <select aria-label={`Team for ${personName(role)}`} value={value.participant} onChange={(e) => set({ ...value, participant: e.target.value })}>{teams.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}</select> : check ? <select aria-label={`Check for ${personName(role)}`} value={value.participant} onChange={(e) => set({ ...value, participant: e.target.value })}>{CHECKS.map(([k, words]) => <option key={k} value={k}>{words}</option>)}</select> : <input aria-label={`Name for ${personName(role)}`} maxLength={100} value={value.participant} placeholder={value.substrate === "person" ? "Their name" : "What to call it"} onChange={(e) => set({ ...value, participant: e.target.value })} />}</td>
    <td>{(check || value.substrate === "expert") && <input aria-label={`${check ? "What to check" : "Extra guidance"} for ${personName(role)}`} maxLength={4000} value={value.instructions} placeholder={check ? "risk, weight" : "Guidance, if any"} onChange={(e) => set({ ...value, instructions: e.target.value })} />}</td></>;
}
/** The facts a case needs: those the conditions ask about, and those a fixed check looks at. */
const factsFor = (base: Base, holders: readonly RoleHolder[]): readonly string[] => [...new Set([...Object.keys(factsAsked([base])), ...holders.filter((b) => b.substrate === "program").flatMap((b) => (b.participant === "facts.present" ? b.instructions.split(/[,\n]/) : [b.instructions.split(/[^\w]/)[0] ?? ""])).map((f) => f.trim())])].filter((f) => /^\w{1,60}$/.test(f));
const ready = (h: Holder): boolean => h.substrate === "unassigned" || (h.participant.trim() !== "" && (h.substrate !== "program" || h.instructions.trim() !== ""));

function Assign({ teams, base, busy, propose, cancel, from }: { readonly teams: readonly Team[]; readonly base: Base; readonly busy: boolean; readonly propose: (b: readonly RoleHolder[]) => Promise<void>; readonly cancel?: () => void; readonly from?: readonly RoleHolder[] }): ReactNode {
  const doing = base.roles.filter((r) => base.interactions.some((i) => i.performed_by === r.name));
  const [held, setHeld] = useState<Readonly<Record<string, Holder>>>(() => Object.fromEntries(base.roles.map((r) => { const b = from?.find((x) => x.role === r.name); return [r.name, b ? { substrate: b.substrate, participant: b.participant, instructions: b.instructions } : { substrate: "unassigned", participant: "", instructions: "" }]; })));
  return (
    <form onSubmit={(e) => { e.preventDefault(); void propose(base.roles.map((r) => ({ role: r.name, ...held[r.name]!, reason: "Chosen on the desk" }))); }}>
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
      <div className="org-results"><table className="org-people"><tbody>{bindings.map((b) => <tr key={b.role}><th scope="row">{personName(b.role)}</th>{editing === b.role ? <><HolderFields teams={teams} role={b.role} value={value} set={setValue} /><td><button type="button" disabled={busy || !ready(value)} onClick={() => void send({ op: "rebind", institution: institution.institutionId, expected_revision: institution.revision, binding: { role: b.role, ...value, reason: "Changed on the desk" } }, `${personName(b.role)} is now ${teams.find((t) => t.id === value.participant)?.title ?? (value.participant || "nobody")}. Cases already open keep who they started with.`).then((ok) => { if (ok) edit(null); })}>Save</button> <button type="button" onClick={() => edit(null)}>Cancel</button></td></> : <><td>{b.substrate === "program" ? `Checks that ${CHECKS.find(([k]) => k === b.participant)?.[1] ?? "its rule holds"}` : b.substrate === "institution" ? teams.find((t) => t.id === b.participant)?.title ?? "Another team" : b.participant || "–"}</td><td>{kind(b.substrate)}</td><td>{institution.status !== "retired" && <button type="button" aria-label={`Change who is ${personName(b.role)}`} onClick={() => { edit(b.role); setValue({ substrate: b.substrate, participant: b.participant, instructions: b.instructions }); }}>Change</button>}</td></>}</tr>)}</tbody></table></div>
      {institution.revisions.length > 1 && <details><summary>Changed {institution.revisions.length - 1} {institution.revisions.length === 2 ? "time" : "times"} since it was set up</summary><ul>{institution.revisions.slice(1).map((r, n) => <li key={r.revision}>{r.at.slice(0, 16).replace("T", " ")}: {r.bindings.filter((b) => { const was = institution.revisions[n]!.bindings.find((x) => x.role === b.role); return was?.participant !== b.participant || was?.substrate !== b.substrate; }).map((b) => `${personName(b.role)} is now ${b.substrate === "institution" ? teams.find((t) => t.id === b.participant)?.title ?? "another team" : b.participant || "nobody"}`).join(", ") || "guidance changed"}</li>)}</ul></details>}
    </>
  );
}

function NewCase({ asked, busy, open }: { readonly asked: readonly string[]; readonly busy: boolean; readonly open: (b: Record<string, unknown>) => Promise<boolean> }): ReactNode {
  const [text, setText] = useState(""), [facts, setFacts] = useState<Readonly<Record<string, string>>>({}), [until, setUntil] = useState("");
  return (
    <form className="org-draw" aria-label="New case" onSubmit={(e) => { e.preventDefault(); const given = Object.fromEntries(Object.entries(facts).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : v.trim()])); void open({ text: text.trim(), facts: given, done_when: until.split("\n").map((l) => l.trim()).filter(Boolean) }).then((ok) => { if (ok) { setText(""); setFacts({}); } }); }}>
      <h2>Give it a case</h2>
      <label>What needs doing<textarea required rows={3} maxLength={8000} value={text} onChange={(e) => setText(e.target.value)} /></label>
      {asked.map((f) => <label key={f}>{readable(f)}<input maxLength={300} value={facts[f] ?? ""} onChange={(e) => setFacts({ ...facts, [f]: e.target.value })} placeholder="Leave empty if you do not know" /></label>)}
      <label>It is done when<textarea rows={2} value={until} onChange={(e) => setUntil(e.target.value)} placeholder="One on each line" /></label>
      <p className="org-actions"><button type="submit" className="primary" disabled={busy || !text.trim()}>Start the case</button></p>
    </form>
  );
}

function Case({ c, base, asked, first, busy, send }: { readonly c: WorkCase; readonly base: Base; readonly asked: readonly string[]; readonly first: boolean; readonly busy: boolean; readonly send: (b: Record<string, unknown>) => Promise<boolean> }): ReactNode {
  const waiting = c.steps.find((s) => s.answers.length > 0), [picked, pick] = useState<string | null>(null), [note, setNote] = useState("");
  const shown = c.steps.find((s) => s.interaction === (picked ?? waiting?.interaction)) ?? c.steps.findLast((s) => s.output) ?? c.steps[0]!, ids = base.interactions.map((i) => i.id), roles = base.roles.map((r) => r.name);
  const missing = asked.filter((f) => !Object.hasOwn(c.facts, f)), [facts, setFacts] = useState<Readonly<Record<string, string>>>({});
  return (
    <details id={`case-${c.caseId}`} className="org-case" open={first}><summary><b>{c.text.replace(/^(.{0,88}\S)\s.*$/s, (all, start: string) => (all.length > 90 ? `${start}…` : all))}</b> <span>{c.ready ? "The experts have stopped. It is your turn" : CASE[c.status]}</span></summary>
      {c.reason && <p className="org-quiet">{inWords(c.reason, ids, roles)}</p>}
      <Lanes institution={base} selected={shown.interaction} onSelect={pick} label={`Steps of this case`} mark={(id) => { const s = c.steps.find((x) => x.interaction === id); return s ? { tone: s.status === "done" ? "ok" : s.status === "failed" ? "bad" : s.status === "working" ? "new" : "wait", words: STATE[s.status] } : null; }} />
      <div className="org-card"><h3>{readable(shown.interaction)}</h3>
        <p className="org-quiet">{shown.substrate === "program" ? "A fixed check" : shown.substrate === "institution" ? "Another team" : shown.participant || "Nobody"} as {personName(shown.role)} · {STATE[shown.status]}{shown.verdict ? `, and says the work ${shown.verdict === "holds" ? "holds up" : "does not hold up"}` : ""}{shown.tokens ? ` · ${shown.tokens} tokens` : ""}</p>
        {shown.output && <pre>{shown.output}</pre>}{shown.note && (!shown.output || shown.substrate === "institution") && <p>{inWords(shown.note, ids, roles)}</p>}
        {shown.answers.length > 0 && <><label className="org-note">Your note<textarea rows={2} maxLength={4000} value={note} onChange={(e) => setNote(e.target.value)} /></label><p className="org-actions">{shown.answers.map((a) => <button key={a} type="button" disabled={busy} onClick={() => void send({ op: "decide", step: shown.interaction, decision: a, note, ...(shown.digest ? { digest: shown.digest } : {}) }).then((ok) => { if (ok) { setNote(""); pick(null); } })}>{ANSWERS[a] ?? a}</button>)}</p></>}
      </div>
      {missing.length > 0 && c.status !== "done" && <p className="org-edit">{missing.map((f) => <input key={f} aria-label={readable(f)} placeholder={readable(f)} value={facts[f] ?? ""} onChange={(e) => setFacts({ ...facts, [f]: e.target.value })} />)}<button type="button" disabled={busy || !Object.values(facts).some((v) => v.trim())} onClick={() => void send({ op: "advance", facts: Object.fromEntries(Object.entries(facts).filter(([, v]) => v.trim())) })}>Add what is missing</button></p>}
      {(c.ready || c.status === "stopped") && <p className="org-actions"><button type="button" className="primary" disabled={busy} onClick={() => void send({ op: "advance", facts: {} })}>{c.status === "stopped" ? "Try the stopped step again" : "Carry on with what came back"}</button></p>}
    </details>
  );
}
