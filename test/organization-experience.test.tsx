/** @jsxImportSource react */
/**
 * What a person reads about their organization: the eight kinds that need them, a responsibility and its changes, and what would
 * happen if. Drawn from the shapes Workbench sends, and from the shapes of a Workbench that does not send the new parts yet.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { Access } from "../src/adapters/workshop.ts";
import { changeTogether } from "../src/capabilities/organization-direction.ts";
import { askWhatIf, decisionsMade, readOverview, tiesOf, type OverviewView } from "../src/capabilities/organization-overview.ts";
import { whatIf } from "../src/capabilities/organization-what-if.ts";
import { answerMatter, asHappened, changeWork, dutiesIn, readAttention, readWork, served, type AttentionItem, type Change, type Duty } from "../src/capabilities/organization-work.ts";
import { changeOrganization, type OrganizationPorts } from "../src/capabilities/organization.ts";
import type { EventMap, Institution, Interaction } from "../src/domain/organization/manifest.ts";
import { START, deskReducer, stillThePreview, type UiState } from "../src/ui/desk/attention.ts";
import { BANNED } from "../src/ui/desk/banned-words.ts";
import { buildDecide } from "../src/ui/desk/decide-build.ts";
import type { DecideState } from "../src/ui/desk/model.ts";
import { Duties, healthOf, LAST } from "../src/ui/desk/organization/Duties.tsx";
import { shortName, shownFor, whenSaid } from "../src/ui/desk/organization/intentions.ts";
import { NEEDS, needsShown, type NeedKind } from "../src/ui/desk/organization/needs.ts";
import { Teams, Ties } from "../src/ui/desk/organization/Overview.tsx";
import { START_PLACE, goTo } from "../src/ui/desk/organization/place.ts";
import { IfShown } from "../src/ui/desk/organization/WhatIf.tsx";
import { Decide } from "../src/ui/desk/views/Decide.tsx";
import { deskState } from "./support/desk-fixture.ts";
import { createSqliteStore } from "./support/organization-store.ts";

const NOW = Date.parse("2026-12-26T12:00:00Z"), text = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
/** Words of the machinery that a customer never needs, beside the ones no screen may show. */
const INNER = [...BANNED, ...(["mandate", "dispatch", "episode", "event subscription", "substrate", "projection", "dormant", "topology", "orchestrat\\w*", "policy engine", "null", "undefined", "NaN"].map((name) => ({ name, pattern: new RegExp(`\\b${name}s?\\b`, "i") })))];
export const innerWords = (html: string): string[] => INNER.filter((b) => b.pattern.test(text(html))).map((b) => b.name);

// ── what waits for a person ──
const base = { at: "2026-12-26T06:00:00Z", since: "2026-12-26T06:00:00Z", title: "Watch the disk", institutionId: "i-1", institution: "Operations", worldRef: "w", mandateId: "m-1", caseId: null, step: null, evidence: [], recommend: null, who: { institution: "Operations", holder: "Alex" }, stake: "Two teams count on the disk", ifNothing: "Nothing starts until you answer" } as const;
const item = (kind: AttentionItem["kind"], id: string, choices: readonly (readonly [string, string, string])[], more: Partial<AttentionItem> = {}): AttentionItem => ({ ...base, id, kind, asks: "Go on?", because: "The disk is full", standing: "observed", digest: `d-${id}`, choices: choices.map(([id, label, then]) => ({ id, label, then })), ...more });
const terms: Duty["terms"] = { title: "Watch the disk", direction: "Look at the disk and say when it fills.", serves: { kind: "measure", name: "disk_left" }, owner: "Founder", watches: [{ kind: "calendar", recurrence: { kind: "daily", time: "09:00", timezone: "UTC" } }], doneWhen: ["It is written down"], facts: {}, workspaceId: "w", startNow: false, limits: { open: 1, perDay: 5, tokens: 200_000 }, failuresBeforePause: 2, claims: [], priority: 0, expiresAt: "2027-06-01T00:00:00Z" };
const change: Change = { id: "c-1", kind: "duty.revise", by: { institution: "i-1", case: "case-1", step: "look", holder: "Bo" }, target: { id: "m-1", title: "Watch the disk" }, terms: { ...terms, limits: { ...terms.limits, perDay: 2 } }, reason: "Three of five looks a day found nothing", status: "waiting", digest: "x",
  answers: { coveredBy: { value: null, because: "Nobody else looks at the disk" }, teamsAble: { value: [{ id: "i-1", title: "Operations" }], because: "It has the tools" }, temporaryEnough: { value: false, because: "It never ends" }, standingCheaper: { value: true, because: "It came up 9 times" }, needsAuthority: { value: { holder: "Alex" }, because: "It changes a limit" } } };
const KINDS: Readonly<Record<NeedKind, AttentionItem>> = {
  judgment: item("step", "s1", [["holds", "It holds up", "The case goes on"], ["fails", "It does not hold up", "The case stops"]], { caseId: "case-1", step: "check-value", role: "OperationsChecker", facts: { used_percent: 91 }, evidence: [{ step: "read-value", by: "Bo", verdict: "holds", output: "91 of 100", assignmentId: "as-1" }], recommend: { choice: "holds", because: "Bo checked it" } }),
  blocked: item("stopped", "s2", [["again", "Try again", "It is done once more"], ["close", "Leave it", "The case is closed"]], { caseId: "case-2" }),
  exception: item("paused", "s3", [["resume", "Let it go on", "It starts again"], ["end", "End it", "It starts nothing more"]]),
  permission: item("paused", "s4", [["more", "Allow as much again", "It goes on"], ["end", "End it", "It starts nothing more"]]),
  clash: item("conflict", "s5", [["first", "Watch the disk first", "Clean the disk waits"], ["after", "Clean the disk first", "Watch the disk waits"], ["both", "Both go on", "Neither waits"]], { standing: "inferred", between: [{ id: "m-1", title: "Watch the disk" }, { id: "m-2", title: "Clean the disk" }] }),
  change: item("change", "s6", [["approve", "Change it", "Its next steps go by the new words"], ["decline", "Leave it as it is", "Nothing changes"]], { proposal: change, count: 4 }),
  found: item("change", "s7", [["approve", "Look into it", "A case is opened"], ["decline", "Not now", "Nothing changes"]], { proposal: { ...change, id: "c-2", kind: "capability.need", terms: null } }),
  risk: item("ended", "s8", [["wait", "Give it as long again", "You are asked again"], ["close", "Leave it", "The case is closed"]], { caseId: "case-3" }),
};
const listed = (items: readonly AttentionItem[]): DecideState => buildDecide({ inbox: { state: "not_configured" }, moves: [], caseApprovals: { kind: "none" }, holds: new Map(), matters: items });
const draw = (decide: DecideState, ui: UiState = START): string => renderToStaticMarkup(<Decide ui={ui} data={{ ...deskState(), decide }} dispatch={() => undefined} confirm={() => undefined} release={() => undefined} onLink={() => undefined} nowMs={NOW} />);

describe("Needs You", () => {
  test("each of the eight kinds is there once, told apart by its word, and says everything a person needs", () => {
    const html = draw(listed(Object.values(KINDS))), cards = html.split('data-card-id="').slice(1);
    expect(cards.length).toBe(8);
    for (const kind of Object.keys(KINDS) as NeedKind[]) {
      const card = cards.find((c) => c.startsWith(`organization:${KINDS[kind].id}"`))!, words = text(`<${card}`);
      expect(card).toContain(`data-need="${kind}"`);
      expect(words).toContain(NEEDS[kind].word);
      for (const said of ["Asked by", "Alex answers for Operations", "Two teams count on the disk", "If you do nothing: nothing starts until you answer", "Where each choice leads"]) expect(words).toContain(said);
      for (const c of KINDS[kind].choices) { expect(words).toContain(c.label); expect(words).toContain(c.then); expect(card).toContain(`data-answer="${c.id}"`); }
    }
    expect(new Set(Object.values(NEEDS).map((n) => n.word)).size).toBe(8);
    expect(innerWords(html)).toEqual([]);
  });
  test("what is not needed to choose is folded, and what was worked out never reads as seen", () => {
    const card = draw(listed([KINDS.clash])), first = card.slice(0, card.indexOf("Why, and what it rests on"));
    expect(text(first)).toContain("Worked out, not seen");
    for (const later of ["Two teams count on the disk", "Alex answers for"]) expect(text(first)).not.toContain(later);
    expect(card).toMatch(/<details class="need-more"><summary>/);
    expect(text(draw(listed([KINDS.risk])))).not.toContain("Worked out, not seen");
  });
  test("a proposal reads as a reasoned recommendation, with what was looked up first", () => {
    const words = text(draw(listed([KINDS.change])));
    for (const said of ["Bo, for Operations", "Is it looked after already? No. Nobody else looks at the disk", "It came up 9 times", "at most 2 a day", "3 more just like it. One answer settles all 4."]) expect(words).toContain(said);
  });
  test("a matter that nobody may settle yet has no answer to press, and says what to do about that", () => {
    const html = draw(listed([{ ...KINDS.blocked, choices: [], who: { institution: "No team above both", holder: "" }, ifNothing: "Both go on. Nobody answers for every side: let one person decide in each of these teams" } as AttentionItem])), words = text(html);
    expect(words).toContain("There is nothing you can answer here now.");
    expect(words).toContain("let one person decide in each of these teams");
    expect(words).not.toContain("answers for No team above both");
    expect(html).not.toContain("data-answer=");
  });

  test("a Workbench without the new parts is shown without them, and nothing is made up in their place", () => {
    const { who, stake, ifNothing, since, ...old } = KINDS.blocked, html = draw(listed([old as AttentionItem])), words = text(html);
    expect(words).toContain("Try again");
    for (const absent of ["What hangs on it", "If you do nothing", "Why you"]) expect(words).not.toContain(absent);
    expect(innerWords(html)).toEqual([]);
  });
  test("a burst from one responsibility is one thing, and none of it is lost", () => {
    const burst = Array.from({ length: 12 }, (_, n) => ({ ...KINDS.blocked, id: `b${n}`, caseId: `case-${n}` })), decide = listed([...burst, KINDS.risk]), groups = needsShown(decide.cards);
    expect(groups.length).toBe(2);
    expect(groups.flatMap((g) => [g.lead, ...g.rest]).length).toBe(13);
    const words = text(draw(decide));
    expect(words).toContain("13 things wait for you"); expect(words).toContain("11 more like this from the same responsibility");
  });
  test("a third choice is shown once more before it is done, with what it does", () => {
    const decide = listed([KINDS.clash]), ui = deskReducer({ ...START, data: { ...deskState(), decide } }, { type: "preview-open", cardId: "organization:s5", choice: "option:both" });
    const words = text(draw(decide, ui));
    expect(words).toContain("Neither waits"); expect(words).toContain("The button applies to exactly the preview above");
  });
  test("many can be narrowed by kind and by words", () => {
    const decide = listed(Array.from({ length: 30 }, (_, n) => ({ ...(n % 2 ? KINDS.blocked : KINDS.risk), id: `n${n}`, mandateId: `m-${n}`, institution: `Team ${n}` })));
    expect(needsShown(decide.cards, { needFind: "team 7", needOnly: null }).length).toBe(1);
    expect(needsShown(decide.cards, { needFind: "", needOnly: "risk" }).length).toBe(15);
    expect(draw(decide)).toContain('aria-label="Only one kind"');
  });
});

// ── a responsibility ──
const duty = (more: Partial<Duty> = {}): Duty => ({ mandateId: "m-1", institutionId: "i-1", institution: "Operations", worldRef: "w", terms, by: "ana", at: "2026-12-20T00:00:00Z", status: "active", state: "dormant", paused: null, wait: null, next: "2026-12-27T09:00:00Z", expiresAt: terms.expiresAt, used: 0, allowed: 200_000, settled: 0, stopped: 0, waiting: 0, episodes: [], overlaps: [], digest: null, ...more });
const open = { institution: { institutionId: "i-1", status: "active", revisions: [{ bindings: [{ role: "Founder", substrate: "person", participant: "Alex" }] }] }, cases: [], current: true } as never;
const duties = (all: Duty[]): string => renderToStaticMarkup(<Duties work={{ connected: true, words: "", institutions: [], duties: all, resources: [] }} open={open} model={{ policies: [], measures: [], interactions: [] } as never} busy={false} send={async () => true} />);
const settledDays = (n: number) => Array.from({ length: n }, (_, i) => ({ caseId: `c${i}`, why: "Daily", at: new Date(NOW - i * 86_400_000).toISOString(), status: "settled" as const }));

describe("a standing responsibility", () => {
  test("says its promise, who, when, limits, authority, results and how it is", () => {
    goTo({ duty: "m-1" });
    const html = duties([duty({ settled: 3, stopped: 1, used: 20_000, episodes: settledDays(3), terms: { ...terms, intervene: "used_percent > 95", allows: ["duty.retire"] } })]), words = text(html);
    for (const said of ["Look at the disk and say when it fills.", "Every day at 09:00", "Alex, as Founder", "One case at a time, at most 5 a day", "3 settled, 1 stopped", "Asks you first when used percent > 95", "May do without asking end this", "They cannot act outside Workbench", "Pause", "Change", "What if…", "End it"]) expect(words).toContain(said);
    expect(innerWords(html)).toEqual([]);
    goTo(START_PLACE);
  });
  test("asleep is calm, held and paused say what they wait for, and only what went wrong looks wrong", () => {
    expect(healthOf(duty()).tone).toBe("calm");
    expect(healthOf(duty({ state: "working" })).tone).toBe("good");
    expect(healthOf(duty({ state: "held", wait: { kind: "contested", resource: "test-machine", amount: 1 } }))).toEqual({ tone: "wait", words: "Held back: waiting its turn for test-machine" });
    expect(healthOf(duty({ episodes: [{ caseId: "c", why: "", at: "2026-12-26T00:00:00Z", status: "stopped" }] })).tone).toBe("bad");
    // Things waiting to start are not things waiting for the person.
    expect(healthOf(duty({ waiting: 3 })).tone).toBe("calm");
    expect(text(duties([duty({ waiting: 3 })]))).not.toContain("waiting for you");
  });
  test("a change is shown beside what it would change", () => {
    const words = text(duties([duty(), duty({ mandateId: "m-9", status: "proposed", state: "proposed", digest: "d", terms: { ...terms, limits: { ...terms.limits, perDay: 2 } }, overlaps: [{ mandateId: "m-1", title: terms.title, institution: "Operations", same: "the same" }] })]));
    expect(words).toContain("This would change “Watch the disk”"); expect(words).toContain("Cases a day 5 2"); expect(words).toContain("Use the new one");
    expect(words).not.toContain("Start it");
  });
  test("ordinary words give the time and the name; what they do not say is not guessed from them", () => {
    expect(whenSaid("Every Monday at 7 look at the defects")).toEqual({ weekday: 1, time: "07:00" });
    expect(whenSaid("Look at the bill every day at 5:30 pm")).toEqual({ weekday: null, time: "17:30" });
    expect(whenSaid("Look at 3 teams")).toBeNull();
    expect(shortName("Every Monday at 9 look at the open defects. Name three.")).toBe("Look at the open defects");
  });
  test("the plain wishes are answered at once, the others go to a worker", () => {
    for (const [words, shown] of [["Tell me what needs my attention", "needs-me"], ["What is waiting for me?", "needs-me"], ["Monitor our operational commitments", "commitments"], ["Establish a team to handle this", "new-team"], ["Show me what would happen if we changed this responsibility", "what-if"], ["Explain why this decision was made", "why"],
      ["Find opportunities to improve our product", null], ["Keep our repositories healthy", null], ["Prepare us for the next release", null], ["Investigate why this keeps happening", null]] as const) expect({ words, shown: shownFor(words) }).toEqual({ words, shown });
  });
});

// ── all of it at once, and what would happen if ──
const teams = (n: number): OverviewView => ({ connected: true, words: "", changes: null, clashes: [], ties: [], tiesInAll: 0, teams: Array.from({ length: n }, (_, i) => ({ id: `t${i}`, institution: `i${i}`, institutions: [`i${i}`], title: `Team ${i}`, about: "", synthetic: false, standing: "observed", state: i % 3 ? "asleep" : "waiting", needs: i % 3 ? 0 : 1, duties: [], cases: 0 })) });
describe("the overview", () => {
  test("three teams are three lines: no search, no groups, no empty parts", () => {
    const html = renderToStaticMarkup(<><Teams view={teams(3)} /><Ties view={teams(3)} toNeeds={() => undefined} /></>);
    expect(html.match(/data-team=/g)?.length).toBe(3);
    for (const none of ["type=\"search\"", "org-group", "org-ties"]) expect(html).not.toContain(none);
  });
  test("a team that waits says what it asks, and another team's question is not put under it", () => {
    const three = teams(3), view = { ...three, teams: three.teams.map((t) => ({ ...t, title: "Same name" })) };
    const words = text(renderToStaticMarkup(<Teams view={view} toNeeds={() => undefined} waiting={[{ card: "a", title: "Does the work hold up?", institution: "i1" }, { card: "b", title: "Somebody else's", institution: "i99" }]} />));
    expect(words.split("Asks you: Does the work hold up?").length).toBe(2); expect(words).not.toContain("Somebody else's");
  });
  test("three thousand are groups with their sums, not three thousand lines", () => {
    const html = renderToStaticMarkup(<Teams view={teams(3000)} />), words = text(html);
    expect(html.match(/data-team=/g)!.length).toBeLessThanOrEqual(30);
    expect(words).toContain("Your 3,000 teams"); expect(words).toContain("1,000 wait for you, 2,000 are asleep");
  });
  test("teams that wait for, share with or count on each other say so in a sentence", () => {
    const a = duty({ institutionId: "i1", terms: { ...terms, claims: [{ resource: "test-machine", amount: 2 }] } }), b = duty({ mandateId: "m-2", institutionId: "i2", terms: { ...terms, title: "Clean the disk", claims: [{ resource: "test-machine", amount: 2 }], watches: [{ kind: "event", source: "institution:i1", type: "settled", when: null }] } });
    const ties = tiesOf([a, b], [{ resource: "test-machine", amount: 3, why: "", used: 0 }]);
    const view: OverviewView = { ...teams(3), ties, tiesInAll: ties.length, clashes: [{ item: "conflict:1", title: "Both want the machine", because: "One is not enough", standing: "inferred", institution: "i1" }] };
    const words = text(renderToStaticMarkup(<Ties view={view} toNeeds={() => undefined} />));
    expect(words).toContain("waits for Team 1 : “Clean the disk” starts when a case there is settled");
    expect(words).toContain("there is not enough for everyone at once"); expect(words).toContain("(worked out, not seen)"); expect(words).toContain("Settle it in Needs You");
  });
});
import { keptEnd, keptWatch } from "../src/ui/desk/organization/Duties.tsx";
import { showsCreate } from "../src/ui/desk/views/Organization.tsx";
import { horizonEnv } from "./support/organization-rig.ts";

const CHARTER = readFileSync(join(import.meta.dir, "../examples/organizations/research/documents/CHARTER.md"), "utf8");
const step = (id: string, performed_by: string): Interaction => ({ id, semantic_ref: `r::${id}`, declaration_key: `concept:${id}`, resource: id, from: "A", to: "A", performed_by, kind: "work", after: [], reviews: null, when: null, requires_person: false, within_minutes: null, evidence: null, basis: "declared", source: [] });
const compiled = (sea: string, namespace: string): { institution: Institution; event_map: EventMap } => {
  const world_ref = `world:${namespace}@sha256:${createHash("sha256").update(sea).digest("hex")}`;
  return { institution: { schema_version: "domainforge-institution/v1", status: "proposed", namespace, world_ref, units: [], roles: [{ name: "Analyst", semantic_ref: "r::Analyst", units: [], performs: [], reviews: [], independent_of: [], may_be: [] }], interactions: [step("draft-finding", "Analyst")], policies: [], measures: [], gaps: [] }, event_map: { schema_version: "domainforge-event-map/v1", namespace, world_ref, operations: [], concepts: [] } } as never;
};
const READS = new Set(["institution.list", "institution.read", "mandate.list", "cell.list", "institution.attention", "change.list", "organization.overview"]);
type Asked = { capability: string; input: Record<string, unknown> };
/** An approved team with two responsibilities, and a Workbench that keeps what it is asked. `fail` refuses one capability. */
async function world(shape: (worldRef: string) => { mandates: Duty[]; items?: AttentionItem[] }, fail: (a: Asked) => string | null = () => null, changes: Change[] = []) {
  const root = mkdtempSync(join(tmpdir(), "org-exp-")), db = createSqliteStore(join(root, "desk.sqlite")), asked: Asked[] = [], codes: string[] = [];
  let clock = 0, reads = 0;
  const store = new Proxy(db.store, { get: (t, k) => { const v = Reflect.get(t, k); return typeof v !== "function" ? v : (...a: unknown[]) => { if (k === "listRecords") reads++; return v.apply(t, a); }; } });
  const ports: OrganizationPorts = { store, who: { tenant: "t", operator: "ana" }, now: () => new Date(NOW + 1000 * clock++), compiler: { compile: async (sea, name) => ({ state: "compiled", ...compiled(sea, name) }) }, confirm: async (operation) => { codes.push(operation); return null; } };
  const make = async (title: string, namespace: string) => {
    const o = await changeOrganization(ports, { op: "create", title, namespace, origin: "designed", synthetic: true, documents: [{ id: "CHARTER", title: "CHARTER.md", text: CHARTER }] });
    return changeOrganization(ports, { op: "approve", id: o.id, expected_rev: o.rev, world_ref: (o.draft.compiled as { institution: Institution }).institution.world_ref });
  };
  const team = await make("Operations", "operations"), ref = team.approved!.institution.world_ref, state = shape(ref);
  codes.length = 0;
  const client = { invoke: async (capability: string, input: unknown) => {
    const a = { capability, input: input as Record<string, unknown> }; asked.push(a);
    const no = fail(a); if (no) throw new Error(no);
    if (capability === "institution.list") return { institutions: [{ institutionId: "i-1", title: "Operations", status: "active", revision: 1, worldRef: ref, cases: 1 }] };
    if (capability === "institution.read") return { institution: { institutionId: "i-1", title: "Operations", status: "active", worldRef: ref, revision: 1, digest: "d", revisions: [{ revision: 1, bindings: [] }] }, plan: { blockers: [], canActivate: true }, cases: [] };
    if (capability === "mandate.list") return { mandates: structuredClone(state.mandates), resources: [{ resource: "test-machine", amount: 3, why: "", used: 2 }] };
    if (capability === "institution.attention") return { items: state.items ?? [] };
    if (capability === "mandate.manage") { const d = state.mandates.find((m) => m.mandateId === a.input.mandateId)!; Object.assign(d, { status: a.input.action === "pause" ? "paused" : a.input.action === "end" ? "ended" : "active" }); return {}; }
    if (capability === "change.list") return { changes };
    return {};
  } };
  return { ports, access: { kind: "ready", client } as unknown as Access, asked, codes, team, make, reads: () => reads, wrote: () => asked.filter((a) => !READS.has(a.capability)).map((a) => [a.capability, a.input.action].filter(Boolean).join(" ")), clean: () => { db.close(); rmSync(root, { recursive: true, force: true }); } };
}
const pair = (ref: string): Duty[] => [duty({ worldRef: ref, episodes: settledDays(6), terms: { ...terms, claims: [{ resource: "test-machine", amount: 2 }] } }), duty({ worldRef: ref, mandateId: "m-2", episodes: settledDays(4), terms: { ...terms, title: "Clean the disk", claims: [{ resource: "test-machine", amount: 2 }] } })];

describe("what would happen if", () => {
  test("it is worked out from the model and what was seen, changes with it, and writes nothing", async () => {
    const w = await world((ref) => ({ mandates: pair(ref) }));
    try {
      const before = JSON.stringify(w.ports.store && (await w.ports.store.listRecords("horizon-organizations")));
      for (const change of [{ kind: "pause" }, { kind: "end" }, { kind: "daily", perDay: 1 }, { kind: "first", over: "m-2" }]) await changeTogether(w.ports, w.access, { op: "what_if", duty: "m-1", change });
      expect(w.wrote()).toEqual([]); expect(w.codes).toEqual([]);
      expect(JSON.stringify(await w.ports.store.listRecords("horizon-organizations"))).toBe(before);
    } finally { w.clean(); }
    const [a, b] = pair("w") as [Duty, Duty], scarce = [{ resource: "test-machine", amount: 3, why: "", used: 0 }], plenty = [{ ...scarce[0]!, amount: 9 }];
    const said = (r: typeof scarce): string => whatIf(a, { kind: "first", over: "m-2" }, [a, b], r)!.lines.map((l) => l.words).join(" ");
    expect(said(scarce)).toContain("“Clean the disk” would wait until that case ends."); expect(said(plenty)).toContain("so it would not wait");
    expect(whatIf(a, { kind: "pause" }, [a, b], scarce)!.lines.some((l) => l.basis === "guess")).toBe(true);
    expect(whatIf({ ...a, episodes: [] }, { kind: "pause" }, [a, b], scarce)!.unknown.join(" ")).toContain("has not run long enough to tell");
  });
  test("both ways a clash could go are tried on both teams, and neither reads as real", async () => {
    const w = await world((ref) => ({ mandates: pair(ref), items: [item("conflict", "conflict:1", [["first", "Watch the disk first", ""], ["after", "Clean the disk first", ""], ["both", "Both go on", ""]], { worldRef: "", institutionId: "" })] }));
    try {
      // Workbench names no one team on a clash. It is still this person's, and is never dropped.
      const { items, notices } = await readAttention(w.ports, () => w.access);
      expect(items.map((i) => [i.institutionId, i.between?.map((b) => b.id)])).toEqual([["i-1", ["m-1", "m-2"]]]); expect(notices).toEqual([]);
      await answerMatter(w.ports, w.access, { item: "conflict:1", choice: "both", digest: "d-conflict:1", note: null });
      expect(w.wrote()).toEqual(["institution.answer"]);
      for (const [one, over] of [["m-1", "m-2"], ["m-2", "m-1"]]) {
        const { if: found } = await askWhatIf(w.ports, w.access, { op: "what_if", duty: one, change: { kind: "first", over } }), html = renderToStaticMarkup(<IfShown found={found} />);
        expect(html).toContain("data-hypothetical"); expect(text(html)).toStartWith("Not real. Nothing was changed.");
        expect(new Set(found.lines.map((l) => l.team)).has("Operations")).toBe(true); expect(text(html)).toContain("Watch the disk"); expect(text(html)).toContain("Clean the disk");
      }
      await expect(askWhatIf(w.ports, w.access, { op: "what_if", duty: "someone-elses", change: { kind: "end" } })).rejects.toThrow("no such standing responsibility");
    } finally { w.clean(); }
  });
});

describe("changing a responsibility", () => {
  const proposed = (ref: string): Duty[] => [duty({ worldRef: ref, terms: { ...terms, intervene: "used > 95", limits: { ...terms.limits, payment: 40 } } }), duty({ worldRef: ref, mandateId: "m-9", status: "proposed", state: "proposed", digest: "new", overlaps: [{ mandateId: "m-1", title: terms.title, institution: "Operations", same: "" }] })];
  const body = (w: Awaited<ReturnType<typeof world>>, more: Record<string, unknown>) => ({ id: w.team.id, institution: "i-1", ...more });
  test("the old one rests, the new one starts, and only then the old one ends", async () => {
    const w = await world((ref) => ({ mandates: proposed(ref) }));
    try { await changeWork(w.ports, w.access, body(w, { op: "replace_duty", duty: "m-9", digest: "new", replaces: "m-1" })); expect(w.wrote()).toEqual(["mandate.manage pause", "mandate.activate", "mandate.manage end"]); expect(w.codes).toEqual(["horizon.organization.duty"]); } finally { w.clean(); }
  });
  test("when the new one cannot start, the old one goes on and that is said", async () => {
    const w = await world((ref) => ({ mandates: proposed(ref) }), (a) => (a.capability === "mandate.activate" ? "This has changed since it was shown" : null));
    try { await expect(changeWork(w.ports, w.access, body(w, { op: "replace_duty", duty: "m-9", digest: "new", replaces: "m-1" }))).rejects.toThrow("The old one goes on as it was."); expect(w.wrote()).toEqual(["mandate.manage pause", "mandate.activate", "mandate.manage resume"]); } finally { w.clean(); }
  });
  test("what the form has no field for is kept, so a person is still asked first", async () => {
    const w = await world((ref) => ({ mandates: proposed(ref) }));
    try {
      await changeWork(w.ports, w.access, body(w, { op: "duty", like: "m-1", terms: { title: terms.title, direction: "Look.", serves: terms.serves, owner: "Founder", watches: terms.watches, done_when: ["x"], limits: { open: 1, perDay: 2, tokens: 5000 }, claims: [], priority: 0, ends: "2027-02-01T00:00:00", workspace: "w", start_now: false } }));
      expect(w.asked.find((a) => a.capability === "mandate.propose")!.input).toMatchObject({ intervene: "used > 95", limits: { perDay: 2, payment: 40 } });
    } finally { w.clean(); }
  });
});

describe("the whole organization", () => {
  test("what is kept in mind about a team is thrown away when it changes", async () => {
    const w = await world((ref) => ({ mandates: pair(ref) }));
    try {
      await readOverview(w.ports, w.access); const read = w.reads(); await readOverview(w.ports, w.access);
      expect(w.reads()).toBe(read);
      await w.make("Product", "product");
      expect((await readOverview(w.ports, w.access)).teams.map((t) => t.title).sort()).toEqual(["Operations", "Product"]);
    } finally { w.clean(); }
  });
  test("when Workbench does not answer, the teams stay and none of them claims to be well", async () => {
    const w = await world((ref) => ({ mandates: pair(ref) }), () => "gone");
    try { const v = await readOverview(w.ports, w.access); expect(v.connected).toBe(false); expect(v.teams.map((t) => t.state)).toEqual(["unknown"]); expect(text(renderToStaticMarkup(<Teams view={v} />))).toContain("Not known just now"); } finally { w.clean(); }
  });
  test("asking why gives decisions people made, and none that nobody made", async () => {
    const w = await world((ref) => ({ mandates: pair(ref) }));
    try { expect((await decisionsMade(w.ports, w.access)).decisions).toEqual([]); expect(w.wrote()).toEqual([]); } finally { w.clean(); }
  });
});
test("a screen that shows the machinery is caught", () => { expect(innerWords("<p>The mandate was dispatched: undefined</p>")).toEqual(["mandate", "undefined"]); });

describe("what the desk must not do", () => {
  const items = (more: Partial<AttentionItem>) => (ref: string) => ({ mandates: pair(ref), items: [item("change", "change:c-1", [["approve", "Yes", ""], ["decline", "No", ""]], { worldRef: ref, ...more })] });
  test("one answer for several lists and pins every matter it settles", () => {
    const alike = [1, 2, 3].map((n) => ({ id: `stopped:${n}`, caseId: `case-${n}`, title: `Watch disk ${n}`, digest: `d-${n}` }));
    const card = listed([{ ...KINDS.blocked, count: 3, alike }]).cards[0]!;
    for (const one of alike) expect(card.preview.touches.join("\n")).toContain(`${one.title} (${one.caseId})`);
    expect(card.preview.limits).toBe("These 3 matters, each listed here, and no other.");
    expect(card.preview.records).toEqual([{ ref: "s2", expected_digest: "d-s2" }, ...alike.map((a) => ({ ref: a.id, expected_digest: a.digest }))]);
  });
  test("a replacement that changed since it was shown leaves the old one alone", async () => {
    const w = await world((ref) => ({ mandates: [duty({ worldRef: ref }), duty({ worldRef: ref, mandateId: "m-9", status: "proposed", state: "proposed", digest: "new" })] }));
    try {
      await expect(changeWork(w.ports, w.access, { id: w.team.id, institution: "i-1", op: "replace_duty", duty: "m-9", digest: "stale", replaces: "m-1" })).rejects.toThrow("has changed since it was shown");
      expect(w.wrote()).toEqual([]); expect(w.codes).toEqual([]);
    } finally { w.clean(); }
  });
  test("a preview that was cancelled, opened again or edited is not the one that was confirmed", () => {
    const ui: UiState = { ...START, data: { ...deskState(), decide: listed([KINDS.blocked]) } }, open = (from: UiState): UiState => deskReducer(from, { type: "preview-open", cardId: "organization:s2", choice: "accept" });
    const first = open(ui), asked = first.decision!;
    expect(stillThePreview(asked, deskReducer(first, { type: "decision-busy" }).decision)).toBe(true);
    expect(stillThePreview(asked, open(deskReducer(first, { type: "preview-close" })).decision)).toBe(false);
    expect(stillThePreview(asked, deskReducer(first, { type: "reason", text: "another" }).decision)).toBe(false);
  });
  for (const capability of ["mandate.list", "change.list"]) test(`${capability} failing is said, never shown as nothing waiting`, async () => {
    const w = await world(items(capability === "mandate.list" ? { kind: "conflict", worldRef: "" } : {}), (a) => (a.capability === capability ? "gone" : null));
    try { const seen = await readAttention(w.ports, () => w.access); expect(seen.unasked).not.toBeNull(); expect(seen.items).toEqual([]); } finally { w.clean(); }
  });
  for (const [digest, shown] of [["d-change:c-1", true], ["other", false]] as const) test(`a change is shown only in the version asked about (${digest})`, async () => {
    const w = await world(items({}), () => null, [{ ...change, digest }]);
    try { expect((await readAttention(w.ports, () => w.access)).items[0]!.proposal !== undefined).toBe(shown); } finally { w.clean(); }
  });
  test("a team that cannot be read is not shown as idle, nor its decisions as none", async () => {
    const w = await world((ref) => ({ mandates: [] as Duty[] }), (a) => (a.capability === "institution.read" ? "gone" : null));
    try {
      await expect(decisionsMade(w.ports, w.access)).rejects.toThrow();
      expect((await readOverview(w.ports, w.access)).connected).toBe(false);
    } finally { w.clean(); }
  });
});

describe("what a review of the pull request found", () => {
  /** The same Workbench, with its own list of working copies. */
  const listing = (access: Access, rows: readonly Record<string, unknown>[]): Access => {
    const { client } = access as unknown as { client: { invoke: (c: string, i: unknown) => Promise<unknown> } };
    return { kind: "ready", client: { invoke: async (c: string, i: unknown) => (c === "institution.list" ? { institutions: rows } : client.invoke(c, i)) } } as unknown as Access;
  };
  const copy = (id: string, worldRef: string) => ({ institutionId: id, title: "Operations", status: "active", revision: 1, worldRef, cases: 1 });

  test("every working copy that runs is counted, and a team nobody checked is not called idle", async () => {
    const w = await world((ref) => ({ mandates: [duty({ worldRef: ref, institutionId: "i-old" })] }));
    try {
      const ref = w.team.approved!.institution.world_ref;
      const [team] = (await readOverview(w.ports, listing(w.access, [copy("i-old", ref), copy("i-1", ref)]))).teams;
      expect([team!.institution, team!.institutions, team!.cases, team!.duties.length]).toEqual(["i-1", ["i-old", "i-1"], 2, 1]);
    } finally { w.clean(); }
    const many = await world(() => ({ mandates: [] }));
    try {
      const ref = many.team.approved!.institution.world_ref;
      const [team] = (await readOverview(many.ports, listing(many.access, Array.from({ length: 21 }, (_, n) => copy(`i-${n}`, ref))))).teams;
      expect(team!.state).toBe("unknown");
    } finally { many.clean(); }
  });
  test("a first trigger and an end the person did not touch are kept", () => {
    const start = { trigger: "weekly", time: "09:00", weekday: "", minutes: "60", source: "", event: "", team: "", outcome: "settled" };
    const had = { weekdays: [1, 3, 5] }, built = { weekdays: [2] };
    expect(keptWatch(had, start, start, built)).toBe(had);
    expect(keptWatch(had, start, { ...start, weekday: "2" }, built)).toBe(built);
    expect(keptEnd("2027-03-01T08:00:00.000Z", "2027-03-01")).toBe("2027-03-01T08:00:00.000Z");
    expect(keptEnd("2027-03-01T08:00:00.000Z", "2027-04-01")).toBe("2027-04-01T23:59:00");
  });
  test("a team just made is opened, not the form again", () => {
    expect(showsCreate(null, { teams: [] }, null, null)).toBe(true);
    expect(showsCreate(null, { teams: [] }, "made", { id: "made" })).toBe(false);
  });
  test("the desk under test never uses the person's own store, and scheduled work goes to the drafter", () => {
    expect(horizonEnv({ HORIZON_STORE: "/own/desk.sqlite" }, "/tmp/x", "/tmp/x/horizon.toml").HORIZON_STORE).toBe("/tmp/x/horizon.sqlite");
    expect(shownFor("Show our commitments")).toBe("commitments");
    expect(shownFor("Have the team monitor our responsibilities every Monday at 9 and report gaps")).toBeNull();
  });
});

describe("NERV-5: agent-to-agent messages stay out of Needs You while inspection links open trajectories", () => {
  test("addressed agent-to-agent messages are filtered from Needs You and every evidence link points to assignment trajectory inspection", async () => {
    const { filterHumanAttentionItems } = await import("../src/capabilities/organization-work.ts");
    const agentLeak = {
      ...KINDS.judgment,
      id: "agent-msg:m-99",
      kind: "team_message",
      visibility: "addressed",
      summary: "INTERNAL_AGENT_COORDINATION_TEXT",
    } as unknown as AttentionItem;
    const filtered = filterHumanAttentionItems([KINDS.judgment, agentLeak]);
    expect(filtered.map((x) => x.id)).toEqual([KINDS.judgment.id]);

    const html = draw(listed(filtered));
    expect(html).not.toContain("INTERNAL_AGENT_COORDINATION_TEXT");
    expect(html).toContain('/workbench/#trajectories/assignment%3Aas-1');
  });
});

describe("critic UX blockers (#316)", () => {
  test("Nav explains when the case keeper is unavailable instead of rendering an inert Open a case link", async () => {
    const { Nav } = await import("../src/ui/desk/Nav.tsx");
    const unavailable = deskState();
    const withReason = { ...unavailable, cases: [], home: { ...unavailable.home, caseTemplatesUnavailable: "The case keeper is not set up here." } };
    const blocked = renderToStaticMarkup(<Nav ui={START} data={withReason} dispatch={() => undefined} />);
    expect(blocked).toContain("The case keeper is not set up here.");
    expect(blocked).not.toContain('href="/desk#open-case"');

    const ready = { ...unavailable, cases: [], home: { ...unavailable.home, caseTemplatesUnavailable: null } };
    const openable = renderToStaticMarkup(<Nav ui={START} data={ready} dispatch={() => undefined} />);
    expect(openable).toContain('href="/desk#open-case"');
  });
  test("Preview labels organization confirm buttons with Confirm: instead of Answer:", async () => {
    const { Preview } = await import("../src/ui/desk/Preview.tsx");
    const card = listed([item("step", "s-1", [["done", "Done", "Moves on"], ["refused", "Not done", "Stops"]])]).cards[0]!;
    const html = renderToStaticMarkup(
      <Preview card={card} decision={{ cardId: card.id, choice: "accept", code: card.preview.code, records: card.preview.records, reason: "", busy: false, problem: null }} onReason={() => undefined} onConfirm={() => undefined} onCancel={() => undefined} onRefresh={() => undefined} />,
    );
    expect(html).toContain("Confirm: Done");
    expect(html).not.toContain("Answer: Done");
  });
});

describe("TWIN-3: what did not happen is never shown as settled", () => {
  const at = "2026-12-23T09:00:00Z", listed = (standing: string, known?: string) => ({ mandateId: "m-1", institutionId: "i-1", institution: "Store", standing, settled: 3, stopped: 1, episodes: [
    { caseId: "c-real", why: "event", at, status: "settled", standing: "observed" },
    { caseId: "c-other", why: "event", at: "2026-12-24T09:00:00Z", status: "settled", ...(known ? { standing: known } : {}) },
  ] }) as unknown as Duty;
  const through = async (d: Duty) => (await dutiesIn({ kind: "ready", client: { invoke: async () => ({ mandates: [d], resources: [] }) } } as never)).mandates[0]!;
  for (const known of ["inferred", "hypothetical", "something new"]) test(`${known}: neither its case nor the count says settled`, async () => {
    const d = await through(listed("declared", known));
    expect([d.settled, d.stopped, d.episodes.map((e) => e.status)]).toEqual([2, 1, ["settled", "supposed"]]);
    expect(served(d.episodes[1]!.standing)).toBe(known === "hypothetical" ? "hypothetical" : "inferred");
  });
  test("a duty that is only tried out has settled nothing, and one that happened stays as it is", async () => {
    const tried = await through(listed("hypothetical"));
    expect([tried.settled, tried.stopped, tried.episodes.map((e) => e.status)]).toEqual([0, 0, ["settled", "supposed"]]);
    const real = listed("declared", "observed");
    expect(await through(real)).toEqual(real);
  });
  test("its page says so in words", () => {
    const html = duties([asHappened(duty({ settled: 1, episodes: [{ caseId: "c-1", why: "event", at, status: "settled", standing: "hypothetical" }] }))]);
    expect(html).toContain("Not a case that happened");
    expect(html).not.toContain("Settled case");
    expect(html).toContain("0 settled");
  });
  test("a made-up team has settled nothing, on its own page as in the overview", async () => {
    const w = await world((ref) => ({ mandates: [duty({ worldRef: ref, settled: 3, stopped: 1, episodes: settledDays(3) })] }));
    try {
      const work = await readWork(w.ports, w.access, w.team.id), d = work.duties![0]!;
      expect([d.settled, d.stopped, new Set(d.episodes.map((e) => e.status))]).toEqual([0, 0, new Set(["supposed"])]);
      const html = duties([...work.duties!]);
      expect(html).toContain(LAST.supposed.trim().replace(/,$/, "")); expect(html).not.toContain("Settled case"); expect(html).not.toContain("went well");
    } finally { w.clean(); }
  });
  test("what would happen if: only cases that happened are history, and a made-up team has none", async () => {
    const day = (n: number, hour: number) => `2026-12-${20 + n}T0${hour}:00:00Z`, real = [1, 2].map((n) => ({ caseId: `r-${n}`, why: "event", at: day(n, 1), status: "settled", standing: "observed" }));
    const tried = [1, 2, 3, 4, 5].map((n) => ({ caseId: `t-${n}`, why: "event", at: day(3, n), status: "supposed", standing: "hypothetical" })), ask = (episodes: unknown[]) => JSON.stringify(whatIf(duty({ episodes } as Partial<Duty>), { kind: "daily", perDay: 2 }, [], []));
    expect(ask([...real, ...tried])).toBe(ask(real)); expect(ask(real)).not.toMatch(/\d+ cases? would have waited/);
    expect(ask([...real, ...tried.map((e) => ({ ...e, status: "settled", standing: "observed" }))])).toMatch(/\d+ cases? would have waited/);
    // Nor for the other one it is compared with.
    const first = (episodes: unknown[]) => { const b = duty({ mandateId: "b", episodes } as Partial<Duty>), a = duty(); return JSON.stringify(whatIf(a, { kind: "first", over: "b" }, [a, b], [])); }, days = [1, 2, 3, 4].map((n) => ({ caseId: `d-${n}`, why: "event", at: day(n, 1), status: "settled", standing: "observed" }));
    expect(first(days)).toContain("has started about"); expect(first(days.map((e) => ({ ...e, status: "supposed", standing: "hypothetical" })))).not.toContain("has started about");
    const w = await world((ref) => ({ mandates: [duty({ worldRef: ref, episodes: settledDays(6) })] }));
    try { expect(JSON.stringify(await changeTogether(w.ports, w.access, { op: "what_if", duty: "m-1", change: { kind: "daily", perDay: 1 } } as never))).not.toMatch(/It has started about|never started more than/); } finally { w.clean(); }
  });
  test("each way a last case can end has its own words, and the lists take them from one place", async () => {
    expect(new Set(Object.values(LAST)).size).toBe(4);
    for (const f of await Array.fromAsync(new Bun.Glob("src/ui/**/*.tsx").scan("."))) if (!f.endsWith("/Duties.tsx")) expect(`${f}: ${/last\.status ===/.test(await Bun.file(f).text())}`).toBe(`${f}: false`);
  });
  test("standing responsibilities are read from Workbench in one place, which sees to this", async () => {
    const readers: string[] = [];
    for (const f of await Array.fromAsync(new Bun.Glob("src/**/*.{ts,tsx}").scan("."))) for (const line of (await Bun.file(f).text()).split("\n")) if (line.includes('"mandate.list"')) readers.push(f);
    expect(readers).toEqual(["src/capabilities/organization-work.ts"]);
  });
});
