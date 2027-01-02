/** @jsxImportSource react */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ApprovalAuthority } from "../src/adapters/sea-forge-config.ts";
import { START, deskReducer, type Action, type UiState } from "../src/ui/desk/attention.ts";
import { buildDecide } from "../src/ui/desk/decide-build.ts";
import { Desk } from "../src/ui/desk/Desk.tsx";
import { resolveKey } from "../src/ui/desk/keys.ts";
import { ageWords, type DecisionCardData } from "../src/ui/desk/model.ts";
import { confirmOffReason } from "../src/ui/desk/Preview.tsx";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { OrganizationCompiler } from "../src/adapters/domainforge-cli.ts";
import { changeOrganization } from "../src/capabilities/organization.ts";
import type { AttentionItem } from "../src/capabilities/organization-work.ts";
import { Duties } from "../src/ui/desk/organization/Duties.tsx";
import { hasBannedWords } from "../src/ui/desk/banned-words.ts";
import { fakeCaseKeeper, type FakeKeeper } from "./support/fake-case-keeper.ts";
import { startDeskApp, type DeskApp } from "./support/desk-app.ts";
import { deskState } from "./support/desk-fixture.ts";
import { quietIo } from "./support/desk-io.ts";

const run = (ui: UiState, ...actions: Action[]): UiState => actions.reduce(deskReducer, ui);
const NOW = Date.parse("2026-11-07T12:00:00Z");
const draw = (ui: UiState): string => renderToStaticMarkup(<Desk ui={ui} dispatch={() => undefined} io={quietIo()} nowMs={NOW} />);
const text = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

const taskRow = (id: string, digest: string, over: Record<string, unknown> = {}) => ({
  approval_id: id,
  case_id: "case_1",
  plan_item_id: "step_a",
  requested_at: "2026-11-07T10:00:00Z",
  expires_at: "2026-11-09T10:00:00Z",
  expired: false,
  digest: { ref: `approval:${id}`, expected_digest: digest },
  ...over,
});
const cardsFrom = (rows: ReturnType<typeof taskRow>[]): DecisionCardData[] =>
  buildDecide({
    inbox: { state: "not_configured" },
    moves: [],
    caseApprovals: { kind: "listed", approvals: rows.map((r) => ({ ...r, digest: r.digest as { ref: string; expected_digest: string } })), unreadable: null },
    holds: new Map(),
  }).cards as DecisionCardData[];

const withCards = (cards: readonly DecisionCardData[]): UiState => ({ ...START, view: "decide", data: deskState({ decide: { notices: [], cards } }) });

describe("decision cards and previews", () => {
  test("confirm turns off when its preview changes and says preview out of date", () => {
    const [card] = cardsFrom([taskRow("ap1", "sha256:one")]);
    let ui = run(withCards([card!]), { type: "preview-open", cardId: card!.id, choice: "accept" });
    expect(ui.decision?.code).toBe(card!.preview.code);
    let html = draw(ui);
    expect(html).toMatch(/<button[^>]*data-confirm[^>]*>/);
    expect(html).not.toMatch(/<button[^>]*\sdisabled=""[^>]*data-confirm/);
    expect(text(html)).toContain("The button applies to exactly the preview above");

    // The case changes while the operator is looking: the card's preview code moves on.
    const [changed] = cardsFrom([taskRow("ap1", "sha256:two")]);
    expect(changed!.preview.code).not.toBe(card!.preview.code);
    ui = deskReducer(ui, { type: "poll", state: deskState({ decide: { notices: [], cards: [changed!] } }) });
    html = draw(ui);
    expect(html).toMatch(/<button[^>]*\sdisabled=""[^>]*data-confirm|<button[^>]*data-confirm[^>]*\sdisabled=""/);
    expect(text(html)).toContain("Preview out of date");
    expect(html).toContain('data-out-of-date');
    expect(confirmOffReason(changed!, ui.decision!)).toContain("Preview out of date");

    // Refreshing the preview takes the new code and turns Confirm back on.
    ui = deskReducer(ui, { type: "preview-open", cardId: changed!.id, choice: "accept" });
    expect(confirmOffReason(changed!, ui.decision!)).toBeNull();
  });

  test("a hold needs a typed reason, and says why Confirm is off until it has one", () => {
    const [card] = cardsFrom([taskRow("ap1", "sha256:one")]);
    let ui = run(withCards([card!]), { type: "preview-open", cardId: card!.id, choice: "hold" });
    expect(confirmOffReason(card!, ui.decision!)).toContain("why you are holding");
    expect(text(draw(ui))).toContain("Type why you are holding this");
    ui = deskReducer(ui, { type: "reason", text: "waiting for the missing test" });
    expect(confirmOffReason(card!, ui.decision!)).toBeNull();
  });

  test("final sign-off needs a preview and a typed reason", () => {
    const move = {
      intent_id: "intent-1", operation_ref: "horizon.health", at: "2026-11-07T09:00:00Z",
      decided: { state: "allowed", text: "Allowed" }, recorded: { state: "recorded", text: "Recorded" }, observed: { state: "observed", text: "Observed" },
      settlement: { state: "open", text: "Observed; the case keeper has not ruled." }, approval_id: null, approval_identity: null, observable: false, settleable: true,
    };
    const [card] = buildDecide({ inbox: { state: "not_configured" }, moves: [move as never], caseApprovals: { kind: "none" }, holds: new Map() }).cards;
    expect(card!.kind).toBe("acceptance");
    expect(card!.preview.accept?.kind).toBe("cannot be undone");
    expect(card!.reason_for_accept).toBe(true);
    // No preview open: the card itself offers only the way into a preview.
    const ui = withCards([card!]);
    expect(draw(ui)).not.toContain("data-confirm");
    const open = run(ui, { type: "preview-open", cardId: card!.id, choice: "accept" });
    expect(confirmOffReason(card!, open.decision!)).toContain("reason");
    expect(text(draw(open))).toContain("Cannot be undone");
    const typed = deskReducer(open, { type: "reason", text: "checked the evidence myself" });
    expect(confirmOffReason(card!, typed.decision!)).toBeNull();
  });

  test("A, R and H only open a preview; no key completes a decision", () => {
    const key = (k: string) => resolveKey({ key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, targetTag: "body", editable: false }, { decisionCard: true });
    expect(key("a")).toEqual({ type: "preview", choice: "accept" });
    expect(key("r")).toEqual({ type: "preview", choice: "reject" });
    expect(key("h")).toEqual({ type: "preview", choice: "hold" });
    expect(resolveKey({ key: "a", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, targetTag: "textarea", editable: false }, { decisionCard: true })).toBeNull();
    expect(resolveKey({ key: "a", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, targetTag: "body", editable: false }, { decisionCard: false })).toBeNull();
    const [card] = cardsFrom([taskRow("ap1", "sha256:one")]);
    const ui = run(withCards([card!]), { type: "preview-open", cardId: card!.id, choice: "accept" });
    // Opening a preview decided nothing: the card is still waiting, and Escape closes the preview first.
    expect(ui.data!.decide.cards).toHaveLength(1);
    expect(deskReducer(ui, { type: "escape" }).decision).toBeNull();
  });

  test("a card shows its age, and a held card shows its reason and a way back", () => {
    const [card] = cardsFrom([taskRow("ap1", "sha256:one")]);
    expect(text(draw(withCards([card!])))).toContain("waiting 2 hours");
    const held = { ...card!, held: { reason: "waiting for the missing test", at: "2026-11-07T11:00:00Z" } };
    const html = text(draw(withCards([held])));
    expect(html).toContain("ON HOLD");
    expect(html).toContain("Held: waiting for the missing test");
    expect(html).toContain("Release the hold");
  });

  test("cards that cannot be decided say why, and Hold stays possible", () => {
    const [card] = cardsFrom([taskRow("ap1", "", { digest: undefined })]);
    expect(card!.blocked).toContain("version code");
    expect(card!.preview.accept).toBeNull();
    const html = draw(withCards([card!]));
    // A choice that is not available is not drawn at all; one line says why instead.
    expect(html).not.toMatch(/data-choice="accept"/);
    expect(html).not.toMatch(/data-choice="reject"/);
    expect(text(html)).toContain("version code");
    expect(html).toMatch(/data-choice="hold"/);
    expect(html).not.toMatch(/data-choice="hold"[^>]*\sdisabled=""/);
  });
});

describe("a human step", () => {
  const stepCard = (): DecisionCardData =>
    buildDecide({
      inbox: { state: "not_configured" },
      moves: [],
      caseApprovals: { kind: "listed", approvals: [], unreadable: null },
      holds: new Map(),
      humanSteps: [{ case_id: "case_1", case_title: "Case started 2026-11-07", plan_item_id: "s1", name: "operator sign-off", last_event_at: null, digest: { ref: "case:case_1", expected_digest: "sha256:o" } }],
    }).cards[0] as DecisionCardData;

  test("a human step offers mark done and hold only", () => {
    const card = stepCard();
    expect(card.kind).toBe("human_step");
    const html = draw(withCards([card]));
    const choices = [...html.matchAll(/data-choice="([a-z]+)"/g)].map((m) => m[1]);
    expect(choices.sort()).toEqual(["accept", "hold"]);
    const labels = [...html.matchAll(/<button[^>]*data-choice="[a-z]+"[^>]*>([^<]*)</g)].map((m) => m[1]!.trim());
    expect(labels.sort()).toEqual(["Hold… (H)", "Mark done… (A)"]);
    const words = text(html);
    expect(words).not.toContain("Reject");
    expect(words).not.toContain("Rejecting is not available");
    expect(words).not.toContain("Accept");
    expect(words).toContain("Only a person can do this step");
  });

  test("a key press cannot open a choice the card does not offer", () => {
    const card = stepCard();
    const ui = deskReducer(withCards([card]), { type: "preview-open", cardId: card.id, choice: "reject" });
    expect(ui.decision).toBeNull();
    expect(ui.decideNote?.ok).toBe(false);
    expect(deskReducer(withCards([card]), { type: "preview-open", cardId: card.id, choice: "accept" }).decision?.choice).toBe("accept");
  });
});

describe("decisions through the application and a fake case keeper", () => {
  let keeper: FakeKeeper;
  let app: DeskApp;
  let currentDigest = "sha256:d1";
  let listed = true;
  const decided: Record<string, unknown>[] = [];
  const authority = (socketPath: string): ApprovalAuthority => ({ socketPath, service: { actor_id: "cognate-service", role: "service" }, operator: { actor_id: "actor:operator", role: "operator" }, timeoutMs: 1_500 });

  beforeAll(async () => {
    keeper = fakeCaseKeeper((request) => {
      switch (request.verb) {
        case "authority_approvals":
          return { json: { ok: true, approvals: [] } };
        case "approval_list":
          return { json: { approvals: listed ? [taskRow("ap1", currentDigest)] : [] } };
        case "approval_decide": {
          const records = (request.preconditions as { records: { ref: string; expected_digest: string }[] }).records;
          const stale = records.filter((r) => r.ref === "approval:ap1" && r.expected_digest !== currentDigest);
          if (stale.length > 0) return { json: { outcome: "rejected_as_stale", code: "precondition_failed", changed_records: stale.map((r) => ({ ref: r.ref, expected_digest: r.expected_digest, current_digest: currentDigest })), next_actions: ["refetch"] } };
          decided.push(request);
          listed = false;
          return { json: { ok: true, approval_id: request.approval_id } };
        }
        default:
          return { json: { ok: false, error_class: "unscripted_verb" } };
      }
    });
    app = await startDeskApp({ approvals: authority(keeper.socketPath) });
  });
  afterAll(async () => {
    await app.stop();
    keeper.stop();
  });

  const send = async (body: Record<string, unknown>) => {
    const response = await app.post("/desk/decide", body);
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };

  test("the card comes from the case keeper with the version it pins, and the status bar counts it", async () => {
    const state = await app.state();
    const card = state.decide.cards.find((c: any) => c.id === "case-task:ap1");
    expect(card.kind).toBe("case_task");
    expect(card.preview.records).toEqual([{ ref: "approval:ap1", expected_digest: "sha256:d1" }]);
    expect(card.requested_at).toBe("2026-11-07T10:00:00Z");
    expect(state.status.waiting).toBe(1);
  });

  test("an approval decision is refused before it reaches the case keeper", async () => {
    const card = (await app.state()).decide.cards[0];
    // The operator looked at version d1. The case keeper's record then moved on to d2.
    currentDigest = "sha256:d2";
    const before = keeper.received.filter((r) => r.verb === "approval_decide").length;
    const refused = await send({ card_id: card.id, choice: "accept", preview_code: card.preview.code, records: card.preview.records });
    // A P3 approval needs the pending record, the protected confirmation, the authority decision
    // and the separation-of-duty check, and the row has none of them at this freeze (R5-01).
    expect(refused.status).toBe(403);
    expect(refused.body.outcome).toBe("refused");
    expect(refused.body.message).toContain("refused at this release");
    // Nothing was sent to the case keeper, so no version was pinned and nothing was decided.
    expect(keeper.received.filter((r) => r.verb === "approval_decide").length).toBe(before);
    expect(decided).toHaveLength(0);
    expect((await app.state()).decide.cards).toHaveLength(1);
  });

  test("an approval confirm is refused too: the version the operator looked at is never sent, and the decision is not written", async () => {
    currentDigest = "sha256:d2";
    const card = (await app.state()).decide.cards[0];
    expect(card.preview.records[0].expected_digest).toBe("sha256:d2");
    const refused = await send({ card_id: card.id, choice: "accept", preview_code: card.preview.code, records: card.preview.records, reason: "looks right" });
    expect(refused.status).toBe(403);
    expect(refused.body.outcome).toBe("refused");
    expect(decided).toHaveLength(0);
    expect(keeper.received.filter((r) => r.verb === "approval_decide")).toHaveLength(0);
    // The card is still waiting, so pressing again is refused again rather than reported as gone.
    const again = await send({ card_id: card.id, choice: "accept", preview_code: card.preview.code, records: card.preview.records });
    expect(again.status).toBe(403);
    expect(decided).toHaveLength(0);
    expect((await app.state()).decide.cards).toHaveLength(1);
  });

  test("a decision with no card, no choice or unreadable text is refused in words and does nothing", async () => {
    expect((await send({ choice: "accept" })).status).toBe(400);
    expect((await send({ card_id: "case-task:ap1", choice: "maybe" })).status).toBe(400);
    expect((await app.post("/desk/decide", "{not json")).status).toBe(400);
    expect((await send({ card_id: "case-task:nope", choice: "accept", preview_code: "x" })).status).toBe(404);
  });

  test("hold keeps a reason, moves the card out of Needs you, and release brings it back", async () => {
    listed = true;
    currentDigest = "sha256:d3";
    const card = (await app.state()).decide.cards[0];
    const noReason = await send({ card_id: card.id, choice: "hold", preview_code: card.preview.code, records: card.preview.records, reason: "  " });
    expect(noReason.status).toBe(400);
    const held = await send({ card_id: card.id, choice: "hold", preview_code: card.preview.code, records: card.preview.records, reason: "write the missing test first" });
    expect(held.status).toBe(200);
    let state = await app.state();
    expect(state.decide.cards[0].held.reason).toBe("write the missing test first");
    expect(state.status.waiting).toBe(0);
    const decideCalls = keeper.received.filter((r) => r.verb === "approval_decide").length;
    expect((await send({ card_id: card.id, choice: "accept", preview_code: card.preview.code, records: card.preview.records })).status).toBe(409);
    expect(keeper.received.filter((r) => r.verb === "approval_decide").length).toBe(decideCalls);
    expect((await send({ card_id: card.id, choice: "release", preview_code: "", records: [] })).status).toBe(200);
    state = await app.state();
    expect(state.decide.cards[0].held).toBeNull();
    expect(state.status.waiting).toBe(1);
  });

  test("an old preview code is refused before anything is sent when the case keeper's version did not change", async () => {
    const card = (await app.state()).decide.cards[0];
    const before = keeper.received.filter((r) => r.verb === "approval_decide").length;
    const result = await send({ card_id: card.id, choice: "accept", preview_code: "not-the-code", records: card.preview.records });
    expect(result.status).toBe(409);
    expect(result.body.outcome).toBe("preview_out_of_date");
    expect(result.body.message).toContain("Preview out of date");
    expect(keeper.received.filter((r) => r.verb === "approval_decide").length).toBe(before);
  });
});

describe("lessons", () => {
  let app: DeskApp;
  beforeAll(async () => {
    app = await startDeskApp();
  });
  afterAll(async () => {
    await app.stop();
  });
  const lessons = async () => ((await app.get("/desk/lessons.json")) as { lessons: { status: string; decided_by: string | null; decided_at: string | null; lesson_id: string }[] }).lessons;

  test("a lesson becomes active only after a person accepts", async () => {
    // The proposer is the signed-in session, so the body does not name one.
    const proposed = await (await app.post("/desk/lesson", { text: "Check the rollback note before release.", source: "case_1/review_2" })).json();
    expect(proposed).toMatchObject({ ok: true, status: "proposed" });
    // Proposing again changes nothing; waiting is not active.
    await app.post("/desk/lesson", { text: "Check the rollback note before release.", source: "case_1/review_2" });
    expect(await lessons()).toHaveLength(1);
    expect((await lessons())[0]).toMatchObject({ status: "proposed", decided_by: null, decided_at: null });
    const card = (await app.state()).decide.cards.find((c: any) => c.id === proposed.lesson_id);
    expect(card.kind).toBe("lesson");
    expect(card.preview.accept).not.toBeNull();
    expect((await app.state()).status.waiting).toBeGreaterThanOrEqual(1);
    // An old or wrong preview code does nothing.
    const refused = await app.post("/desk/decide", { card_id: card.id, choice: "accept", preview_code: "stale" });
    expect(refused.status).toBe(409);
    expect((await lessons())[0]!.status).toBe("proposed");
    // The person accepts: active, with who and when.
    const accepted = await app.post("/desk/decide", { card_id: card.id, choice: "accept", preview_code: card.preview.code, records: [] });
    expect(accepted.status).toBe(200);
    const [after] = await lessons();
    expect(after).toMatchObject({ status: "active" });
    expect(after!.decided_by).toBeTruthy();
    expect(after!.decided_at).toBe("2026-11-06T10:00:00.000Z");
    expect((await app.state()).decide.cards.some((c: any) => c.id === proposed.lesson_id)).toBe(false);
    // Deciding twice is refused.
    expect((await app.post("/desk/decide", { card_id: card.id, choice: "reject", preview_code: card.preview.code })).status).toBe(404);
  });

  test("a rejected lesson never becomes active", async () => {
    const proposed = await (await app.post("/desk/lesson", { text: "Always rewrite the tests." })).json();
    const card = (await app.state()).decide.cards.find((c: any) => c.id === proposed.lesson_id);
    expect((await app.post("/desk/decide", { card_id: card.id, choice: "reject", preview_code: card.preview.code })).status).toBe(200);
    expect((await lessons()).find((l) => l.lesson_id === proposed.lesson_id)!.status).toBe("rejected");
  });
});

test("cards asked at the same moment are ordered by when they run out, whatever the time's fraction", () => {
  const cards = cardsFrom([
    taskRow("later", "sha256:a", { expires_at: "2026-11-09T10:00:00.500Z" }),
    taskRow("sooner", "sha256:b", { expires_at: "2026-11-09T10:00:00Z" }),
  ]);
  expect(cards.map((c) => c.id.includes("sooner"))).toEqual([true, false]);
  expect(ageWords(null, NOW)).toBe("waiting, start time not recorded");
  expect(ageWords("not a time", NOW)).toBe("waiting, start time not recorded");
});

const item = (worldRef: string, more: Partial<AttentionItem> = {}): AttentionItem => ({
  id: "step:case-1:review-finding", kind: "step", at: "2026-11-06T09:00:00Z", title: "Check the finding", asks: "Does the work hold up? (review-finding)", because: "Ada holds Skeptic", institutionId: "i-1", institution: "Institute", worldRef, mandateId: null, caseId: "case-1", step: "review-finding",
  choices: [{ id: "holds", label: "It holds up", then: "The case goes on" }, { id: "fails", label: "It does not hold up", then: "The case stops here" }], recommend: null,
  evidence: [{ step: "draft-finding", by: "Bo", verdict: null, output: "The draft", assignmentId: "as-1" }], standing: "observed", digest: "sha256:m1", ...more,
});
const fromMatter = (over: Partial<AttentionItem> = {}): DecisionCardData => buildDecide({ inbox: { state: "not_configured" }, moves: [], caseApprovals: { kind: "none" }, holds: new Map(), matters: [item("w", over)] }).cards[0]!;

describe("a matter from a working organization", () => {
  test("says what is known about the case, and names nobody by a code", () => {
    const card = fromMatter({ because: "Sam holds OperationsChecker", role: "OperationsChecker", facts: { used_percent: 46, severity: "low" }, evidence: [{ step: "inspect", by: "facts.present", verdict: "holds", output: "", assignmentId: null }, { step: "look", by: "cell:cell_1", verdict: null, output: "", assignmentId: null }], recommend: { choice: "holds", because: "facts.present checked it (inspect) and found that it holds" } });
    expect(card.facts).toContain("What is known: used percent: 46, severity: low");
    expect(card.facts).toContain("Why: Sam holds Operations Checker");
    expect(card.organization!.evidence.map((e) => e.by)).toEqual(["a fixed check", "a team on another machine"]);
    expect(card.organization!.recommend!.because).not.toContain("facts.present");
  });
  test("shows each choice and what follows, the work behind it, and no advice unless there is some", () => {
    const card = fromMatter(), html = draw(withCards([card])), shown = text(html);
    for (const words of ["Institute", "Check the finding", "It holds up", "The case stops here", "Ada holds Skeptic", "The draft"]) expect(shown).toContain(words);
    expect(html).toContain("/workbench/#trajectories/assignment%3Aas-1");
    expect(html).not.toContain("data-recommend");
    expect(card.preview.records).toEqual([{ ref: "step:case-1:review-finding", expected_digest: "sha256:m1" }]);
    expect(card.preview.code).not.toBe(fromMatter({ digest: "sha256:m2" }).preview.code);
    expect(text(draw(withCards([fromMatter({ recommend: { choice: "holds", because: "Bo checked it and found that it holds" } })])))).toContain("Recommended: It holds up. Bo checked it");
    expect(hasBannedWords(card.title)).toBe(false);
  });

  test("an empty list never reads as nothing waiting when the organization could not be asked", () => {
    const shown = text(draw({ ...START, view: "decide", data: deskState({ decide: { notices: ["Your organization could not be asked."], cards: [], unasked: true } }) }));
    expect(shown).toContain("could not be asked");
    expect(shown).not.toContain("Nothing needs you right now");
  });
});

test("standing responsibilities stay one quiet line until there is one, and are said in plain words", () => {
  const open = { cases: [], institution: { institutionId: "i-1", status: "active", revisions: [{ bindings: [] }] } } as never, model = { policies: [], measures: [], interactions: [] } as never;
  const shown = (duties: unknown[]): string => text(renderToStaticMarkup(<Duties work={{ connected: true, words: "", institutions: [], duties: duties as never, resources: [] }} open={open} model={model} busy={false} send={async () => true} />));
  expect(shown([])).toBe(" No standing responsibilities yet: cases start only when you give one. Add ");
  const one = shown([{ mandateId: "m-1", institutionId: "i-1", status: "active", state: "dormant", next: null, expiresAt: "2027-03-01T00:00:00Z", used: 10, allowed: 200000, settled: 2, stopped: 1, overlaps: [], paused: null, wait: null, digest: null,
    terms: { title: "Watch findings", direction: "Look at new findings", serves: { kind: "step", name: "draft-finding" }, owner: "Analyst", watches: [{ kind: "repository", everyMinutes: 30 }], doneWhen: ["A finding is written"], claims: [] }, episodes: [{ caseId: "case-1", why: "New commit 0123456789", at: "2026-12-26T10:00:00Z", status: "settled" }] }]);
  for (const words of ["Asleep until something happens", "10 of 200000 allowed tokens", "2 settled, 1 stopped", "The folder changed: 0123456789"]) expect(one).toContain(words);
  expect(one.toLowerCase()).not.toContain("mandate");
  expect(one).not.toContain("commit");
});

describe("answering an organization's matter at the desk", () => {
  let app: DeskApp, worldRef = "", digest = "sha256:m1", down = false, refuses = false;
  const sent: { capability: string; input: Record<string, unknown> }[] = [];
  const compiler: OrganizationCompiler = { compile: async (sea, namespace) => {
    worldRef = `world:${namespace}@sha256:${createHash("sha256").update(sea).digest("hex")}`;
    return { state: "compiled", institution: { schema_version: "domainforge-institution/v1", status: "proposed", namespace, world_ref: worldRef, units: [], roles: [], interactions: [], policies: [], measures: [], gaps: [] }, event_map: { schema_version: "domainforge-event-map/v1", namespace, world_ref: worldRef, operations: [], concepts: [] } };
  } };
  const client = { invoke: async (capability: string, input: Record<string, unknown>) => {
    if (down) throw new Error("connect ECONNREFUSED");
    if (capability === "institution.attention") return { items: [item(worldRef, { digest })] };
    sent.push({ capability, input });
    if (refuses) throw new Error('invocation of institution.answer failed: {"kind":"failed","message":"This has changed since it was shown to you. Look again; nothing was changed"}');
    return {};
  } };
  beforeAll(async () => {
    app = await startDeskApp({ organizationCompiler: compiler, workshop: () => ({ kind: "ready", client: client as never }) });
    const ports = { store: app.application.runtime.runtime.store, who: { tenant: app.application.caller.tenant, operator: app.application.caller.actor.id }, now: () => new Date("2026-11-06T10:00:00Z"), compiler, confirm: async () => null };
    const made = await changeOrganization(ports, { op: "create", title: "Institute", namespace: "institute", origin: "designed", synthetic: true, documents: [{ id: "CHARTER", title: "CHARTER.md", text: readFileSync(join(import.meta.dir, "../examples/organizations/research/documents/CHARTER.md"), "utf8") }] });
    await changeOrganization(ports, { op: "approve", id: made.id, expected_rev: made.rev, world_ref: worldRef });
  });
  afterAll(async () => { await app.stop(); });

  const card = async (): Promise<any> => (await app.state()).decide.cards.find((c: any) => c.kind === "organization");
  const answer = async (shown: any, more: Record<string, unknown> = {}) => {
    const response = await app.post("/desk/decide", { card_id: shown.id, choice: "accept", preview_code: shown.preview.code, records: shown.preview.records, ...more });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };

  test("it is counted, and the answer reaches Workbench with the version shown", async () => {
    const shown = await card();
    expect((await app.state()).status.waiting).toBe(1);
    expect(await answer(shown)).toMatchObject({ status: 200, body: { ok: true, message: "Answered: It holds up." } });
    expect(sent).toEqual([{ capability: "institution.answer", input: { item: shown.preview.records[0].ref, choice: "holds", expectedDigest: "sha256:m1" } }]);
  });

  test("a matter that changed, at the desk or in Workbench, is out of date and nothing is sent twice", async () => {
    const shown = await card(), before = sent.length;
    digest = "sha256:m2";
    expect(await answer(shown)).toMatchObject({ status: 409, body: { outcome: "preview_out_of_date" } });
    expect(await answer(await card(), { records: shown.preview.records })).toMatchObject({ status: 409, body: { outcome: "preview_out_of_date" } });
    expect(sent).toHaveLength(before);
    refuses = true;
    const refused = await answer(await card());
    expect(refused).toMatchObject({ status: 409, body: { outcome: "preview_out_of_date" } });
    refuses = false;
  });

  test("an unreachable Workbench is said, and there is nothing to answer", async () => {
    const shown = await card();
    down = true;
    const decide = (await app.state()).decide;
    expect(decide.unasked).toBe(true);
    expect(decide.notices.join(" ")).toContain("could not be asked");
    // Not "it was answered somewhere else": nobody knows that.
    expect(await answer(shown)).toMatchObject({ status: 503, body: { outcome: "unavailable" } });
    down = false;
  });
});

describe("VER-1-11: delayed decision response correlation", () => {
  test("delayed success or failure for card A never closes or injects an error into open preview B", () => {
    const [cardA, cardB] = cardsFrom([taskRow("apA", "sha256:aaa"), taskRow("apB", "sha256:bbb")]);
    const openedA = run(withCards([cardA!, cardB!]), { type: "preview-open", cardId: cardA!.id, choice: "accept" });
    const reqA = openedA.decision!;
    expect(reqA.generation).toBe(1);

    // User closes A and opens preview for B before A's response arrives.
    const openedB = run(openedA, { type: "preview-close" }, { type: "preview-open", cardId: cardB!.id, choice: "accept" });
    expect(openedB.decision?.cardId).toBe(cardB!.id);
    expect(openedB.decision?.generation).toBe(2);

    // Delayed success for A records A in decideNote without closing preview B.
    const afterOkA = run(openedB, { type: "decision-result", ok: true, message: "Card A approved.", choice: "accept", eventId: 1, cardId: cardA!.id, code: reqA.code, generation: reqA.generation });
    expect(afterOkA.decision?.cardId).toBe(cardB!.id);
    expect(afterOkA.decision?.generation).toBe(2);
    expect(afterOkA.decideNote).toEqual({ ok: true, message: "Card A approved.", choice: "accept", eventId: 1 });

    // Delayed failure for A records A in decideNote without polluting preview B.
    const afterFailA = run(afterOkA, { type: "decision-result", ok: false, message: "Card A failed.", choice: "accept", eventId: 2, cardId: cardA!.id, code: reqA.code, generation: reqA.generation });
    expect(afterFailA.decision?.cardId).toBe(cardB!.id);
    expect(afterFailA.decision?.problem).toBeNull();
    expect(afterFailA.decision?.busy).toBe(false);
    expect(afterFailA.decideNote).toEqual({ ok: false, message: "Card A failed.", choice: "accept", eventId: 2 });

    // A matching response for preview B updates/closes B normally.
    const reqB = afterFailA.decision!;
    const afterFailB = run(afterFailA, { type: "decision-result", ok: false, message: "Card B refused.", choice: "accept", eventId: 3, cardId: cardB!.id, code: reqB.code, generation: reqB.generation });
    expect(afterFailB.decision?.problem).toBe("Card B refused.");
    const afterOkB = run(afterFailB, { type: "decision-result", ok: true, message: "Card B approved.", choice: "accept", eventId: 4, cardId: cardB!.id, code: reqB.code, generation: reqB.generation });
    expect(afterOkB.decision).toBeNull();
    expect(afterOkB.decideNote).toEqual({ ok: true, message: "Card B approved.", choice: "accept", eventId: 4 });
  });
});
