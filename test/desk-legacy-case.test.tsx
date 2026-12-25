/** @jsxImportSource react */
/**
 * SEA-Forge #227: legacy local cases (written by the retired Horizon writer) stay readable
 * under their original keys through the labelled legacy read path, replayed without any
 * keeper authorisation and without any new `horizon-cases` write. Seeding is the test-only
 * fixture helper — production has no `horizon-cases` writer any more.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CASE_COLLECTION, latestCase } from "../src/capabilities/workspace-records.ts";
import { listCase, saveNote } from "../src/capabilities/notes.ts";
import { START, type UiState } from "../src/ui/desk/attention.ts";
import { Desk } from "../src/ui/desk/Desk.tsx";
import { Nav } from "../src/ui/desk/Nav.tsx";
import { Inspector } from "../src/ui/desk/Inspector.tsx";
import { Explore } from "../src/ui/desk/views/Explore.tsx";
import type { DeskCase, DeskState, SearchResult } from "../src/ui/desk/model.ts";
import { startDeskApp, type DeskApp } from "./support/desk-app.ts";
import { deskState } from "./support/desk-fixture.ts";
import { quietIo } from "./support/desk-io.ts";
import { LEGACY_CASE_REF, LEGACY_CASE_REF_2, seedLegacyCase, seedLegacyCases } from "./support/legacy-case.ts";
import { startManagedKeeper, type ManagedKeeper } from "./support/managed-case-keeper.ts";

let app: DeskApp | undefined;
let keeper: ManagedKeeper | undefined;
afterEach(async () => {
  await app?.stop();
  app = undefined;
  keeper?.stop();
  keeper = undefined;
});

const text = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const whoOf = (a: DeskApp) => ({ tenant: a.application.caller.tenant, operator: a.application.caller.actor.id });
const storeOf = (a: DeskApp) => a.application.runtime.runtime.store;

/** Byte-level snapshot of every `horizon-cases` row for the tenant: id, version and value, in row order. */
const caseRowsSnapshot = async (a: DeskApp): Promise<string> => {
  const rows = await storeOf(a).listRecords(CASE_COLLECTION, { tenant: a.application.caller.tenant });
  return JSON.stringify(rows.map((r) => ({ id: r.id, version: r.version, value: r.value })));
};

/** The markup segment of the list entry holding `needle`, from its opening tag to its closing
 *  tag, so a neighbouring case's label (or this entry's `data-legacy` marker) is attributed right. */
const entrySegment = (html: string, needle: string, openTag: string, close: string): string => {
  const at = html.indexOf(needle);
  if (at < 0) return "";
  const start = html.lastIndexOf(openTag, at);
  const end = html.indexOf(close, at);
  return html.slice(start >= 0 ? start : at, end < 0 ? undefined : end + close.length);
};

describe("#227 legacy case fixture replay (keeper absent)", () => {
  test("fixture rows list/open under original keys, labelled legacy, with notebook places intact and no new writes", async () => {
    app = await startDeskApp();
    const who = whoOf(app);
    const seeded = await seedLegacyCases(storeOf(app), { tenant: who.tenant });
    expect(seeded.map((c) => c.case_ref)).toEqual([LEGACY_CASE_REF, LEGACY_CASE_REF_2]);
    expect(seeded[1]?.attributed_operator).toBe("op-1");

    // Notebook organisation is untouched: a note placed on a legacy ref still lists on that ref.
    await saveNote(storeOf(app), { ...who, input: { body: "A note on the older legacy case", case_ref: LEGACY_CASE_REF }, now: new Date("2026-11-06T12:00:00Z"), timeZone: "UTC" });
    await saveNote(storeOf(app), { ...who, input: { body: "A note on the newest legacy case", case_ref: LEGACY_CASE_REF_2 }, now: new Date("2026-11-06T12:30:00Z"), timeZone: "UTC" });
    expect((await listCase(storeOf(app), who, LEGACY_CASE_REF)).map((n) => n.body)).toEqual(["A note on the older legacy case"]);
    expect((await listCase(storeOf(app), who, LEGACY_CASE_REF_2)).map((n) => n.body)).toEqual(["A note on the newest legacy case"]);

    const before = await caseRowsSnapshot(app);
    const state = (await app.state()) as DeskState;
    // Both fixture rows, under their original keys, with the additive legacy flag and the stable source value.
    const legacy1 = state.cases.find((c) => c.case_ref === LEGACY_CASE_REF);
    const legacy2 = state.cases.find((c) => c.case_ref === LEGACY_CASE_REF_2);
    expect(legacy1).toMatchObject({ purpose: "Legacy local case", opened_at: "2026-11-05T09:30:00.000Z", source: "horizon", legacy: true });
    expect(legacy2).toMatchObject({ purpose: "Legacy device-attributed case", source: "horizon", legacy: true });
    // OR5 fallback semantics kept exactly: with no keeper case open, the newest legacy case is the open case.
    expect(state.status.openCase).toEqual({ case_ref: LEGACY_CASE_REF_2, purpose: "Legacy device-attributed case" });
    expect(state.caseNotes.map((n) => n.body)).toEqual(["A note on the newest legacy case"]);
    // The direct legacy reader agrees.
    expect((await latestCase(storeOf(app), who.tenant))?.case_ref).toBe(LEGACY_CASE_REF_2);

    // Reading/opening again (replay) changes nothing on disk.
    await app.state();
    const again = (await app.state()) as DeskState;
    expect(again.cases.find((c) => c.case_ref === LEGACY_CASE_REF)).toMatchObject({ source: "horizon", legacy: true });
    expect(await caseRowsSnapshot(app)).toBe(before);

    // The rendered desk labels the selected legacy case and its Nav entry, marker included.
    const html = renderToStaticMarkup(<Desk ui={{ ...START, selection: LEGACY_CASE_REF_2, data: state } as UiState} dispatch={() => undefined} io={quietIo()} />);
    expect(html).toContain('data-legacy="true"');
    expect(text(html)).toContain("Legacy Horizon case");
    expect(text(html)).toContain("Read-only legacy case");
    expect(await caseRowsSnapshot(app)).toBe(before);
  });
});

describe("#227 legacy labelling renders in Nav, Explore and Inspector; keeper cases stay unlabelled", () => {
  const legacy: DeskCase = { case_ref: LEGACY_CASE_REF, purpose: "Legacy local case", opened_at: "2026-11-05T09:30:00.000Z", source: "horizon", legacy: true };
  const legacyBySourceOnly: DeskCase = { case_ref: "case:legacy-source-only", purpose: "Source-only legacy case", opened_at: "2026-11-04T09:30:00.000Z", source: "horizon" };
  const keeperCase: DeskCase = { case_ref: "case:case_managed_1", purpose: "Managed keeper case", opened_at: "2026-11-06T10:00:00.000Z", source: "case keeper", state: "Running", settlements: [] };
  const state = deskState({ cases: [legacy, legacyBySourceOnly, keeperCase] });

  test("Nav labels horizon cases and not the keeper case", () => {
    const html = renderToStaticMarkup(<Nav ui={START} data={state} dispatch={() => undefined} />);
    expect(entrySegment(html, "Legacy local case", "<li", "</li>")).toContain("Legacy");
    expect(entrySegment(html, "Legacy local case", "<li", "</li>")).toContain('data-legacy="true"');
    expect(entrySegment(html, "Source-only legacy case", "<li", "</li>")).toContain('data-legacy="true"');
    const keeperSegment = entrySegment(html, "Managed keeper case", "<li", "</li>");
    expect(keeperSegment).not.toContain("Legacy");
    expect(keeperSegment).not.toContain("data-legacy");
  });

  test("Explore labels horizon cases and not the keeper case", () => {
    const results: SearchResult = {
      q: "",
      day: null,
      tag: null,
      notes: [],
      cases: state.cases,
      days: [],
      tags: [],
      records: { name: "Records", connected: false, words: "Records: Not connected", href: null },
    };
    const html = renderToStaticMarkup(<Explore ui={{ ...START, view: "explore", results }} data={state} dispatch={() => undefined} onLink={() => undefined} />);
    expect(entrySegment(html, "Legacy local case", "<li", "</li>")).toContain("Legacy");
    expect(entrySegment(html, "Legacy local case", "<li", "</li>")).toContain('data-legacy="true"');
    const keeperSegment = entrySegment(html, "Managed keeper case", "<li", "</li>");
    expect(keeperSegment).not.toContain("Legacy");
    expect(keeperSegment).not.toContain("data-legacy");
  });

  test("Inspector labels a legacy case read-only and leaves a keeper case as today", () => {
    const legacyHtml = renderToStaticMarkup(<Inspector ui={{ ...START, selection: LEGACY_CASE_REF, data: state } as UiState} dispatch={() => undefined} io={quietIo()} onLink={() => undefined} />);
    expect(legacyHtml).toContain('data-legacy="true"');
    expect(text(legacyHtml)).toContain("Read-only legacy case");
    expect(text(legacyHtml)).toContain("not a keeper case");
    const keeperHtml = renderToStaticMarkup(<Inspector ui={{ ...START, selection: "case:case_managed_1", data: state } as UiState} dispatch={() => undefined} io={quietIo()} onLink={() => undefined} />);
    expect(text(keeperHtml)).toContain("Managed keeper case");
    expect(keeperHtml).not.toContain("data-legacy");
    expect(text(keeperHtml)).not.toContain("Read-only legacy case");
  });
});

describe("#227 legacy replay with a recording keeper present", () => {
  test("no authorisation verb is sent for the legacy ref and no horizon-cases row changes", async () => {
    keeper = startManagedKeeper();
    app = await startDeskApp({
      approvals: { socketPath: keeper.socketPath, service: { actor_id: "cognate-service", role: "service" }, operator: { actor_id: "operator", role: "operator" }, timeoutMs: 1_500 },
    });
    const who = whoOf(app);
    await seedLegacyCase(storeOf(app), { tenant: who.tenant });
    const before = await caseRowsSnapshot(app);
    const baseline = keeper.fake.received.length;

    const state = (await app.state()) as DeskState;
    await app.state();
    expect(state.cases.find((c) => c.case_ref === LEGACY_CASE_REF)).toMatchObject({ source: "horizon", legacy: true });

    const sent = keeper.fake.received.slice(baseline);
    const authorisationVerbs = ["case_commit", "case_preflight", "case_add_item", "case_advance", "approval_decide", "human_task_complete"];
    expect(sent.map((r) => String(r.verb)).filter((v) => authorisationVerbs.includes(v))).toEqual([]);
    expect(sent.some((r) => JSON.stringify(r).includes(LEGACY_CASE_REF) || JSON.stringify(r).includes("11111111-1111-4111-8111-111111111111"))).toBe(false);
    expect(keeper.opened()).toBe(0);
    expect(await caseRowsSnapshot(app)).toBe(before);
  });
});

test("the view stays marked when the canvas is not drawn because the desk is presenting", () => {
  const marked = (presenting: boolean) => {
    const data = deskState();
    return renderToStaticMarkup(<Nav ui={{ ...START, composing: true }} data={{ ...data, status: { ...data.status, presenting } }} dispatch={() => undefined} />).includes('aria-current="page"');
  };
  expect([marked(true), marked(false)]).toEqual([true, false]);
});
