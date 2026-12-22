/** @jsxImportSource react */
/**
 * #224: opening a case from the desk goes through the case keeper (preflight, then commit), never the local
 * writer. Against the scripted fake keeper: preflight blockers are shown and commit nothing, a commit opens
 * exactly one managed case and a byte-identical retry after a lost reply opens no second one, the desk routes
 * by the managed identity, and an unavailable keeper (or an empty template catalog) is explicit with no local
 * case created.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { START } from "../src/ui/desk/attention.ts";
import { Desk } from "../src/ui/desk/Desk.tsx";
import { GettingStarted } from "../src/ui/desk/views/Home.tsx";
import type { HomeState } from "../src/ui/desk/model.ts";
import { CASE_COLLECTION, UI_STATE_COLLECTION } from "../src/capabilities/workspace-records.ts";
import { seedLegacyCase } from "./support/legacy-case.ts";
import { listCase, saveNote } from "../src/capabilities/notes.ts";
import { startDeskApp, type DeskApp } from "./support/desk-app.ts";
import { completeWizard } from "./support/wizard.ts";
import { quietIo } from "./support/desk-io.ts";
import { PLAIN_TEMPLATE, PURPOSE_TEMPLATE, startManagedKeeper, type ManagedKeeper } from "./support/managed-case-keeper.ts";

let keeper: ManagedKeeper | undefined;
let app: DeskApp | undefined;
afterEach(async () => {
  await app?.stop();
  app = undefined;
  keeper?.stop();
  keeper = undefined;
});

async function startWithKeeper(options: Parameters<typeof startManagedKeeper>[0] = {}, timeoutMs = 1_500): Promise<DeskApp> {
  keeper = startManagedKeeper(options);
  app = await startDeskApp({
    approvals: { socketPath: keeper.socketPath, service: { actor_id: "cognate-service", role: "service" }, operator: { actor_id: "operator", role: "operator" }, timeoutMs },
  });
  await completeWizard(app.application);
  return app;
}

async function postCase(fields: Record<string, string>): Promise<Response> {
  return fetch(`${app!.base}/desk/case`, { method: "POST", redirect: "manual", body: new URLSearchParams(fields), headers: { "content-type": "application/x-www-form-urlencoded" } });
}

const localCaseCount = async (): Promise<number> =>
  (await app!.application.runtime.runtime.store.listRecords(CASE_COLLECTION, { tenant: app!.application.caller.tenant })).length;

const commits = (): Record<string, unknown>[] => keeper!.fake.received.filter((r) => r.verb === "case_commit");

/** The desk page markup for a state query, as the browser would draw it. */
async function page(query = ""): Promise<string> {
  const data = await (await fetch(`${app!.base}/desk/state.json?${query}`)).json();
  return renderToStaticMarkup(createElement(Desk, { ui: { ...START, data }, dispatch: () => undefined, io: quietIo() }));
}

const homeOf = async (query = ""): Promise<HomeState> => ((await (await fetch(`${app!.base}/desk/state.json?${query}`)).json()) as { home: HomeState }).home;

describe("#224 open a managed case from the desk", () => {
  test("preflight blockers are shown verbatim, and nothing is committed or written locally", async () => {
    await startWithKeeper({ preflightErrors: ["missing required template parameter: purpose", "plan has no steps"] });
    const response = await postCase({ purpose: "Ship the fix", template_ref: PURPOSE_TEMPLATE.template_ref });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("case_error=preflight");
    const home = await homeOf(new URL(response.headers.get("location") ?? "", app!.base).searchParams.toString());
    expect(home.caseError).toBe("preflight");
    expect(home.caseErrorText).toContain("missing required template parameter: purpose");
    expect(home.caseErrorText).toContain("plan has no steps");
    const markup = await page(new URL(response.headers.get("location") ?? "", app!.base).searchParams.toString());
    expect(markup).toContain("missing required template parameter: purpose");
    expect(commits()).toHaveLength(0);
    expect(keeper!.opened()).toBe(0);
    expect(await localCaseCount()).toBe(0);
  });

  test("commit opens one managed case with the cell policy pinned, and the desk routes by its managed identity", async () => {
    await startWithKeeper();
    // A legacy local case exists and must not shadow the managed one.
    await seedLegacyCase(app!.application.runtime.runtime.store, { tenant: app!.application.caller.tenant, operator: "op-1" });
    const response = await postCase({ purpose: "Ship the fix", template_ref: PURPOSE_TEMPLATE.template_ref });
    expect(response.headers.get("location")).toBe("/desk#getting-started");
    expect(keeper!.opened()).toBe(1);
    const sent = commits();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ verb: "case_commit", template_ref: PURPOSE_TEMPLATE.template_ref, params: { purpose: "Ship the fix" }, policy: "policy.yaml" });
    expect(typeof sent[0]!.request_id).toBe("string");
    expect(((sent[0]!.preconditions as { records: { ref: string }[] }).records)[0]?.ref).toBe(`plan:${PURPOSE_TEMPLATE.template_ref}`);
    expect(await localCaseCount()).toBe(1); // only the legacy row; no new local case

    const state = await app!.state();
    const managed = state.cases.find((c: { source?: string }) => c.source === "case keeper");
    expect(managed).toBeDefined();
    expect(managed.case_ref).toBe("case:case_managed_1");
    expect(state.status.openCase.case_ref).toBe("case:case_managed_1");
    // The legacy row stays readable and labelled in the cases list.
    expect(state.cases.find((c: { source?: string }) => c.source === "horizon")?.purpose).toBe("Legacy local case");
    // Notebook places key on the ref string, unchanged for a managed case.
    const who = { tenant: app!.application.caller.tenant, operator: app!.application.caller.actor.id };
    await saveNote(app!.application.runtime.runtime.store, { ...who, input: { body: "A note on the managed case", case_ref: "case:case_managed_1" }, now: new Date("2026-11-06T11:00:00Z"), timeZone: "UTC" });
    expect(await listCase(app!.application.runtime.runtime.store, who, "case:case_managed_1")).toHaveLength(1);
  });

  test("a lost reply is retried byte-identical under the same request id and opens no second case", async () => {
    await startWithKeeper({ hangFirstCommit: true }, 300);
    const fields = { purpose: "Ship the fix", template_ref: PURPOSE_TEMPLATE.template_ref };
    const first = await postCase(fields);
    expect(first.headers.get("location")).toContain("case_error=unreachable");
    expect(keeper!.opened()).toBe(1); // applied keeper-side before the reply was lost
    const second = await postCase(fields);
    expect(second.headers.get("location")).toBe("/desk#getting-started");
    expect(keeper!.opened()).toBe(1);
    const sent = commits();
    expect(sent).toHaveLength(2);
    expect(JSON.stringify(sent[1])).toBe(JSON.stringify(sent[0]));
    expect(sent[1]!.request_id).toBe(sent[0]!.request_id);
    // The attempt was persisted in horizon-ui-state before the commit.
    const rows = await app!.application.runtime.runtime.store.listRecords(UI_STATE_COLLECTION, {});
    const slot = rows.map((r) => r.value as Record<string, unknown>).find((v) => typeof v.request_id === "string");
    expect(slot?.request_id).toBe(sent[0]!.request_id);
    expect(slot?.template_ref).toBe(PURPOSE_TEMPLATE.template_ref);
  });

  test("an unavailable keeper is explicit and creates no local case", async () => {
    app = await startDeskApp();
    await completeWizard(app.application);
    const response = await postCase({ purpose: "Ship the fix", template_ref: PURPOSE_TEMPLATE.template_ref });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("case_error=keeper_unavailable");
    const markup = await page(new URL(response.headers.get("location") ?? "", app.base).searchParams.toString());
    expect(markup).toContain("case keeper is not set up");
    expect(await localCaseCount()).toBe(0);
    const home = await homeOf();
    expect(home.caseTemplates).toEqual([]);
    expect(home.caseTemplatesUnavailable).toContain("case keeper is not set up");
  });

  test("an empty template catalog is explicit, and commit is unavailable", async () => {
    await startWithKeeper({ templates: [] });
    const response = await postCase({ purpose: "Ship the fix", template_ref: PURPOSE_TEMPLATE.template_ref });
    expect(response.headers.get("location")).toContain("case_error=no_templates");
    expect(commits()).toHaveLength(0);
    expect(await localCaseCount()).toBe(0);
    const home = await homeOf();
    expect(home.caseTemplates).toEqual([]);
    expect(home.caseTemplatesUnavailable).toContain("No case templates available");
    const markup = await page();
    expect(markup).toContain("No case templates available");
  });

  test("purpose passes only when the selected template declares it; otherwise the field is disabled with a hint", async () => {
    await startWithKeeper();
    // Words a kind of case cannot keep are refused aloud, never dropped.
    const refused = await postCase({ purpose: "Ship the fix", template_ref: PLAIN_TEMPLATE.template_ref });
    expect(refused.headers.get("location")).toContain("case_error=purpose_not_taken");
    expect(commits()).toHaveLength(0);

    const response = await postCase({ purpose: "", template_ref: PLAIN_TEMPLATE.template_ref });
    expect(response.headers.get("location")).toBe("/desk#getting-started");
    expect(commits()[0]).toMatchObject({ params: {} });

    const fetched = (await homeOf()).onboarding;
    const base = { ...fetched, steps: fetched.steps.map((s) => (s.id === "case" ? { ...s, done: false } : s)) };
    const withPlainFirst: HomeState = {
      onboarding: base,
      caseError: null,
      caseErrorText: null,
      caseTemplatesUnavailable: null,
      caseTemplates: [
        { template_ref: PLAIN_TEMPLATE.template_ref, description: PLAIN_TEMPLATE.description, hasPurpose: false },
        { template_ref: PURPOSE_TEMPLATE.template_ref, description: PURPOSE_TEMPLATE.description, hasPurpose: true },
      ],
      moves: [],
      receipt: null,
      assurance: "governed",
    };
    const markup = renderToStaticMarkup(createElement(GettingStarted, { home: withPlainFirst, firstMove: null }));
    expect(markup).toContain(`value="${PLAIN_TEMPLATE.template_ref}"`);
    expect(markup).toContain("does not take a purpose line");
    expect(markup).toMatch(/id="case-purpose"[^>]*disabled/);
  });

  test("purpose-required templates refuse a blank or oversized purpose before any commit", async () => {
    await startWithKeeper();
    const blank = await postCase({ purpose: "   ", template_ref: PURPOSE_TEMPLATE.template_ref });
    expect(blank.headers.get("location")).toContain("case_error=empty");
    const long = await postCase({ purpose: "x".repeat(201), template_ref: PURPOSE_TEMPLATE.template_ref });
    expect(long.headers.get("location")).toContain("case_error=too_long");
    expect(commits()).toHaveLength(0);
    expect(await localCaseCount()).toBe(0);
  });

  test("a template choice is required, and an unknown template is refused without a commit", async () => {
    await startWithKeeper();
    const missing = await postCase({ purpose: "Ship the fix" });
    expect(missing.headers.get("location")).toContain("case_error=template_required");
    const unknown = await postCase({ purpose: "Ship the fix", template_ref: "nope@9" });
    expect(unknown.headers.get("location")).toContain("case_error=template_unknown");
    expect(commits()).toHaveLength(0);
    expect(await localCaseCount()).toBe(0);
  });

  test("a commit refusal surfaces the keeper's reason, writes nothing locally, and the next try gets a new request id", async () => {
    await startWithKeeper({ commitRefusal: { error_class: "validation_failed", error: "endpoint agent_default does not exist" } });
    const fields = { purpose: "Ship the fix", template_ref: PURPOSE_TEMPLATE.template_ref };
    const first = await postCase(fields);
    expect(first.headers.get("location")).toContain("case_error=refused");
    const home = await homeOf(new URL(first.headers.get("location") ?? "", app!.base).searchParams.toString());
    expect(home.caseErrorText).toContain("endpoint agent_default does not exist");
    expect(keeper!.opened()).toBe(0);
    expect(await localCaseCount()).toBe(0);
    await postCase(fields);
    const sent = commits();
    expect(sent).toHaveLength(2);
    expect(sent[1]!.request_id).not.toBe(sent[0]!.request_id);
    expect(String(sent[1]!.request_id)).toContain(":a1");
  });

  test("a stale commit refusal surfaces the stale words and writes nothing", async () => {
    await startWithKeeper({ commitStale: true });
    const response = await postCase({ purpose: "Ship the fix", template_ref: PURPOSE_TEMPLATE.template_ref });
    expect(response.headers.get("location")).toContain("case_error=stale");
    expect(keeper!.opened()).toBe(0);
    expect(await localCaseCount()).toBe(0);
  });

  test("a plan that changed after a lost reply still resends the saved attempt, so the retry settles", async () => {
    await startWithKeeper({ hangFirstCommit: true }, 300);
    const fields = { purpose: "Ship the fix", template_ref: PURPOSE_TEMPLATE.template_ref };
    const first = await postCase(fields);
    expect(first.headers.get("location")).toContain("case_error=unreachable");
    expect(keeper!.opened()).toBe(1);
    // The template bytes change, so a fresh preflight would pin a different plan digest.
    keeper!.bumpPlanDigest();
    const second = await postCase(fields);
    expect(second.headers.get("location")).toBe("/desk#getting-started");
    expect(keeper!.opened()).toBe(1);
    const sent = commits();
    expect(sent).toHaveLength(2);
    expect(JSON.stringify(sent[1])).toBe(JSON.stringify(sent[0]));
  });

  test("a commit reply without a case_id stays uncertain: same request id is resent, never a new one", async () => {
    await startWithKeeper({ commitReplyWithoutCaseId: true });
    const fields = { purpose: "Ship the fix", template_ref: PURPOSE_TEMPLATE.template_ref };
    const first = await postCase(fields);
    expect(first.headers.get("location")).toContain("case_error=unreachable");
    expect(keeper!.opened()).toBe(1);
    const rows = await app!.application.runtime.runtime.store.listRecords(UI_STATE_COLLECTION, {});
    const slot = rows.map((r) => r.value as Record<string, unknown>).find((v) => typeof v.request_id === "string");
    expect(slot?.state).toBe("pending");
    await postCase(fields);
    const sent = commits();
    expect(sent).toHaveLength(2);
    expect(sent[1]!.request_id).toBe(sent[0]!.request_id);
    expect(keeper!.opened()).toBe(1);
  });

  test("a case parked awaiting approval is opened, not claimed to be running", async () => {
    await startWithKeeper({ commitAwaitingApproval: true });
    const response = await postCase({ purpose: "Ship the fix", template_ref: PURPOSE_TEMPLATE.template_ref });
    expect(response.headers.get("location")).toBe("/desk#getting-started");
    expect(keeper!.opened()).toBe(1);
    const state = await app!.state();
    expect(state.cases.find((c: { source?: string }) => c.source === "case keeper")?.state).toBe("Waiting for your approval");
    expect(state.status.openCase.case_ref).toBe("case:case_managed_1");
  });
});
