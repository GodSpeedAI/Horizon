/** @jsxImportSource react */
/** What the organization answers for: which rules are in force, what is owed on them, and how fresh the evidence is. */
import { useEffect, useState, type ReactNode } from "react";
import { Hidden, seen } from "./hidden.ts";
import type { AssuranceAnswer, AssuranceState, AssuredPack, WorkChain } from "../../adapters/workshop-assurance.ts";

const MODE = { audit: "Only notes", approval: "Asks a person", enforce: "Refuses" } as const, STANDS = { holding: "Holds", due: "Due", broken: "Broken", noted: "Only noted", off: "Off" } as const;
const SPEAKS = { supported: "supported", partial: "partly", human: "need a person", unmapped: "nothing here speaks to" } as const, SAID: Readonly<Record<string, string>> = { refused: "Refused", asked: "Asked a person", "allowed-by-person": "Allowed by a person", noted: "Noted" };
const day = (iso: string): string => new Date(iso.length === 10 ? `${iso}T12:00:00` : iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
export const ago = (iso: string, now = Date.now()): string => { const h = Math.max(0, (now - Date.parse(iso)) / 3_600_000); return h < 1 ? "less than an hour ago" : h < 24 ? `${Math.floor(h)} h ago` : h < 48 ? "yesterday" : `${Math.floor(h / 24)} days ago`; };
const open = (at: string): string => `/workbench/#assurance/${encodeURIComponent(at)}`;

const many = (c: { readonly asked: readonly { readonly ids: readonly string[] }[] }): number => c.asked.reduce((n, x) => n + x.ids.length, 0);
/** One control can stand in several packs. It is owed once, and answers all of them. */
export function owed(packs: readonly AssuredPack[]): readonly { readonly id: string; readonly title: string; readonly words: string; readonly standing: "broken" | "due"; readonly asked: readonly { readonly pack: string; readonly ids: readonly string[] }[]; readonly by: string }[] {
  const all = new Map<string, { id: string; title: string; words: string; standing: "broken" | "due"; asked: { pack: string; ids: string[] }[]; by: string }>();
  for (const p of packs) for (const c of p.missing ? [] : p.controls) {
    if (c.standing !== "broken" && c.standing !== "due") continue;
    const had = all.get(c.id), refs = p.requirements.filter((r) => r.controls.includes(c.id) && r.coverage !== "inapplicable").map((r) => r.id), asked = refs.length ? [{ pack: p.title, ids: refs }] : [];
    if (had) { had.asked.push(...asked); if (c.standing === "broken") { had.standing = "broken"; had.words = c.words; } } else all.set(c.id, { id: c.id, title: c.title, words: c.words, standing: c.standing, asked, by: p.by });
  }
  return [...all.values()].sort((a, b) => Number(b.standing === "broken") - Number(a.standing === "broken") || many(b) - many(a));
}
/** Each control once, as it stands where it stands worst, with the evidence of that. */
export function standings(packs: readonly AssuredPack[]): readonly AssuredPack["controls"][number][] {
  const worst = ["broken", "due", "noted", "holding"], all = new Map<string, AssuredPack["controls"][number]>();
  for (const p of packs) for (const c of p.missing ? [] : p.controls) { const had = all.get(c.id); if (c.standing !== "off" && (!had || worst.indexOf(c.standing) < worst.indexOf(had.standing))) all.set(c.id, c); }
  return [...all.values()];
}
/** Duties with a date still to come, soonest first. */
export const coming = (packs: readonly AssuredPack[], now = new Date().toISOString().slice(0, 10)): readonly { readonly when: string; readonly pack: string; readonly ids: readonly string[] }[] => {
  const by = new Map<string, { when: string; pack: string; ids: string[] }>();
  for (const p of packs) for (const r of p.missing ? [] : p.requirements) if (r.from && r.from > now && r.coverage !== "inapplicable") { const k = `${r.from} ${p.id}`, had = by.get(k); if (had) had.ids.push(r.id); else by.set(k, { when: r.from, pack: p.title, ids: [r.id] }); }
  return [...by.values()].sort((a, b) => a.when.localeCompare(b.when));
};

const PART = { goal: "Goal", rules: "Rules", work: "Work", evidence: "Evidence", kept: "Kept" } as const, LINK = { holds: ["holding", "Holds"], broken: ["broken", "Does not hold"], open: ["due", "Not shown yet"] } as const;
/** Work followed from its goal to what was kept. The first gap says where the organization cannot yet answer for it. */
export function Work({ work }: { readonly work: NonNullable<AssuranceState["work"]> }): ReactNode {
  const rank = (c: WorkChain): number => ["broken", "open", "holds"].indexOf(c.state), loose = (c: WorkChain): boolean => c.id.startsWith("terminal:") && c.state === "open" && c.links.some((l) => l.part === "goal" && l.state === "open");
  const all = work.chains.filter((c) => !loose(c)).sort((a, b) => rank(a) - rank(b)), aside = work.chains.length - all.length;
  if (!work.chains.length) return null;
  return <><h3>From goal to what was kept</h3>
    {all.length > 0 && <table className="assured-work"><thead><tr><th scope="col">Work</th>{Object.values(PART).map((p) => <th key={p} scope="col">{p}</th>)}</tr></thead><tbody>{all.map((c) => <tr key={c.id}>
      <th scope="row"><a href={open(`chain:${c.id}`)} target="_blank" rel="noreferrer">{c.title}</a><small>{c.words}{c.by.length ? ` By ${[...new Set(c.by.map((b) => (b.how === "outside agent" ? `${b.name} (outside agent)` : b.how === "person" ? "a person" : b.name)))].join(", ")}.` : ""}</small></th>
      {c.links.map((l) => <td key={l.part} title={l.words}><i className={`assured-dot is-${LINK[l.state][0]}`} aria-hidden="true" /><span>{PART[l.part]}: {LINK[l.state][1]}</span></td>)}</tr>)}</tbody></table>}
    {aside > 0 && <p className="assured-quiet">{aside === 1 ? "One terminal has" : `${aside} terminals have`} commands that nobody tied to any work.</p>}
    {work.more > 0 && <p className="assured-quiet">{work.more} older in Workbench.</p>}</>;
}

export function Assurance(): ReactNode {
  const [a, setA] = useState<AssuranceState>(), [problem, setProblem] = useState(""), [again, setAgain] = useState(0);
  useEffect(() => {
    let on = true, last = 0;
    const read = async (): Promise<void> => {
      const mine = ++last; // an answer that comes after a later one was asked for is not shown
      try { const reply = seen(await fetch("/desk/assurance", { credentials: "same-origin" })); const x = (await reply.json().catch(() => ({ state: "stopped", message: "The desk did not answer. Try again." }))) as AssuranceAnswer; if (x.state === "stopped") throw new Error(x.message); if (on && mine === last) { setA(x.assurance); setProblem(""); } }
      catch (e) { if (on && e instanceof Hidden) { last++; setA(undefined); } // a no also ends what was asked for after it
        if (on && (mine === last || e instanceof Hidden)) setProblem(e instanceof Error ? e.message : String(e)); }
    };
    void read(); const timer = setInterval(() => { if (!document.hidden) void read(); }, 30_000);
    return () => { on = false; clearInterval(timer); };
  }, [again]);
  return <section className="assured" aria-labelledby="assured-title"><header><h2 id="assured-title">What agents must keep to</h2><a href={open("rules")} target="_blank" rel="noreferrer">Open in Workbench</a></header>
    {problem ? <p role={a ? "status" : "alert"} className="assured-quiet">{a ? `This is from ${ago(a.asOf)}. ${problem}` : problem} <button type="button" onClick={() => setAgain((n) => n + 1)}>Try again</button></p> : null}
    {a ? <AssuranceBoard a={a} /> : !problem && <p role="status" className="assured-quiet">Reading the rules…</p>}</section>;
}
export function AssuranceBoard({ a }: { readonly a: AssuranceState }): ReactNode {
  const work = a.work ? <Work work={a.work} /> : <p className="assured-quiet">The work itself could not be followed just now.</p>;
  if (!a.installed.length) return <><p className="assured-quiet">No rules are in force. Turn on a pack in Workbench, and what is owed on it appears here.</p>{work}</>;
  const due = owed(a.installed), dates = coming(a.installed);
  return <>
    <table><thead><tr><th scope="col">Rules</th><th scope="col">Where</th><th scope="col">When broken</th><th scope="col">Asked for</th><th scope="col">Answers for it</th></tr></thead><tbody>{a.installed.map((p) => {
      const n = (k: keyof typeof SPEAKS) => (p.missing ? 0 : p.requirements.filter((r) => r.coverage === k).length);
      return <tr key={p.id}><th scope="row">{p.title}<small title={p.hash}>{p.version}</small></th><td>{p.scope.name ?? p.scope.kind}</td><td>{MODE[p.mode]}{p.mandatory ? ", mandatory" : ""}</td><td>{p.missing ? "Its content is missing" : (Object.keys(SPEAKS) as (keyof typeof SPEAKS)[]).filter(n).map((k) => `${n(k)} ${SPEAKS[k]}`).join(", ")}</td><td>{p.by}<small>since {day(p.at)}</small></td></tr>; })}</tbody></table>
    {work}
    <h3>{due.length ? `Owed (${due.length})` : "Nothing is owed"}</h3>
    {due.length > 0 && <ul>{due.map((c) => <li key={c.id}><i className={`assured-dot is-${c.standing}`} aria-hidden="true" /><div><b>{c.title}</b><p>{c.words}</p>{c.asked.length > 0 && <small>{c.asked.map((x) => `${x.pack}: ${x.ids.join(", ")}`).join("; ")}</small>}</div><em>{STANDS[c.standing]}</em></li>)}</ul>}
    {a.proposals.length > 0 && <><h3>Changes that wait for a decision</h3><ul>{a.proposals.map((p) => <li key={p.id}><i className="assured-dot is-due" aria-hidden="true" /><div><b>{p.effect}</b><p>{p.by.replace(/^wb-agent:/, "")}: “{p.why}”</p></div><a href={open("rules")} target="_blank" rel="noreferrer">Decide</a></li>)}</ul></>}
    <details><summary>Evidence and its age</summary><ul>{standings(a.installed).map((c) => <li key={c.id}><i className={`assured-dot is-${c.standing}`} aria-hidden="true" /><div><b>{c.title}</b><p>{c.proof[0] ? `${c.proof[0].words}, ${ago(c.proof[0].at)}` : c.words}</p></div><em>{STANDS[c.standing]}</em></li>)}</ul></details>
    {dates.length > 0 && <details><summary>Duties that start later ({dates.length} {dates.length === 1 ? "date" : "dates"})</summary><ul>{dates.map((d) => <li key={d.when + d.pack}><span>{day(d.when)}</span><div><b>{d.pack}</b><p>{d.ids.join(", ")}</p></div></li>)}</ul></details>}
    {a.decisions.length > 0 && <details><summary>What the rules said last ({a.decisions.length})</summary><ul>{a.decisions.slice(0, 12).map((d) => <li key={d.id}><i className={`assured-dot is-${d.outcome === "refused" ? "broken" : d.outcome === "asked" ? "due" : "noted"}`} aria-hidden="true" /><div><b>{SAID[d.outcome] ?? d.outcome}: {d.by.replace(/^wb-agent:/, "")}</b><p>{d.words}</p></div><a href={open(`decision:${d.id}`)} target="_blank" rel="noreferrer">{ago(d.at)}</a></li>)}</ul></details>}
    <p className="assured-quiet">A pack in force is not a certificate. It shows what is applied here and what is still owed.</p>
  </>;
}
