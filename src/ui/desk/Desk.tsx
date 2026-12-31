/** @jsxImportSource react */
/**
 * The desk layout (design 5.1): status bar, left column, the open view, inspector and composer.
 * `Desk` only draws what `ui` holds; every change goes through `dispatch`, so nothing an agent sends can move the reader.
 */
import type { Because } from "../../domain/connection.ts";
import { CompositionWorkspace, PaneHeader, ResizeHandle, useDeviceFiles, type ViewerRequest, type FileSelection } from "@godspeedai/cognate-ui-astryx/composition";
import { DeskFiles, saveDeskMarkdown } from "./DeskFiles.tsx";
import { semanticsAt } from "@godspeedai/cognate-ui-astryx/composition";

const semantics = semanticsAt("/desk/model");
import { PanelCard } from "./Panels.tsx";
import type { SandboxedAppProps } from "../apps/SandboxedApp.tsx";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { type OpenDecision, stillThePreview, workView, type Action, type UiState } from "./attention.ts";
import { usePersonalSurfaces } from "@godspeedai/cognate-ui-astryx/personal-surfaces";
import { surfaceAnswered } from "@godspeedai/cognate-ui-astryx/surfaces";
import { surfaceActions, surfaceLists, surfaceParts } from "../../surface-catalog.ts";
import { surfaceStarters } from "./surface-starters.ts";
import { askAgent, statusLine } from "./ask-agent.ts";
import { confirmOffReason } from "./Preview.tsx";
import type { RemoteIo } from "./RemotePanel.tsx";
import type { SaveLabel } from "./LabelControl.tsx";
import type { InspectIo } from "./Answers.tsx";
import type { RecordPin } from "./model.ts";
import { Composer, type ComposerRequest, type HandoffIo } from "./Composer.tsx";
import type { DisclosureIo, DisclosureRequest } from "./Disclosure.tsx";
import { ConversationView, requestFor, type ConversationIo } from "./Conversation.tsx";
import type { PanelsIo } from "./Panels.tsx";
import { Inspector } from "./Inspector.tsx";
import { KEY_TABLE } from "./keys.ts";
import { Nav } from "./Nav.tsx";
import { VIEWS, dayLabel, type ViewId } from "./model.ts";
import { Elastic } from "./Elastic.tsx";
import { CaseBoard, keepPlace } from "./CaseBoard.tsx";
import { RevisionList, type NoteIo, type OpenLink } from "./NoteEditor.tsx";
import { StatusBar, waitingWords } from "./StatusBar.tsx";
import { untilConfirmed, waitsForCode } from "./organization/client.ts";
import { NEEDS } from "./organization/needs.ts";
import { goTo } from "./organization/place.ts";
import { BlockGuard } from "./blocks/guard.tsx";
import { Decide } from "./views/Decide.tsx";
import { Work } from "./views/Work.tsx";
import { Explore } from "./views/Explore.tsx";
import { Today } from "./views/Today.tsx";
import { Organization } from "./views/Organization.tsx";
import type { LinkKind } from "../../domain/note.ts";

export interface DecideInput {
  readonly card_id: string;
  readonly choice: OpenDecision["choice"] | "release";
  readonly preview_code: string;
  readonly records: readonly RecordPin[];
  readonly reason: string;
  /** Set when a connection led to this decision. */
  readonly because?: Because;
}

export interface DeskIo extends NoteIo, InspectIo {
  readonly setPresenting: (on: boolean) => void;
  /** Sends one decision. A refusal comes back as `ok: false` with the words to show; nothing throws. */
  readonly decide: (input: DecideInput) => Promise<{ readonly ok: boolean; readonly message: string }>;
  readonly saveLabel: SaveLabel;
  readonly remote: RemoteIo | null;
  /** Hand off: words become a step in a case (stage 4). */
  readonly handoff: HandoffIo;
  /** Answers, pins and closes on panels from agents (stage 4). */
  readonly panels: PanelsIo;
  /** The stored conversation: discarding a waiting suggestion. */
  readonly conversation: ConversationIo;
  /** Starts the steps of a case that were added and are waiting. */
  readonly startCase: (caseId: string, previewed: readonly string[]) => Promise<{ readonly ok: boolean; readonly message: string }>;
  /** Scoped model questions & connection checks with explicit disclosure (#83). */
  readonly disclosure?: DisclosureIo;
}

export interface DeskProps {
  readonly ui: UiState;
  readonly dispatch: (action: Action) => void;
  readonly io: DeskIo;
  /** Generated static-html apps shown in Today, Explore and Work (#146). */
  readonly apps?: readonly SandboxedAppProps[];
  /** For tests: the time used to say how long a card has waited. */
  readonly nowMs?: number;
}

function Layer({ id, title, onClose, children }: { readonly id: string; readonly title: string; readonly onClose: () => void; readonly children: ReactNode }): ReactNode {
  return (
    <div className="layer-backdrop">
      <div className="layer" role="dialog" aria-modal="true" aria-labelledby={`${id}-h`} id={`layer-${id}`}>
        <div className="layer-head">
          <h2 id={`${id}-h`}>{title}</h2>
          <button type="button" onClick={onClose}>
            Close (Esc)
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function QuickMenu({ ui, dispatch, io }: DeskProps): ReactNode {
  const [filter, setFilter] = useState("");
  const data = ui.data;
  type Entry = { readonly label: string; readonly run: () => void };
  const close = (): void => dispatch({ type: "escape" });
  const entries: Entry[] = [
    ...VIEWS.map((v): Entry => ({ label: `Go to ${v.label}`, run: () => dispatch({ type: "view", view: v.id }) })),
    ...(data?.days ?? []).slice(0, 14).map((d): Entry => ({ label: `Day: ${d.day}`, run: () => dispatch({ type: "day", day: d.day === data?.today ? null : d.day }) })),
    ...(data?.cases ?? []).map((c): Entry => ({ label: `Case: ${c.purpose}`, run: () => dispatch({ type: "select", id: c.case_ref }) })),
    ...(data?.tags ?? []).map((t): Entry => ({ label: `Tag: ${t.name}`, run: () => dispatch({ type: "find", q: "", tag: t.name }) })),
    { label: "Show all keys", run: () => dispatch({ type: "open-layer", kind: "keys" }) },
    { label: `Turn Presenting ${data?.status.presenting ? "off" : "on"}`, run: () => io.setPresenting(!data?.status.presenting) },
  ];
  const shown = entries.filter((e) => e.label.toLowerCase().includes(filter.toLowerCase()));
  const pick = (e: Entry | undefined): void => {
    if (!e) return;
    close();
    e.run();
  };
  return (
    <Layer id="quick" title="Quick menu" onClose={close}>
      <label>
        Jump to a day, case or tag, or run an action
        <input type="text" data-autofocus value={filter} onChange={(event) => setFilter(event.target.value)} onKeyDown={(event) => event.key === "Enter" && pick(shown[0])} />
      </label>
      {shown.length === 0 ? (
        <p className="empty">Nothing matches “{filter}”. Clear the box to see everything.</p>
      ) : (
        <ul className="quick-list">
          {shown.map((e) => (
            <li key={e.label}>
              <button type="button" onClick={() => pick(e)}>
                {e.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Layer>
  );
}

export function Desk(props: DeskProps): ReactNode {
  const { ui, dispatch, io } = props;
  const live = useRef(ui);
  live.current = ui;
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => { here.current = false; };
  }, []);
  const decisionSeq = useRef(0);
  const confirm = (): void => {
    const open = ui.decision;
    const card = open === null ? undefined : ui.data?.decide.cards.find((c) => c.id === open.cardId);
    if (open === null || card === undefined || confirmOffReason(card, open) !== null) return;
    const choice = open.choice;
    const send = () => io.decide({ card_id: card.id, choice, preview_code: open.code, records: open.records, reason: open.reason, ...(open.because === undefined ? {} : { because: open.because.on }) });
    dispatch({ type: "decision-busy" });
    void send().then(async (result) => {
      if (!here.current) return;
      const correlation = { cardId: card.id, code: open.code, ...(open.generation === undefined ? {} : { generation: open.generation }) };
      const eventId = ++decisionSeq.current;
      dispatch({ type: "decision-result", ok: result.ok, message: result.message, choice, eventId, ...correlation });
      // The code is typed in Horizon's terminal. For an organization's matter the answer goes on by itself once it is, for as
      // long as the same preview stays open; closing it takes the answer back.
      if (card.organization === undefined || !waitsForCode(result.message)) return;
      const same = (): boolean => here.current && stillThePreview(open, live.current.decision);
      const last = await untilConfirmed(send, same);
      if (last && here.current && (same() || (live.current.decision !== null && live.current.decision.generation !== open.generation))) dispatch({ type: "decision-result", ok: last.ok, message: last.message, choice, eventId: ++decisionSeq.current, ...correlation });
    });
  };
  const release = (cardId: string): void => {
    void io.decide({ card_id: cardId, choice: "release", preview_code: "", records: [], reason: "" }).then((result) => {
      if (!here.current) return;
      dispatch({ type: "decision-result", ok: result.ok, message: result.message, choice: "release", eventId: ++decisionSeq.current, cardId, generation: -1 });
    });
  };
  const data = ui.data;
  // One composer, one record: the conversation asks the composer for a preview through this request, never through a copy of its state.
  const [request, setRequest] = useState<ComposerRequest | null>(null);
  const ask = (words: string, draftId?: string): void => setRequest((r) => ({ n: (r?.n ?? 0) + 1, words, ...(draftId === undefined ? {} : { draftId }) }));
  const [disclosureReq, setDisclosureReq] = useState<DisclosureRequest | null>(null);
  const [disclosureAvailable, setDisclosureAvailable] = useState(false);
  useEffect(() => {
    let alive = true;
    if (!io.disclosure) {
      setDisclosureAvailable(false);
      return;
    }
    void io.disclosure
      .recipients()
      .then((res) => {
        if (alive) setDisclosureAvailable(res.available && res.recipients.length > 0);
      })
      .catch(() => {
        if (alive) setDisclosureAvailable(false);
      });
    return () => {
      alive = false;
    };
  }, [io.disclosure, data?.status.parts]);
  const checkConnection = (conn: NonNullable<UiState["connection"]>): void => {
    setDisclosureReq({
      id: `${conn.connection_id}:${conn.rev}:${Date.now()}`,
      mode: "check_connection",
      case_ref: conn.case_ref,
      question: `Check connection “${conn.label}” between these two items: note any agreement, tension, or open question.`,
      connection_id: conn.connection_id,
      expected_rev: conn.rev,
      first_now: conn.first.now?.rev ?? conn.first.rev,
      second_now: conn.second.now?.rev ?? conn.second.rev,
    });
  };
  const onLink: OpenLink = (kind: LinkKind, ref: string) => {
    if (kind === "day") dispatch({ type: "day", day: ref === data?.today ? null : ref });
    else dispatch({ type: "select", id: kind === "case" || kind === "note" ? ref : `${kind}:${ref}` });
  };
  // What lies under the open conversation is drawn as it was left.
  const centre = ui.view === "conversation" && ui.beneath !== null ? { ...ui, ...ui.beneath } : ui;
  const viewProps = { ui: centre, data, dispatch, onLink, ...(props.apps === undefined ? {} : { apps: props.apps }) };
  const waiting = useMemo(() => (data?.decide.cards ?? []).filter((c) => c.held === null).map((c) => ({ card: c.id, title: c.title, team: c.organization?.institution ?? "", institution: c.organization?.place.institution ?? null, kind: c.organization ? NEEDS[c.organization.need].word : "A decision", about: c.organization?.happened ?? "", case: c.organization?.place.case ?? null, duty: c.organization?.place.duty ?? null })), [data?.decide.cards]);
  const view: Record<Exclude<ViewId, "conversation">, ReactNode> = {
    today: <Today {...viewProps} />,
    explore: <Explore {...viewProps} />,
    decide: <Decide {...viewProps} confirm={confirm} release={release} {...(props.nowMs === undefined ? {} : { nowMs: props.nowMs })} />,
    work: <Work {...viewProps} saveLabel={io.saveLabel} startCase={io.startCase} />,
    organization: <BlockGuard><Organization presenting={data?.status.presenting === true} waiting={waiting} toNeeds={(card) => { if (card) goTo({ card }); dispatch({ type: "view", view: "decide" }); }} /></BlockGuard>,
  };
  const compose = ui.composing;
  const composing = (on: boolean): void => {
    dispatch({ type: "compose", on });
    // The canvas is what was asked for, so the conversation steps aside. The composer opens it again.
    if (on && ui.view === "conversation") dispatch({ type: "close-conversation" });
  };
  const [tab,selectTab]=useState("Inspector");
  const [visible,show]=useState(true);
  // Someone who comes back finds the canvas and the tab they left. Read after the first drawing, which the server made.
  const back=useRef(false);
  useEffect(()=>{
    try{
      const left=JSON.parse(localStorage.getItem("horizon.place")??"null") as {canvas?:unknown;tab?:unknown}|null;
      if(left?.canvas===true && !data?.status.presenting) dispatch({type:"compose",on:true});
      if(typeof left?.tab==="string" && ["Context","Changes","Inspector","Files","Config"].includes(left.tab)) selectTab(left.tab);
    }catch{/* A first visit */}
  },[]);
  useEffect(()=>{
    if(!back.current){back.current=true;return}
    try{localStorage.setItem("horizon.place",JSON.stringify({canvas:compose,tab}))}catch{/* Session only */}
  },[compose,tab]);
  const [expanded,expand]=useState(false);
  const [width,resize]=useState(()=>{try{const saved=Number(localStorage.getItem("horizon.pane.width"));if(saved>=290 && Number.isFinite(saved))return saved}catch{}return 392});
  useEffect(()=>{try{localStorage.setItem("horizon.pane.width",String(width))}catch{}},[width]);
  const [source,reveal]=useState<ViewerRequest>();
  const [excerpt,insert]=useState<FileSelection & {consume:()=>void}>();
  const go=(id:string)=>{show(true);selectTab(id)};
  const files=useDeviceFiles(source,compose && !data?.status.presenting ? item=>insert({...item,consume:()=>insert(undefined)}):undefined,compose?words=>void askAboutItems(words):undefined);
  useEffect(()=>{if(ui.selection)go("Inspector")},[ui.selections]);
  const presenting=!!data?.status.presenting;
  const runs: Record<keyof typeof surfaceActions, () => void> = {
    today: () => dispatch({ type: "view", view: "today" }), conversation: () => dispatch({ type: "view", view: "conversation" }), explore: () => dispatch({ type: "view", view: "explore" }),
    decide: () => dispatch({ type: "view", view: "decide" }), work: () => dispatch({ type: "view", view: "work" }), compose: () => composing(true),
    context: () => go("Context"), files: () => go("Files"), inspector: () => go("Inspector"), keys: () => dispatch({ type: "open-layer", kind: "keys" }),
  };
  // While the desk is presenting, a surface shows none of the person's own material.
  const mine: Record<keyof typeof surfaceLists, readonly { id: string; label: string; detail?: string; open?: () => void }[]> = !data || presenting ? { notes: [], cases: [], waiting: [], activity: [] } : {
    notes: data.notes.map((n) => ({ id: n.note_id, label: n.body.slice(0, 92), open: () => { onLink("note", n.note_id); go("Inspector"); } })),
    cases: data.cases.map((c) => ({ id: c.case_ref, label: c.purpose, detail: c.opened_at.slice(0, 10) })),
    waiting: (data.panels?.open ?? []).map((p) => ({ id: p.id, label: p.title, open: () => dispatch({ type: "view", view: "conversation" }) })),
    activity: data.activity.map((a) => ({ id: a.id, label: a.text })),
  };
  const [written, setWritten] = useState<readonly { source: string; text: string }[]>([]), [asking, setAsking] = useState("");
  /** The workshop's agent writes it. No case is opened for how a desk looks. */
  const askIds = useRef(new Map<string, string>());
  const askOnce = (words: string, slow: () => void) => askAgent(words, askIds.current, slow);
  /** What the agent said about things on the canvas, newest first, and whether it is still thinking. */
  const [answers, setAnswers] = useState<readonly { source: string; text: string }[]>([]), [thinking, setThinking] = useState("");
  const [thinkingLine] = useState(() => statusLine(setThinking));
  const askAboutItems = async (words: string): Promise<void> => {
    const say = thinkingLine("An agent is reading these items…");
    const answer = await askOnce(words, () => say("Still waiting for the agent. You can go on working; the answer opens here.")), text = answer?.text;
    if (text) setAnswers((all) => [{ source: crypto.randomUUID(), text }, ...all]);
    say(text ? "" : answer?.message ?? "The answer did not arrive. Ask again.", !text);
  };
  const askForSurface = async (words: string): Promise<void> => {
    setAskNote("");
    setAsking("An agent is writing your surface. This usually takes less than a minute.");
    const names = { parts: Object.keys(surfaceParts), actions: Object.keys(surfaceActions), lists: Object.keys(surfaceLists) };
    const slow = () => setAsking("Still waiting for the agent. You can go on working and come back here.");
    let answer = await askOnce(words, slow), read = answer?.text ? surfaceAnswered(answer.text, names) : undefined;
    if (read?.again) {
      setAsking("The first answer could not be used. The agent is putting it right.");
      answer = await askOnce(`${words}\n\n${read.again} Your last answer was:\n${read.text.slice(0, 6000)}\n\nAnswer again with the whole surface.`, slow);
      read = answer?.text ? surfaceAnswered(answer.text, names) : undefined;
    }
    setAsking("");
    if (!read) return setAskNote(answer?.message ?? "The answer did not arrive. Ask again.");
    if (read.again) return setAskNote("The agent did not write a surface this desk can use. Ask again in other words.");
    const text = read.text;
    setWritten((all) => [...all, { source: `ask-${all.length + 1}`, text }]);
  };
  const [askNote, setAskNote] = useState("");
  const surfaces = usePersonalSurfaces({
    endpoint: { url: "/desk/surfaces" },
    host: {
      parts: surfaceParts,
      actions: Object.fromEntries(Object.entries(surfaceActions).map(([id, { label }]) => [id, { label, run: runs[id as keyof typeof runs] }])),
      lists: Object.fromEntries(Object.entries(surfaceLists).map(([id, { label }]) => [id, { label, items: mine[id as keyof typeof mine] }])),
    },
    replies: useMemo(() => presenting ? [] : [...(data?.panels?.open ?? []).flatMap((panel) => panel.blocks.flatMap((block) => block.kind === "text" ? [{ source: panel.id + "/" + block.id, text: block.text }] : [])), ...written], [data?.panels?.open, presenting, written]),
    onAsk: (words) => void askForSurface(words),
    asking, told: askNote,
    reading: ".convo",
    starters: surfaceStarters,
  });
  const tabs=["Context","Changes","Inspector",...(!presenting?["Files"]:[]),"Config"].map(id=>({id,label:id,
    icon:<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d={["M12 2a10 10 0 1 1-.01 0M12 10v7M12 6v2","M5 4v14m0-6c9 0 13 1 13-7M2 18h6v4H2zM15 2h6v4h-6z","M4 3h16v18H4zM8 8h8M8 12h8M8 16h5","M2 5h8l2 3h10v12H2z","M3 6h18M3 12h18M3 18h18M7 3v6M16 9v6M9 15v6"][["Context","Changes","Inspector","Files","Config"].indexOf(id)]}/></svg>}));
  const selected=presenting && tab==="Files"?"Inspector":tab;
  // From Details back to the item it was opened from, when the person works on a case.
  const backToBoard=()=>document.querySelector<HTMLElement>('.board [data-board-item][aria-pressed="true"]')?.focus();
  const closePane=()=>{show(false);expand(false);backToBoard()};
  const history = data?.selected?.history ?? [];
  return (
    <div className="desk" data-presenting={data?.status.presenting ? "on" : "off"} data-setup={data?.status.setup ?? "none"}>
      <a className="skip" href="#main">
        Skip to the open view
      </a>
      <StatusBar status={data?.status ?? null} onPresenting={io.setPresenting} remote={io.remote} />
      <div className="desk-body" data-pane={visible?"open":"closed"} style={{"--pane-width":width+"px"} as import("react").CSSProperties}>
        <Nav ui={ui} data={data} composing={compose} dispatch={dispatch} />
        <main id="main" className="main" aria-label={VIEWS.find((v) => v.id === ui.view)?.label}>
          <div className="cw-switch">
            <span className="cw-tray"><button aria-pressed={!compose} onClick={()=>composing(false)}>Desk</button>
            <button disabled={data?.status.presenting} aria-pressed={compose} onClick={()=>composing(true)}>Canvas</button></span>
            {!visible && <button onClick={()=>show(true)}>Show inspector</button>}
            <select aria-label="Appearance" defaultValue={typeof document==="undefined"?"system":document.documentElement.dataset.theme??"system"} onChange={e=>{
              document.documentElement.dataset.theme=e.target.value
              try { localStorage.setItem("horizon.appearance",e.target.value) } catch { /* Session only */ }
            }}><option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option></select>
          </div>
          {!presenting && surfaces.bar}
          {!presenting && surfaces.top}
          {compose && data && !data.status.presenting ? <CompositionWorkspace openFile={(path,resource)=>{go("Files");reveal({path,resource})}} fileSelection={excerpt} reveal={passage=>{go("Files");reveal({passage})}} endpoint={{url:"/desk/notebooks",principal:data.status.owner}} semantics={semantics} artifacts={{url:"/desk/artifacts"}} checks={{url:"/desk/claims"}} saveMarkdown={saveDeskMarkdown} scope={"desk:"+data.status.org} onDiscuss={words=>void askAboutItems(words)}
            asking={thinking} proposals={[...answers,...(data.panels?.open??[]).flatMap(panel=>panel.blocks.flatMap(block=>block.kind==="text"?[{source:panel.id+"/"+block.id,text:block.text}]:[]))]}
            sources={[...(data.panels?.open??[]).map(panel=>({id:"panel:"+panel.id,label:panel.title,view:<PanelCard panel={panel} io={io.panels} presenting={data.status.presenting}/>})),...data.notes.map(n=>({id:n.note_id,label:n.body.slice(0,48),view:<button onClick={()=>onLink("note",n.note_id)}>{n.body}</button>}))]}/> : ui.board !== null && io.board ? <CaseBoard key={`${ui.board} ${data?.status.presenting === true}`} caseRef={ui.board} io={io.board} details={ui.selection} connection={ui.connection} onConnection={(view) => dispatch({ type: "connection", view })} onDetails={(id) => dispatch({ type: "select", id })} onLeave={() => { keepPlace(null); dispatch({ type: "board", case_ref: null }); }} /> : view[workView(ui) as Exclude<ViewId, "conversation">]}
          <Elastic open={ui.view === "conversation"} back={ui.focus === "kept"} onClose={() => dispatch({ type: "close-conversation" })} conversation={<ConversationView ui={ui} dispatch={dispatch} panels={io.panels} conversation={io.conversation} onConfirm={(row) => ask(requestFor(row).words, requestFor(row).draftId)} onPreviewWords={(words) => ask(words)} />}>
            <Composer ui={ui} dispatch={dispatch} io={io} request={request} disclosureRequest={disclosureReq} disclosureAvailable={disclosureAvailable} onClearDisclosureRequest={() => setDisclosureReq(null)} />
          </Elastic>
        </main>
        <section id="secondary" tabIndex={-1} aria-label="Secondary workspace" onKeyDown={(event)=>{if(event.key==="Escape" && ui.board!==null && ui.editing===null && ui.layers.length===0){event.stopPropagation();backToBoard()}}} hidden={!visible} className={expanded?"desk-pane source-max":"desk-pane"}>
          {!expanded && <ResizeHandle edge="left" label="Resize inspector" controls="secondary" min={290} max={typeof window==="undefined"?840:Math.max(290,window.innerWidth-620)} value={width} defaultValue={392} onChange={resize}/>}
          <PaneHeader tabs={tabs} tab={selected} selectTab={selectTab} expanded={expanded} onExpand={()=>expand(!expanded)} closeInspector={closePane}/>
          <div id="inspector-panel" role="tabpanel" aria-labelledby={"inspector-tab-"+selected}>
            <div hidden={selected!=="Inspector"}><Inspector ui={ui} dispatch={dispatch} io={io} onLink={onLink} disclosureAvailable={disclosureAvailable} onCheckConnection={checkConnection}/></div>
            {!presenting && (
              <div hidden={selected!=="Files"} className="desk-files">
                <DeskFiles
                  active={visible && selected === "Files"}
                  scope={"desk:" + (data?.status.org ?? "local")}
                  request={source}
                  devicePane={files.pane}
                  deviceDirty={files.dirty}
                  onHighlight={!data?.status.presenting ? (item) => { if (!compose) composing(true); insert({ ...item, consume: () => insert(undefined) }); } : undefined}
                  onDiscuss={compose ? (words) => void askAboutItems(words) : undefined}
                />
              </div>
            )}
            {selected==="Context" && data && <div className="desk-info">
              {!presenting && surfaces.side}
              <h3>{data.status.openCase?.purpose??"No open case"}</h3><p>{waitingWords(data.status)} waiting · {data.notes.length} notes</p>
              {data.sources.map(line=><p key={line.name}><b>{line.name}</b> · {line.words}</p>)}
              {data.notes.map(n=><button key={n.note_id} onClick={()=>{onLink("note",n.note_id);go("Inspector")}}>{n.body.slice(0,92)}</button>)}
            </div>}
            {selected==="Changes" && data && <div className="desk-info"><h3>Recent activity</h3>
              {!presenting && files.changes.map((line,i)=><p key={i}>{line}</p>)}
              {data.activity.map(a=><p key={a.id}>{a.text}</p>)}
              {!data.activity.length && (presenting||!files.changes.length) && <p>No recent activity.</p>}
              {history.length>0 && <RevisionList history={history} timeZone={data.timezone} onLink={onLink} source={io.source}/>}
            </div>}
            {selected==="Config" && data && !presenting && <div className="desk-surfaces">{surfaces.manager}</div>}
            {selected==="Config" && data && <div className="desk-info"><h3>Desk configuration</h3><p>Setup · {data.status.setup??"None"}</p>
              <p>Time zone · {data.timezone}</p><p>Rulebook · {data.status.rules}</p>
              <button onClick={()=>io.setPresenting(!presenting)}>{presenting?"Stop presenting":"Start presenting"}</button>
              <button onClick={()=>dispatch({type:"open-layer",kind:"keys"})}>Keyboard shortcuts</button>
            </div>}
          </div>
        </section>
      </div>
      {ui.layers.map((layer, index) =>
        layer.kind === "quick" ? (
          <QuickMenu key={index} {...props} />
        ) : layer.kind === "keys" ? (
          <Layer key={index} id="keys" title="All keys" onClose={() => dispatch({ type: "escape" })}>
            <table className="keys">
              <tbody>
                {KEY_TABLE.map((row) => (
                  <tr key={row.keys}>
                    <th scope="row">{row.keys}</th>
                    <td>{row.does}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Layer>
        ) : (
          <Layer key={index} id="history" title="Earlier wording" onClose={() => dispatch({ type: "escape" })}>
            {history.length === 0 ? <p className="empty">{ui.selection === null ? "Select a note first." : "Loading the earlier wording…"}</p> : <RevisionList history={history} timeZone={data?.timezone ?? "UTC"} onLink={onLink} source={io.source} />}
          </Layer>
        ),
      )}
      <p className="sr-only" aria-live="polite" data-live>
        {data === null ? "" : `${dayLabel(ui.day ?? data.today)}. ${data.status.waitingUnknown ? `Needs you: ${waitingWords(data.status)}.` : `${data.status.waiting} waiting for you.`}`}
      </p>
    </div>
  );
}
