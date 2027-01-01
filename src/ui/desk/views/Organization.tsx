/** @jsxImportSource react */
/**
 * An organization on the desk: from the documents that describe it to a model a person approves, what the records show,
 * and other ways it could be arranged. Every statement opens the words or records it rests on.
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import type { Edit } from "../../../domain/organization/branch.ts";
import { oneComparison, type Institution, type Interaction } from "../../../domain/organization/manifest.ts";
import { MEASURES, type Compared, type Measure, type Scenario } from "../../../domain/organization/simulate.ts";
import type { OverviewView } from "../../../capabilities/organization-overview.ts";
import { ask, change, readWithAgent, untilConfirmed, waitWords, waitsForCode, type OrganizationView } from "../organization/client.ts";
import { AtWork } from "../organization/AtWork.tsx";
import { BlockGuard } from "../blocks/guard.tsx";
import { Teams, Ties } from "../organization/Overview.tsx";
import { depthKey, depthOf, goTo, keepDepth, usePlace } from "../organization/place.ts";
import { Ask, Machinery, type Say, type Waiting, broughtWords } from "../organization/Together.tsx";
import { Declared } from "../organization/Declared.tsx";
import { Lanes } from "../organization/Lanes.tsx";
import { documentId, resultName, slugOf, stepId } from "../organization/names.ts";
import { firstScenario, shared, withAssumptions } from "../organization/scenario.ts";
import { turns } from "../organization/turns.ts";
import { amount, BASIS, condition, howLong, inWords, nothingFound, personName, readable, sourceName } from "../organization/words.ts";

const PLACES = [["work", "At work"], ["model", "Model"], ["documents", "Documents"], ["records", "Records"], ["alternatives", "Alternatives"]] as const;
type Place = (typeof PLACES)[number][0];
interface Props { readonly presenting: boolean; /** What waits for the person, from the one place that lists it. */ readonly waiting?: readonly (Waiting & { readonly case?: string | null; readonly duty?: string | null })[]; /** Goes to where it is answered. */ readonly toNeeds?: (card?: string) => void }
type Act = (body: Record<string, unknown>, done?: string) => Promise<boolean>;

const NONE: readonly never[] = [];
/** The form for a new team: asked for, or nothing to show instead. A team just made is shown, whatever was last read. */
export const showsCreate = (making: string | null, view: { readonly teams: readonly unknown[] } | null, team: string | null, open: unknown): boolean =>
  making !== null || (view !== null && view.teams.length === 0 && team === null && open === null);
/** What scrolls under this page: the nearest box that does. */
const scroller = (from: HTMLElement | null): HTMLElement => { for (let at = from; at; at = at.parentElement) if (/auto|scroll/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight) return at; return document.documentElement; };

let lastOverview: { readonly origin: string; readonly view: OverviewView } | null = null;
const cachedOverview = (): OverviewView | null => (lastOverview && lastOverview.origin === location.origin ? lastOverview.view : null);

export function Organization({ presenting, waiting = NONE, toNeeds = () => undefined }: Props): ReactNode {
  const at = usePlace(), [view, setView] = useState<OverviewView | null>(cachedOverview), [fresh, setFresh] = useState(false), [open, setOpen] = useState<OrganizationView | null>(null);
  const [said, setSaid] = useState<Parameters<Say>[0]>(null), [busy, setBusy] = useState(false), [making, setMaking] = useState<string | null>(null), [step, setStep] = useState<string | null>(null), [lost, setLost] = useState("");
  const alive = useRef(true), page = useRef<HTMLDivElement>(null), [looking] = useState(turns);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const refresh = useCallback(async () => {
    const a = await ask<OverviewView>("/overview");
    if (!alive.current) return;
    if (a.ok) { lastOverview = { origin: location.origin, view: a }; setView(a); setFresh(true); setLost(""); } else setLost(a.message);
  }, []);
  // Read again when something was answered or arrived, and while a team works. A page where nothing moves asks for nothing.
  const answered = waiting.map((w) => w.card).join("\n"), moving = view?.teams.some((t) => t.state === "working") ?? false;
  useEffect(() => { if (!presenting) void refresh(); }, [presenting, refresh, answered, at.team]);
  useEffect(() => { if (!moving || presenting) return; const timer = setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, 15_000); return () => clearInterval(timer); }, [moving, presenting, refresh]);
  // Sent here for work of which only the working copy is known. Wait for a fresh overview for this mount before declaring a team missing.
  useEffect(() => {
    // A read that failed says nothing about whether the team is there, so where the person was going is kept.
    if (!fresh || at.institution === null || view === null || !view.connected) return;
    const team = view.teams.find((t) => t.institutions.includes(at.institution!));
    if (team) goTo({ team: team.id, institution: null }); else { goTo({ institution: null, duty: null, case: null }); setSaid({ tone: "bad", words: "That team is no longer at work here." }); }
  }, [fresh, at.institution, view]);
  const team = at.team, load = useCallback(async (id: string): Promise<void> => {
    looking.leave(); setBusy(true); setSaid(null); setStep(null);
    const still = looking.here(), a = await ask<{ organization: OrganizationView }>(`?id=${encodeURIComponent(id)}`);
    if (!still() || !alive.current) return;
    setBusy(false);
    if (a.ok) setOpen(a.organization); else { goTo({ team: null }); setSaid({ tone: "bad", words: a.message }); }
  }, [looking]);
  useEffect(() => { if (presenting) { setOpen(null); return; } if (team === null) { looking.leave(); setOpen(null); setBusy(false); } else if (open?.id !== team) { setOpen(null); void load(team); } }, [team, presenting]);
  const place: Place = at.part ?? (open?.approved ? "work" : "documents"), setPlace = (part: Place): void => goTo({ part });
  // Every page keeps how far down the person was, unless they were sent to one line of it.
  const key = depthKey({ team, part: place }), there = team === null ? view !== null : open !== null, sent = Boolean(at.duty || at.case);
  useEffect(() => {
    if (!there || !page.current) return;
    // Which box scrolls is asked at each scroll: a page that opens short has none yet.
    const keep = (): void => keepDepth(key, scroller(page.current).scrollTop);
    const back = sent && at.from === "decide" ? null : setTimeout(() => { if (depthOf(key) > 0 || team !== null) scroller(page.current).scrollTo({ top: depthOf(key) }); }, team === null ? 0 : 60);
    // What was scrolled before this began to listen is kept too.
    const on = setTimeout(() => { keep(); document.addEventListener("scroll", keep, { capture: true, passive: true }); }, 250);
    return () => { if (back) clearTimeout(back); clearTimeout(on); document.removeEventListener("scroll", keep, { capture: true }); };
  }, [key, there]);
  const act: Act = async (body, done) => {
    setBusy(true); setSaid(null);
    const still = looking.here(), send = () => change(open && body.op !== "create" ? { id: open.id, expected_rev: open.rev, ...body } : body);
    const first = await send(), held = !first.ok && waitsForCode(first.message);
    let waits = true;
    if (held && alive.current && still()) setSaid({ tone: "wait", words: waitWords(first.message), stop: () => { waits = false; setBusy(false); setSaid(null); } });
    const a = held ? ((await untilConfirmed(send, () => alive.current && still() && waits)) ?? { ok: false as const, message: "The code was not typed, so nothing was changed. Press the button to try again." }) : first;
    // The person has moved to another organization: what was asked for this one is not shown over that one.
    if (!alive.current || !still() || !waits) return false;
    setBusy(false);
    if (!a.ok) { setSaid({ tone: "bad", words: a.message }); return false; }
    setOpen(a.organization); goTo({ team: a.organization.id });
    if (done) setSaid({ tone: "ok", words: done });
    return true;
  };
  if (presenting) return <Frame><p className="empty">Organizations are hidden while you present.</p></Frame>;
  const settle = (where: { readonly case?: string; readonly duty?: string }): void => toNeeds(waiting.find((w) => (where.case ? w.case === where.case : w.duty === where.duty))?.card);
  if (showsCreate(making, view, team, open)) return <Frame><Said said={said} /><Create busy={busy} first={view?.teams.length === 0} words={making ?? broughtWords()} onCancel={() => setMaking(null)} onCreate={async (body) => { if (await act(body)) { goTo({ part: "documents", duty: null, case: null }); setMaking(null); } }} /></Frame>;
  if (team === null || !open) return (
    <Frame page={page} {...(team !== null || at.institution !== null ? { back: () => goTo({ team: null, institution: null }) } : {})}>
      <Said said={said} />
      {team !== null || (at.institution !== null && view?.connected !== false) ? <p className="org-waiting" role="status">Opening the team…</p> : view === null ? (lost ? <div className="org-first"><p>{lost}</p><button type="button" onClick={() => void refresh()}>Try again</button></div> : <p className="org-waiting" role="status">Looking at how your teams are…</p>)
        : <>
          {view.teams.some((t) => t.state !== "draft") && <Ask say={setSaid} view={view} waiting={waiting} toNeeds={toNeeds} describe={(words) => setMaking(words)} />}
          {view.teams.length > 0 && view.teams.every((t) => t.state === "draft") && broughtWords() && <div className="org-first"><p>You asked for: “{broughtWords()}”. No team is approved yet, so nobody can take it on. Approve one below, or describe a team for this.</p><p className="org-actions"><button type="button" className="primary" onClick={() => setMaking(broughtWords())}>Describe a team for this</button></p></div>}
          {lost && <div className="org-lost" role="alert"><p>{lost} What is shown is from before.</p><p className="org-actions"><button type="button" onClick={() => void refresh()}>Try again</button></p></div>}
          {!view.connected && view.words && <div className="org-lost" role="alert"><p>{view.words} What your teams are doing cannot be shown until it answers. Nothing you set up is lost.</p><p className="org-actions"><button type="button" onClick={() => void refresh()}>Try again</button></p></div>}
          <Teams view={view} waiting={waiting} toNeeds={toNeeds} />
          <BlockGuard><Ties view={view} toNeeds={toNeeds} /></BlockGuard>
          <p className="org-actions org-foot"><button type="button" onClick={() => setMaking("")}>Describe another team</button></p>
          {view.teams.some((t) => t.institution) && <BlockGuard><Machinery say={setSaid} /></BlockGuard>}
        </>}
    </Frame>
  );
  const base = open.approved?.institution ?? (open.draft.compiled.state === "compiled" ? open.draft.compiled.institution : null);
  const left = open.questions.filter((q) => !q.ruled && q.blocks).length, stillHere = looking.here();
  return (
    <Frame title={open.title} page={page} back={() => { setSaid(null); goTo({ team: null, part: null, duty: null, case: null, from: null }); }} {...(at.from === "decide" ? { needs: () => toNeeds() } : {})} note={[open.synthetic && "Made-up example", open.origin === "designed" && "Does not exist yet", open.approved ? `Version ${open.approved.version}, approved` : left ? `${left} to settle before you can approve it` : "Ready for you to approve"].filter(Boolean).join(" · ")}>
      <div className="org-places" role="tablist" aria-label="Parts of this organization">
        {PLACES.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={place === id} onClick={() => { setPlace(id); setSaid(null); }}>{label}{id === "documents" && left > 0 && <i>{left}</i>}</button>)}
      </div>
      <Said said={said} />
      <div role="tabpanel" aria-label={PLACES.find(([id]) => id === place)![1]} aria-busy={busy}>
        {place === "documents" && <Documents o={open} busy={busy} act={act} say={setSaid} alive={() => alive.current && stillHere()} toModel={() => setPlace("model")} />}
        {place === "model" && (base ? <Model o={open} base={base} busy={busy} act={act} step={step} setStep={setStep} /> : <Unreadable o={open} />)}
        {place === "records" && (open.approved ? <Records o={open} base={open.approved.institution} busy={busy} act={act} step={step} setStep={setStep} /> : <First to="model" go={setPlace} words="Records are set beside a model you approved, so approve one first." />)}
        {place === "alternatives" && (open.approved ? <Alternatives o={open} base={open.approved.institution} busy={busy} act={act} step={step} setStep={setStep} /> : <First to="model" go={setPlace} words="An alternative is a change to a model you approved, so approve one first." />)}
        {place === "work" && (open.approved ? <AtWork key={open.id} o={open} needs={answered} toNeeds={settle} ties={view && <Ties view={view} team={open.id} toNeeds={toNeeds} />} say={(s) => { if (stillHere()) setSaid(s); }} onOrganization={(x) => { if (stillHere()) setOpen(x); }} /> : <First to="model" go={setPlace} words="Only a model you approved can be put to work, so approve one first." />)}
      </div>
    </Frame>
  );
}

function Frame({ title, note, back, needs, page, children }: { readonly page?: Ref<HTMLDivElement>; /** Back to the matter the person came from. */ readonly needs?: () => void; readonly title?: string; readonly note?: string; readonly back?: () => void; readonly children: ReactNode }): ReactNode {
  return <section aria-labelledby="organization-h" className="view org" data-view-id="organization"><header>{needs && <button type="button" className="org-back" onClick={needs}>Back to Needs You</button>}{back && <button type="button" className="org-back" onClick={back}>All teams</button>}<h1 id="organization-h" tabIndex={-1}>{title ?? "Organization"}</h1>{note && <p>{note}</p>}</header><div ref={page} />{children}</section>;
}
const Said = ({ said }: { readonly said: Parameters<Say>[0] }): ReactNode => <div role="status" className="org-said" data-tone={said?.tone}>{said?.words}{said?.stop && <> <button type="button" onClick={said.stop}>Stop waiting</button></>}</div>;
const First = ({ to, go, words }: { readonly to: Place; readonly go: (p: Place) => void; readonly words: string }): ReactNode => <div className="org-first"><p>{words}</p><button type="button" className="primary" onClick={() => go(to)}>Go to the model</button></div>;
const Unreadable = ({ o }: { readonly o: OrganizationView }): ReactNode => { const c = o.draft.compiled; return <div className="org-first"><h2>There is no model yet</h2>{c.state === "unavailable" ? <p>{c.message}</p> : c.state === "refused" ? <><p>What was read does not hold together as a model:</p><ul>{c.messages.map((m) => <li key={m}>{m}</li>)}</ul></> : null}</div>; };

function Create({ busy, first, words, onCreate, onCancel }: { /** What the person already said they want. */ readonly words: string; readonly busy: boolean; readonly first: boolean; readonly onCreate: (body: Record<string, unknown>) => Promise<void>; readonly onCancel: () => void }): ReactNode {
  const [title, setTitle] = useState(""), [docs, setDocs] = useState<readonly { readonly id: string; readonly title: string; readonly text: string }[]>([]), [designed, setDesigned] = useState(false), [text, setText] = useState(words), [over, setOver] = useState(false), [bad, setBad] = useState("");
  const add = async (files: FileList | null): Promise<void> => {
    const read = await Promise.all([...(files ?? [])].map(async (f) => ({ id: documentId(f.name), title: f.name, text: await f.text() })));
    const unreadable = read.filter((d) => !d.text.trim() || d.text.includes("\u0000"));
    setBad(unreadable.length ? `${unreadable.map((d) => d.title).join(", ")} is not a text file. Save it as text or Markdown first.` : "");
    setDocs((now) => [...now.filter((d) => !read.some((r) => r.id === d.id)), ...read.filter((d) => !unreadable.includes(d))]);
  };
  const all = [...docs, ...(text.trim() ? [{ id: "Notes", title: "Your own words", text }] : [])];
  return (
    <form className="org-create" onSubmit={(e) => { e.preventDefault(); void onCreate({ op: "create", title: title.trim(), namespace: slugOf(title, "organization"), origin: designed ? "designed" : "existing", synthetic: false, documents: all }); }}>
      <h2>{first ? "How does your organization work?" : "Describe a team"}</h2>
      <p>Bring the documents that say so: procedures, responsibility tables, job descriptions, policies. You get a drawing of who does what, and a list of everything the documents leave open or contradict.</p>
      <label>Name<input required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Millbrook plant, quality" /></label>
      <div className="org-drop" data-over={over} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); void add(e.dataTransfer.files); }}>
        <label>Documents<input type="file" multiple accept=".md,.txt,.markdown,text/*" onChange={(e) => { void add(e.target.files); e.target.value = ""; }} /></label><span>Text or Markdown. Drop them here.</span>
        {docs.length > 0 && <ul>{docs.map((d) => <li key={d.id}>{d.title}<button type="button" aria-label={`Remove ${d.title}`} onClick={() => setDocs(docs.filter((x) => x.id !== d.id))}>Remove</button></li>)}</ul>}
      </div>
      {bad && <p className="error">{bad}</p>}
      <label>Or write it down<textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder="The Quality Inspector shall inspect reported material within 4 hours." /></label>
      <label className="org-check"><input type="checkbox" checked={designed} onChange={(e) => setDesigned(e.target.checked)} />This organization does not exist yet</label>
      <p className="org-actions"><button type="submit" className="primary" disabled={busy || !title.trim() || all.length === 0}>{busy ? "Reading…" : "Read them"}</button>{!first && <button type="button" onClick={onCancel}>Cancel</button>}</p>
    </form>
  );
}

function Documents({ o, busy, act, say, alive, toModel }: { readonly o: OrganizationView; readonly busy: boolean; readonly act: Act; readonly say: (s: { tone: "ok" | "bad" | "wait"; words: string } | null) => void; readonly alive: () => boolean; readonly toModel: () => void }): ReactNode {
  const [shown, show] = useState<readonly string[]>([]), [reading, setReading] = useState(false);
  const cited = useMemo(() => new Set(o.draft.map.map((m) => m.source)), [o.draft.map]), total = o.documents.reduce((n, d) => n + d.clauses.length, 0);
  const point = (clauses: readonly string[]): void => { show(clauses); requestAnimationFrame(() => document.getElementById(`clause-${clauses[0]}`)?.scrollIntoView({ block: "center", behavior: "smooth" })); };
  const open = o.questions.filter((q) => !q.ruled).sort((a, b) => Number(b.blocks) - Number(a.blocks)), done = o.questions.filter((q) => q.ruled);
  const steps = o.draft.compiled.state === "compiled" ? o.draft.compiled.institution.interactions.map((i) => i.id) : [];
  const again = async (): Promise<void> => {
    setReading(true); say({ tone: "wait", words: "An agent is reading your documents. It can take a few minutes. Every quote it gives is checked against your words." });
    const a = await readWithAgent(o.id, alive);
    setReading(false);
    if (!alive()) return;
    if (!a.ok) return say({ tone: "bad", words: a.message });
    await act({ op: "reading", reader: "agent", reading: a.reading }, "Read again. Whatever could not be found in your documents is marked so.");
  };
  return (
    <div className="org-two">
      <section aria-labelledby="org-settle">
        <h2 id="org-settle">{open.length ? "For you to settle" : "Nothing left to settle"}</h2>
        {o.approved && <p className="org-quiet">You approved a model from these documents. What you settle now goes into the next version.</p>}
        <ol className="org-questions">{open.map((q) => (
          <li key={q.id} data-blocks={q.blocks}>
            <p>{inWords(q.words, steps, [])}</p>
            {q.cites.length > 0 && <button type="button" className="org-cite" onClick={() => point(q.cites.map((c) => c.clause))}>{[...new Set(q.cites.map((c) => sourceName(c.clause)))].join(" and ")}</button>}
            {q.options.length > 0 && <div className="org-options" role="group" aria-label="Your answer">{q.options.map((x) => <button key={x.label} type="button" disabled={busy} onClick={() => void act({ op: "rule", question: q.id, option: x.label })}>{x.label}</button>)}</div>}
          </li>))}
        </ol>
        {done.length > 0 && <details><summary>{done.length} settled by you</summary><ul className="org-done">{done.map((q) => <li key={q.id}>{q.words} <b>{q.ruled!.option}</b></li>)}</ul></details>}
        <p className="org-actions"><button type="button" className="primary" onClick={toModel}>See the model</button><button type="button" disabled={busy || reading} onClick={() => void again()}>{reading ? "Reading…" : "Have an agent read them"}</button></p>
      </section>
      <section aria-labelledby="org-docs">
        <h2 id="org-docs">What they say</h2>
        <p className="org-quiet">The model rests on {[...cited].filter((c) => c && !c.startsWith("RULING")).length} of {total} statements. The rest was not used.{o.unread.length > 0 ? ` ${o.unread.length} state a duty that could not be read.` : ""}</p>
        {o.documents.map((d) => <details key={d.id} open><summary>{d.title}</summary><ol className="org-clauses">{d.clauses.map((c) => <li key={c.id} id={`clause-${c.id}`} data-shown={shown.includes(c.id)} data-cited={cited.has(c.id)} data-unread={o.unread.includes(c.id)}><span>{c.id.split("#")[1]}</span><p>{c.text}</p></li>)}</ol></details>)}
      </section>
    </div>
  );
}

function StepCard({ o, base, step, children }: { readonly o: OrganizationView; readonly base: Institution; readonly step: string | null; readonly children?: ReactNode }): ReactNode {
  const s = base.interactions.find((i) => i.id === step), clauses = new Map(o.documents.flatMap((d) => d.clauses.map((c) => [c.id, c] as const)));
  if (!s) return <aside className="org-card" aria-label="Step"><p className="org-quiet">Choose a step to see what it rests on.</p></aside>;
  const apart = base.roles.find((r) => r.name === s.performed_by)?.independent_of ?? [];
  return (
    <aside className="org-card" aria-label={readable(s.id)}>
      <h3>{readable(s.id)}</h3>
      <dl>
        <dt>Done by</dt><dd>{s.performed_by ? personName(s.performed_by) : "Nobody named"}</dd>
        <dt>Makes</dt><dd>{personName(s.resource)}</dd>
        {s.reviews && <><dt>Checks</dt><dd>{readable(s.reviews)}</dd></>}
        {s.after.length > 0 && <><dt>Waits for</dt><dd>{s.after.map(readable).join(", ")}</dd></>}
        {s.when && <><dt>Only when</dt><dd>{condition(s.when)}</dd></>}
        {s.requires_person && <><dt>Needs</dt><dd>A person</dd></>}
        {s.within_minutes !== null && <><dt>Within</dt><dd>{howLong(s.within_minutes)}</dd></>}
        {s.evidence && <><dt>Proof</dt><dd>{s.evidence}</dd></>}
        {apart.length > 0 && <><dt>Never the same as</dt><dd>{apart.map(personName).join(", ")}</dd></>}
      </dl>
      <p className="org-basis" data-basis={s.basis}>{BASIS[s.basis]}</p>
      {s.source.map((x) => <blockquote key={x}><p>{clauses.get(x)?.text ?? (x.startsWith("RULING#") ? o.rulings.find((r) => `RULING#${r.question}` === x)?.option : null) ?? "No words on record."}</p><cite>{sourceName(x)}</cite></blockquote>)}
      {children}
    </aside>
  );
}

function Model({ o, base, busy, act, step, setStep }: { readonly o: OrganizationView; readonly base: Institution; readonly busy: boolean; readonly act: Act; readonly step: string | null; readonly setStep: (s: string) => void }): ReactNode {
  const draft = o.draft.compiled.state === "compiled" ? o.draft.compiled.institution : null, newer = o.approved && draft && draft.world_ref !== o.approved.institution.world_ref && o.approved.from === "documents";
  const shown = newer || !o.approved ? draft ?? base : base, steps = shown.interactions.map((i) => i.id), roles = shown.roles.map((r) => r.name);
  const told = [...shown.gaps.map((g) => ({ words: g.meaning, blocks: g.blocks })), ...(shown === base ? o.structure?.findings.map((f) => ({ words: f.words, blocks: f.code === "STUCK" })) ?? [] : [])];
  const waiting = o.questions.filter((q) => q.blocks && !q.ruled).length;
  return (
    <>
      <Lanes institution={shown} selected={step} onSelect={setStep} label="Who does what, in order" />
      <p className="org-key"><span data-basis="declared">In your documents</span><span data-basis="inferred">Read between the lines</span><span data-basis="unknown">Not established</span><span data-check>Dashed line: checks the work</span></p>
      <div className="org-two">
        <section aria-labelledby="org-hold">
          <h2 id="org-hold">Does it hold together?</h2>
          {o.structure && shown === base && <p className="org-quiet">{o.structure.complete ? "Every" : "Part of every"} order of work was tried in {o.structure.situations} {o.structure.situations === 1 ? "situation" : "situations"}. This checks the drawing, not your organization.</p>}
          {told.length ? <ul className="org-told">{told.map((t) => <li key={t.words} data-blocks={t.blocks}>{inWords(t.words, steps, roles)}</li>)}</ul> : <p>{nothingFound(shown === base ? o.structure : null)}</p>}
          {told.length > 0 && shown === base && o.structure && !o.structure.complete && <p className="org-quiet">The search could not try everything, so there may be more it did not reach.</p>}
          {shown.policies.length > 0 && <><h3>Rules</h3><ul className="org-told">{shown.policies.map((p) => <li key={p.name}>{p.rationale ?? readable(p.name)}</li>)}</ul></>}
          {(!o.approved || newer) && draft && <div className="org-approve"><p>{waiting ? `Settle ${waiting} more ${waiting === 1 ? "question" : "questions"} in the documents first.` : o.draft.state !== "ready" ? "What is marked red above has to be settled first." : "When you approve, this becomes what your organization declares about itself. You can change it later, and each version is kept."}</p><button type="button" className="primary" disabled={busy || o.draft.state !== "ready"} onClick={() => void act({ op: "approve", world_ref: draft.world_ref }, "Approved. This is now the declared organization.")}>Approve this model</button></div>}
          <Declared institution={shown} />
          <details><summary>The model as text</summary><pre>{shown === base && o.approved ? o.approved.sea : o.draft.sea}</pre></details>
        </section>
        <StepCard o={o} base={shown} step={step} />
      </div>
    </>
  );
}

const STANDING = { departs: ["Differs from what is declared", "bad"], pattern: ["Worth knowing", "wait"], gap: ["The records cannot say", "none"] } as const;
function Records({ o, base, busy, act, step, setStep }: { readonly o: OrganizationView; readonly base: Institution; readonly busy: boolean; readonly act: Act; readonly step: string | null; readonly setStep: (s: string) => void }): ReactNode {
  const seen = o.observed, stats = new Map(seen?.steps.map((s) => [s.id, s]));
  const take = async (files: FileList | null): Promise<void> => { const f = files?.[0]; if (f) await act({ op: "observe", system: slugOf(f.name.replace(/\.[^.]+$/, ""), "records"), text: await f.text() }); };
  const pick = <label className="org-file"><input type="file" accept=".csv,.jsonl,.ndjson,text/*" disabled={busy} onChange={(e) => { void take(e.target.files); e.target.value = ""; }} />{seen ? "Use other records" : "Choose records"}</label>;
  if (!seen) return <div className="org-first"><h2>What really happens?</h2><p>Bring an export of past cases. One line for each thing that happened: which case, which step, who did it and when. You see where practice and paper part ways. Nothing in the model changes.</p>{pick}<details><summary>What the file needs</summary><p>A table with the columns “record id”, “case id”, “operation”, “actor” and “at” (with an underscore for each space). “role”, “outcome” and “evidence” help. A column that starts with “fact.” describes the case, such as “fact.risk”.</p></details></div>;
  const steps = base.interactions.map((i) => i.id), roles = base.roles.map((r) => r.name);
  return (
    <>
      <Lanes institution={base} selected={step} onSelect={setStep} label="What the records show for each step" mark={(id) => { const s = stats.get(id); if (!s) return null; const off = seen.findings.some((f) => f.about === id && f.standing === "departs"); return { tone: s.seen === 0 ? "wait" : off ? "bad" : "ok", words: s.seen === 0 ? "never recorded" : `${s.seen} of ${s.expected || seen.cases}` }; }} />
      <p className="org-quiet">{count(seen.events, "record")} of {count(seen.cases, "case")} by {seen.people === 1 ? "1 person or expert" : `${seen.people} people or experts`}, {seen.from?.slice(0, 10)} to {seen.to?.slice(0, 10)}.{seen.refused.length ? ` ${count(seen.refused.length, "line")} could not be read.` : ""} A step without a record may still have been done. </p>{pick}
      <div className="org-two">
        <section aria-labelledby="org-differs"><h2 id="org-differs">Paper and practice</h2>
          {(["departs", "pattern", "gap"] as const).map((standing) => { const rows = seen.findings.filter((f) => f.standing === standing); return rows.length > 0 && <div key={standing}><h3>{STANDING[standing][0]}</h3><ul className="org-findings">{rows.map((f) => <li key={f.kind + f.about} data-tone={STANDING[standing][1]}><button type="button" aria-pressed={step === f.about} disabled={!steps.includes(f.about)} onClick={() => setStep(f.about)}>{inWords(f.words, f.kind === "undocumented" ? [...steps, f.about] : steps, roles)}</button><details><summary>{f.records.length === 0 ? "No records" : f.records.length === 1 ? "1 record" : `${f.records.length} records`}</summary><p>{f.cases.join(", ")}</p></details></li>)}</ul></div>; })}
          {seen.findings.length === 0 && <p>These records show nothing that differs. That is not proof that every rule was kept.</p>}
        </section>
        <StepCard o={o} base={base} step={step}>{step && stats.get(step)?.median_minutes != null && <p className="org-quiet">Usually {howLong(stats.get(step)!.median_minutes!)} after the step before it, waiting included.</p>}</StepCard>
      </div>
    </>
  );
}

function Alternatives({ o, base, busy, act, step, setStep }: { readonly o: OrganizationView; readonly base: Institution; readonly busy: boolean; readonly act: Act; readonly step: string | null; readonly setStep: (s: string) => void }): ReactNode {
  const [open, setOpen] = useState<string | null>(o.branches[0]?.id ?? null), [drawing, setDrawing] = useState(o.branches.length === 0), branch = o.branches.find((b) => b.id === open) ?? null, newest = o.branches.at(-1)?.id, had = useRef(newest);
  // A new alternative is what the person wants to look at next.
  useEffect(() => { if (newest && newest !== had.current) { setOpen(newest); setDrawing(false); } had.current = newest; }, [newest]);
  const steps = [...base.interactions, ...(branch?.institution.interactions ?? [])].map((i) => i.id), roles = base.roles.map((r) => r.name), changed = new Set(branch?.differences.map((d) => d.about));
  const tested = o.improvements?.find((i) => i.branch === branch?.id && i.plan), unproven = tested !== undefined && tested.verdict !== "better";
  return (
    <>
      <div className="org-branches" role="group" aria-label="Arrangements"><button type="button" aria-pressed={open === null && !drawing} onClick={() => { setOpen(null); setDrawing(false); }}>As approved</button>{o.branches.map((b) => <button key={b.id} type="button" aria-pressed={open === b.id && !drawing} onClick={() => { setOpen(b.id); setDrawing(false); }}>{b.title}</button>)}<button type="button" aria-pressed={drawing} onClick={() => { setDrawing(true); }}>Draw another</button></div>
      {drawing ? <Draw base={base} busy={busy} act={act} /> : <>
        <Lanes institution={branch?.institution ?? base} selected={step} onSelect={setStep} label={branch ? branch.title : "As approved"} {...(branch ? { mark: (id: string) => (changed.has(id) ? { tone: "new" as const, words: base.interactions.some((i) => i.id === id) ? "changed" : "new" } : null) } : {})} />
        {branch && <div className="org-two">
          <section aria-labelledby="org-diff"><h2 id="org-diff">What changes</h2>{tested ? <Tested i={tested} /> : branch.why && <p>{branch.why}</p>}<ul className="org-told">{branch.differences.map((d) => <li key={d.about + d.words}>{inWords(d.words, steps, roles)}</li>)}</ul></section>
          <section aria-labelledby="org-risk"><h2 id="org-risk">What it opens up</h2>{branch.structure.findings.length ? <ul className="org-told">{branch.structure.findings.map((f) => <li key={f.code + f.step} data-blocks={f.code === "STUCK"}>{inWords(f.words, steps, roles)}{o.structure?.findings.some((x) => x.code === f.code && x.step === f.step) ? " This is so today, too." : ""}</li>)}</ul> : <p>{nothingFound(branch.structure)}</p>}
            {branch.structure.findings.length > 0 && !branch.structure.complete && <p className="org-quiet">The search could not try everything, so there may be more it did not reach.</p>}
            {branch.stale ? <p>The organization changed since this was drawn. Draw it again to compare fairly.</p> : null}
            <p className="org-actions"><button type="button" disabled={busy || branch.stale} onClick={() => void act({ op: "adopt", branch: branch.id, world_ref: branch.institution.world_ref, ...(unproven ? { anyway: true } : {}) }, "Adopted. This is now the declared organization.")}>{unproven ? "Adopt anyway" : "Adopt this arrangement"}</button><button type="button" disabled={busy} onClick={() => { setOpen(null); void act({ op: "drop", branch: branch.id }); }}>Remove it</button></p></section>
        </div>}
      </>}
      <Trials o={o} base={base} busy={busy} act={act} />
    </>
  );
}

const SAYS = { better: "Better on the cases kept aside", "not better": "Not shown to be better", "cannot tell": "Cannot tell yet" } as const;
/** An alternative that was found in finished cases: what was noticed, what it had to meet, and how it did. */
function Tested({ i }: { readonly i: NonNullable<OrganizationView["improvements"]>[number] }): ReactNode {
  const plan = i.plan!, held = i.evaluation!.held_out;
  return (
    <div className="org-tested">
      <h3>What was noticed</h3><p>{i.words}</p>
      <h3>Fixed before the test</h3><ul><li>No case a person refused may pass without that person.</li><li>At least {Math.round(plan.criteria.fewer_person_steps_at_least * 100)} in 100 fewer requests to people.</li><li>No rule about who stays apart or what needs a person is broken.</li></ul>
      <h3>On {count(held.cases, "case")} kept aside</h3><p>{count(held.person_steps, "request")} to people before, {held.still_asked} with the change. {count(held.stops, "refusal")} at this step, {held.missed_stops} missed.</p>
      <p><b>{SAYS[i.verdict!]}.</b></p>
      <ul className="org-quiet">{i.limits.map((l) => <li key={l}>{l}</li>)}</ul>
    </div>
  );
}

const GUESS = "least usual most".split(" ");
const DOES = [["performed_by", "is done by"], ["after", "waits for"], ["when", "only when"], ["within", "is allowed (minutes)"], ["remove", "is left out"]] as const;
function Draw({ base, busy, act }: { readonly base: Institution; readonly busy: boolean; readonly act: Act }): ReactNode {
  const [title, setTitle] = useState(""), [why, setWhy] = useState(""), [edits, setEdits] = useState<readonly { readonly edit: Edit; readonly words: string }[]>([]);
  const [step, setStep] = useState(base.interactions[0]?.id ?? ""), [does, setDoes] = useState<(typeof DOES)[number][0]>("performed_by"), [value, setValue] = useState("");
  const s = base.interactions.find((i) => i.id === step);
  const made = (): { edit: Edit; words: string } | null => {
    const say = `${readable(step)} ${DOES.find(([d]) => d === does)![1]}`;
    if (does === "remove") return { edit: { do: "remove", step }, words: say };
    if (does === "performed_by") return value ? { edit: { do: "set", step, field: "performed_by", value }, words: `${say} ${personName(value)}` } : null;
    if (does === "after") return { edit: { do: "after", step, after: value ? [value] : [] }, words: `${say} ${value ? readable(value).toLowerCase() : "nothing"}` };
    if (does === "when") { const v = value.trim(); return !v ? { edit: { do: "set", step, field: "when", value: null }, words: `${readable(step)} always happens` } : oneComparison(v) ? { edit: { do: "set", step, field: "when", value: v }, words: `${say} ${condition(v)}` } : null; }
    return Number(value) > 0 ? { edit: { do: "within", step, minutes: Number(value) }, words: `${say} ${value}` } : null;
  };
  const next = made();
  return (
    <form className="org-draw" onSubmit={(e) => { e.preventDefault(); void act({ op: "branch", title: title.trim(), why: why.trim(), edits: edits.map((x) => x.edit) }); }}>
      <h2>What if it worked another way?</h2>
      <p>Draw a change and see what follows. The approved organization stays as it is.</p>
      <label>Name<input required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Check at the same time" /></label>
      <label>What you hope for<input maxLength={300} value={why} onChange={(e) => setWhy(e.target.value)} placeholder="Shorter waiting without more mistakes" /></label>
      <fieldset><legend>Changes</legend>
        {edits.length > 0 && <ul>{edits.map((x, n) => <li key={x.words + n}>{x.words}<button type="button" onClick={() => setEdits(edits.filter((_, i) => i !== n))} aria-label={`Undo: ${x.words}`}>Undo</button></li>)}</ul>}
        <div className="org-edit">
          <select aria-label="Step" value={step} onChange={(e) => setStep(e.target.value)}>{base.interactions.map((i) => <option key={i.id} value={i.id}>{readable(i.id)}</option>)}</select>
          <select aria-label="Change" value={does} onChange={(e) => { setDoes(e.target.value as typeof does); setValue(""); }}>{DOES.map(([d, words]) => <option key={d} value={d}>{words}</option>)}</select>
          {does === "performed_by" && <select aria-label="Role" value={value} onChange={(e) => setValue(e.target.value)}><option value="">Choose a role</option>{base.roles.filter((r) => r.name !== s?.performed_by).map((r) => <option key={r.name} value={r.name}>{personName(r.name)}</option>)}</select>}
          {does === "after" && <select aria-label="Step before" value={value} onChange={(e) => setValue(e.target.value)}><option value="">Nothing, it starts at once</option>{[...base.interactions.map((i) => i.id), ...edits.flatMap((x) => (x.edit.do === "add" ? [x.edit.step] : []))].filter((id) => id !== step).map((id) => <option key={id} value={id}>{readable(id)}</option>)}</select>}
          {(does === "when" || does === "within") && <input aria-label={does === "when" ? "Condition" : "Minutes"} value={value} onChange={(e) => setValue(e.target.value)} placeholder={does === "when" ? "risk = high, or empty for always" : "60"} />}
          <button type="button" disabled={!next} onClick={() => { if (next) { setEdits([...edits, next]); setValue(""); } }}>Add</button>
        </div>
        <NewStep base={base} add={(x) => setEdits([...edits, x])} />
      </fieldset>
      <p className="org-actions"><button type="submit" className="primary" disabled={busy || edits.length === 0 || !title.trim()}>Draw it</button></p>
    </form>
  );
}

/** A step the organization does not have today. */
function NewStep({ base, add }: { readonly base: Institution; readonly add: (x: { readonly edit: Edit; readonly words: string }) => void }): ReactNode {
  const none = { name: "", role: "", after: "", reviews: "", when: "", decides: false }, [n, set] = useState(none), id = stepId(n.name), when = n.when.trim();
  const good = id !== "" && n.role !== "" && (when === "" || oneComparison(when)), steps = base.interactions.map((i) => <option key={i.id} value={i.id}>{readable(i.id)}</option>);
  return (
    <details><summary>Add a new step</summary><div className="org-edit">
      <input aria-label="New step" placeholder="Settle low risk" maxLength={60} value={n.name} onChange={(e) => set({ ...n, name: e.target.value })} />
      <select aria-label="Role for the new step" value={n.role} onChange={(e) => set({ ...n, role: e.target.value })}><option value="">Done by</option>{base.roles.map((r) => <option key={r.name} value={r.name}>{personName(r.name)}</option>)}</select>
      <select aria-label="New step waits for" value={n.after} onChange={(e) => set({ ...n, after: e.target.value })}><option value="">Starts at once</option>{steps}</select>
      <select aria-label="New step checks" value={n.reviews} onChange={(e) => set({ ...n, reviews: e.target.value })}><option value="">Checks nothing</option>{steps}</select>
      <input aria-label="New step only when" placeholder="risk != high, or empty for always" value={n.when} onChange={(e) => set({ ...n, when: e.target.value })} />
      <label className="org-check"><input type="checkbox" checked={n.decides} onChange={(e) => set({ ...n, decides: e.target.checked })} />It decides something</label>
      <button type="button" disabled={!good} onClick={() => { add({ edit: { do: "add", step: id, role: n.role, kind: n.reviews ? "review" : n.decides ? "decision" : "work", after: n.after ? [n.after] : [], reviews: n.reviews || null, when: when || null, result: resultName(n.name) }, words: `New: ${n.name.trim()}, done by ${personName(n.role)}${n.after ? `, waits for ${readable(n.after).toLowerCase()}` : ""}${n.reviews ? `, checks ${readable(n.reviews).toLowerCase()}` : ""}${when ? `, only when ${condition(when)}` : ""}` }); set(none); }}>Add the step</button>
    </div></details>
  );
}

const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? "" : "s"}`;
const SHOWN: readonly Measure[] = ["resolution_minutes", "resolution_p90", "waiting_minutes", "work_minutes", "handoffs", "wrong_released", "rework", "late_steps", "open"];
function Trials({ o, base, busy, act }: { readonly o: OrganizationView; readonly base: Institution; readonly busy: boolean; readonly act: Act }): ReactNode {
  const last = o.trials[0], others = o.branches.filter((b) => !b.stale), [s, setS] = useState<Scenario>(() => firstScenario(base, others.map((b) => b.institution), last?.scenario));
  const kept = useMemo(() => firstScenario(base, others.map((b) => b.institution), s), [base, o.branches, s]);
  const put = (change: Partial<Scenario>): void => setS({ ...kept, ...change });
  const all: readonly Interaction[] = [...new Map([...base.interactions, ...others.flatMap((b) => b.institution.interactions)].map((i) => [i.id, i])).values()];
  const num = (label: string, value: number, set: (n: number) => void, more: { readonly step?: number; readonly min?: number; readonly max?: number } = {}): ReactNode => <input type="number" aria-label={label} value={value} min={more.min ?? 0} max={more.max} step={more.step ?? 1} onChange={(e) => { const n = Number(e.target.value); if (Number.isFinite(n)) set(n); }} />;
  return (
    <section className="org-trials" aria-labelledby="org-try">
      <h2 id="org-try">Try {others.length ? "them on the same cases" : "it on a stream of cases"}</h2>
      <p>The same cases, with the same luck, go through {others.length ? "each arrangement" : "the organization"}. The outcome follows from the numbers below. Nobody measured them, so read the differences, not the figures.</p>
      <details><summary>The numbers this rests on</summary>
        <div className="org-numbers">
          <p>A new case about every {num("Minutes between cases", s.arrivals.kind === "random" ? s.arrivals.every_minutes : 240, (n) => n > 0 && put({ arrivals: { kind: "random", every_minutes: n } }), { min: 1 })} working minutes, for {num("Working days", kept.minutes / 480, (n) => n > 0 && put({ minutes: n * 480 }), { min: 1, max: 2000 })} working days, {num("Repeats", kept.runs, (n) => n >= 2 && n <= 200 && put({ runs: Math.round(n) }), { min: 2, max: 200 })} times over.</p>
          {Object.entries(kept.facts).map(([fact, values]) => <p key={fact}>{readable(fact)} is{Object.entries(values).map(([value, p], n) => <Fragment key={value}>{n > 0 && ","} {value.replace(/_/g, " ")} in {num(`Share where ${fact} is ${value}`, Math.round(p * 100), (now) => now <= 100 && put({ facts: { ...kept.facts, [fact]: shared(values, value, now / 100) } }), { max: 100 })} of 100 cases</Fragment>)}.</p>)}
          <table><thead><tr><th>Step</th><th>Least</th><th>Usual</th><th>Most</th><th>Goes wrong, of 100</th><th>Notices, of 100</th></tr></thead><tbody>{all.map((i) => { const n = kept.steps[i.id]!, set = (c: Partial<typeof n>): void => put({ steps: { ...kept.steps, [i.id]: { ...n, ...c } } }); return <tr key={i.id}><th scope="row">{readable(i.id)}</th>{n.minutes.map((now, k) => <td key={k}>{num(`${readable(i.id)}: ${GUESS[k]} minutes`, now, (v) => set({ minutes: Object.assign(n.minutes.slice(), { [k]: v }) as unknown as typeof n.minutes }))}</td>)}<td>{!i.reviews && num(`${readable(i.id)}: goes wrong`, Math.round((n.wrong ?? 0) * 100), (v) => v <= 100 && set({ wrong: v / 100 }), { max: 100 })}</td><td>{i.reviews && num(`${readable(i.id)}: notices`, Math.round((n.notices ?? 0) * 100), (v) => v <= 100 && set({ notices: v / 100 }), { max: 100 })}</td></tr>; })}</tbody></table>
          <table><thead><tr><th>Role</th><th>People</th></tr></thead><tbody>{Object.entries(kept.people).map(([role, n]) => <tr key={role}><th scope="row">{personName(role)}</th><td>{num(`People who are ${personName(role)}`, n, (v) => put({ people: { ...kept.people, [role]: Math.round(v) } }))}</td></tr>)}</tbody></table>
        </div>
      </details>
      <p className="org-actions"><button type="button" className="primary" disabled={busy} onClick={() => void act({ op: "try", scenario: withAssumptions(kept), branches: others.map((b) => b.id) })}>{busy ? "Working…" : "Run it"}</button></p>
      {last && <Results trial={last} stale={last.results[0]!.outcome.world_ref !== base.world_ref || last.results.slice(1).some((r) => !o.branches.some((b) => b.id === r.arrangement))} />}
    </section>
  );
}

function Results({ trial, stale }: { readonly trial: OrganizationView["trials"][number]; readonly stale: boolean }): ReactNode {
  const base = trial.results[0]!, others = trial.results.slice(1);
  return (
    <div className="org-results">
      {stale && <p className="org-quiet">These results are from before the organization or its alternatives changed. Run it again.</p>}
      <table><caption>Average for each case, over {trial.scenario.runs} repeats. The range beside a change holds the true difference nine times out of ten, if the numbers above are right. Changes under one part in a hundred do not count.</caption>
        <thead><tr><th>Measure</th><th>As approved</th>{others.map((r) => <th key={r.arrangement} colSpan={2}>{r.title}</th>)}</tr></thead>
        <tbody>{SHOWN.map((m) => { const at = MEASURES[m]; return <tr key={m}><th scope="row">{at.label}</th><td>{amount(base.outcome.measures[m].mean, at.unit)}</td>{others.map((r) => { const c = r.against_approved?.find((x) => x.measure === m); return c ? <Change key={r.arrangement} c={c} all={others.flatMap((x) => x.against_approved?.filter((y) => y.measure === m) ?? [])} /> : <td key={r.arrangement} colSpan={2}>–</td>; })}</tr>; })}</tbody>
      </table>
      <p className="org-quiet">Simulated, not observed. {trial.scenario.assumptions.filter((a) => a.basis === "assumed").length} groups of numbers are assumptions.</p>
    </div>
  );
}
const VERDICT = { better: ["ok", "Better"], worse: ["bad", "Worse"], "no clear difference": ["none", "No clear difference"], different: ["wait", "Different"] } as const;
/** The change with its range, on one scale for the row; the line in the middle is no change. */
function Change({ c, all }: { readonly c: Compared; readonly all: readonly Compared[] }): ReactNode {
  const unit = MEASURES[c.measure].unit, reach = Math.max(1e-9, ...all.flatMap((x) => [Math.abs(x.change.low), Math.abs(x.change.high)]).filter(Number.isFinite)), x = (v: number): number => 40 + (Math.max(-reach, Math.min(reach, v)) / reach) * 35;
  const [tone, words] = VERDICT[c.verdict];
  return <><td>{amount(c.after.mean, unit)}</td><td data-tone={tone}><div><svg width="80" height="16" aria-hidden="true"><line x1="40" x2="40" y1="1" y2="15" /><line className="range" x1={x(c.change.low)} x2={x(c.change.high)} y1="8" y2="8" /><circle cx={x(c.change.mean)} cy="8" r="4" /></svg><span>{words}<small>{c.change.mean > 0 ? "+" : ""}{amount(c.change.mean, unit)} ({amount(c.change.low, unit)} to {amount(c.change.high, unit)})</small></span></div></td></>;
}
