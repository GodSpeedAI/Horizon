/**
 * A Horizon that runs as a service has no terminal. One attached through its private socket shows the codes and takes them back,
 * so a browser can be paired and a step marked done there. Without one, nothing is shown and nothing changes.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemoryStore } from "@godspeedai/cognate-store-memory";
import type { ApprovalAuthority } from "../src/adapters/sea-forge-config.ts";
import { gate, setConfirmationCodeSink } from "../src/capabilities/pending-confirmations.ts";
import { createDeskPairing } from "../src/desk/pairing.ts";
import { openOperatorTerminal, terminalText, type OperatorTerminal } from "../src/desk/operator-terminal.ts";
import { startDeskApp, type DeskApp } from "./support/desk-app.ts";
import { fakeCaseKeeper, type FakeKeeper } from "./support/fake-case-keeper.ts";

interface Person {
  readonly socket: Socket;
  readonly seen: () => string;
  readonly waitFor: (pattern: RegExp) => Promise<RegExpExecArray>;
  readonly closed: Promise<void>;
}
async function attach(path: string): Promise<Person> {
  const socket = connect(path);
  let text = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => (text += chunk));
  socket.on("error", () => undefined);
  const closed = new Promise<void>((resolve) => socket.on("close", () => resolve()));
  await new Promise<void>((resolve, reject) => {
    socket.on("connect", resolve);
    socket.once("error", reject);
  });
  const waitFor = async (pattern: RegExp): Promise<RegExpExecArray> => {
    for (let i = 0; i < 200; i += 1) {
      const found = pattern.exec(text);
      if (found !== null) return found;
      await Bun.sleep(10);
    }
    throw new Error(`the terminal never showed ${pattern}, only:\n${text}`);
  };
  return { socket, seen: () => text, waitFor, closed };
}

describe("the socket", () => {
  let dir: string;
  let terminal: OperatorTerminal | null = null;
  const typed: string[] = [];
  const left: string[] = [];
  let hold: Promise<void> = Promise.resolve();
  const events = { attached: (show: (line: string) => void) => show("hello"), left: () => void left.push("left"), typed: async (line: string) => {
    typed.push(line);
    await hold;
  } };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "hz-term-"));
    chmodSync(dir, 0o700);
    typed.length = 0;
    left.length = 0;
    hold = Promise.resolve();
  });
  afterEach(() => {
    terminal?.stop();
    terminal = null;
    rmSync(dir, { recursive: true, force: true });
  });

  test("is refused in a folder that others can enter", async () => {
    for (const mode of [0o755, 0o750, 0o701]) {
      chmodSync(dir, mode);
      await expect(openOperatorTerminal(join(dir, "t.sock"), events)).rejects.toThrow(/closed to everyone else/);
    }
  });
  test("never removes a file that is not a socket", async () => {
    const path = join(dir, "t.sock");
    writeFileSync(path, "keep me");
    await expect(openOperatorTerminal(path, events)).rejects.toThrow();
    expect(await Bun.file(path).text()).toBe("keep me");
  });
  test("is closed to other accounts, shows nothing when nobody is attached, and passes typed lines on", async () => {
    const path = join(dir, "t.sock");
    terminal = await openOperatorTerminal(path, events);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(terminal.attached()).toBe(false);
    expect(terminal.terminal("a code")).toBe(false);
    const person = await attach(path);
    await person.waitFor(/hello/);
    expect(terminal.terminal("a line")).toBe(true);
    await person.waitFor(/a line/);
    expect(person.seen()).not.toContain("a code");
    person.socket.write("12");
    person.socket.write("3456\n");
    for (let i = 0; i < 100 && typed.length === 0; i += 1) await Bun.sleep(10);
    expect(typed).toEqual(["123456"]);
    person.socket.destroy();
    await person.closed;
    for (let i = 0; i < 100 && terminal.attached(); i += 1) await Bun.sleep(10);
    expect(terminal.terminal("later")).toBe(false);
  });
  test("has one terminal at a time, and an endless line ends it", async () => {
    const path = join(dir, "t.sock");
    terminal = await openOperatorTerminal(path, events);
    const first = await attach(path);
    await first.waitFor(/hello/);
    const second = await attach(path);
    await second.waitFor(/hello/);
    await first.closed;
    expect(first.seen()).toContain("Another terminal was attached");
    terminal.terminal("for the second only");
    await second.waitFor(/for the second only/);
    expect(first.seen()).not.toContain("for the second only");
    second.socket.write("x".repeat(1000));
    await second.closed;
    expect(typed).toEqual([]);
  });
  test("a line queued on a replaced terminal is not read", async () => {
    const path = join(dir, "t.sock");
    terminal = await openOperatorTerminal(path, events);
    const first = await attach(path);
    await first.waitFor(/hello/);
    let release = () => {};
    hold = new Promise<void>((resolve) => (release = resolve));
    first.socket.write("one\ntwo\n");
    for (let i = 0; i < 100 && typed.length === 0; i += 1) await Bun.sleep(10);
    const second = await attach(path);
    await second.waitFor(/hello/);
    release();
    await Bun.sleep(30);
    expect(typed).toEqual(["one"]);
    expect(left).toEqual(["left"]);
  });
  test("text from a case cannot redraw the terminal", () => {
    expect(terminalText("a\u001b[2Jb\r\nc\u202ed")).toBe("a [2Jb c d");
    expect(terminalText("x".repeat(500)).length).toBeLessThan(210);
  });
});

test("a renewed pairing code replaces the one before, and sessions stay", () => {
  const made = createDeskPairing(() => new Date("2026-12-20T10:00:00Z"));
  made.refuseWithoutTerminal("Attach a terminal.");
  expect(made.pairing.pair(made.code)).toMatchObject({ ok: false, words: "Attach a terminal." });
  const second = made.renew();
  expect(made.pairing.pair(made.code).ok).toBe(false);
  const paired = made.pairing.pair(second);
  expect(paired.ok).toBe(true);
  expect(made.pairing.pair(second).ok).toBe(false);
  const third = made.renew();
  expect(made.pairing.paired(paired.ok ? paired.cookie.split(";")[0]! : null)).toBe(true);
  expect(made.pairing.pair(third).ok).toBe(true);
});

describe("marking a step done from the desk", () => {
  const CASE = "case_20261220T100000Z_000107";
  let keeper: FakeKeeper;
  let app: DeskApp;
  let dir: string;
  let digest = "sha256:o1";
  const completed: Record<string, unknown>[] = [];
  beforeAll(async () => {
    setConfirmationCodeSink(null);
    dir = mkdtempSync(join(tmpdir(), "hz-term-app-"));
    chmodSync(dir, 0o700);
    keeper = fakeCaseKeeper((r) => {
      switch (r.verb) {
        case "authority_approvals":
        case "approval_list":
          return { json: { ok: true, approvals: [] } };
        case "case_list":
          return { json: { cases: [{ case_id: CASE, case_state: "active", summary: "Release", created_at: "2026-12-20T10:00:00Z" }], unreadable: [] } };
        case "case_get_horizon":
          return { json: { case_id: CASE, case_state: "active", events_folded: 1, items: [{ plan_item_id: "signoff", name: "operator sign-off", item_kind: "human_task", execution: completed.length === 0 ? "active" : "completed", settlement: completed.length === 0 ? "unsettled" : "accepted", last_event_at: "2026-12-20T10:00:00Z" }] } };
        case "case_get_overview":
          return { json: { case_id: CASE, case_state: "active", summary: "x", created_at: "t", item_count: 1, stages: [], run_ids: [], settlements: [], digest: { ref: `case:${CASE}`, expected_digest: digest } } };
        case "human_task_complete":
          completed.push(r);
          return { json: { ok: true } };
        default:
          return { json: { ok: false, error_class: "unscripted_verb" } };
      }
    });
    const approvals: ApprovalAuthority = { socketPath: keeper.socketPath, service: { actor_id: "cognate-service", role: "service" }, operator: { actor_id: "actor:operator", role: "operator" }, timeoutMs: 1_500 };
    app = await startDeskApp({ approvals });
    await app.state(); // pairs this client, as a person did before
    await app.application.openOperatorTerminal(join(dir, "t.sock"));
  });
  afterAll(async () => {
    setConfirmationCodeSink(() => undefined);
    await app.stop();
    keeper.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const card = async () => (await app.state()).decide.cards.find((c: any) => c.kind === "human_step");
  const press = async (shown: any, reason: string) => {
    const response = await app.post("/desk/decide", { card_id: shown.id, choice: "accept", preview_code: shown.preview.code, records: shown.preview.records, reason });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  const CODE = /Waiting for you: mark done: "operator sign-off: Release" \(step signoff of case case_20261220T100000Z_000107\) with the reason "checked it"\. [^\n]*Code: (\d{6})/;

  test("needs the code for exactly this step, version and reason, and then happens once", async () => {
    const shown = await card();
    expect(shown.blocked).toBeNull();

    // Nobody attached: nothing happens, and the person is told how to get a terminal.
    const alone = await press(shown, "checked it");
    expect(alone.status).toBe(409);
    expect(alone.body.message).toContain("Run horizon-terminal");
    expect(completed).toHaveLength(0);

    // A terminal that leaves takes its code with it: the next press asks with a new one.
    const gone = await attach(join(dir, "t.sock"));
    await gone.waitFor(/pairing code/);
    expect((await press(shown, "checked it")).status).toBe(409);
    const [, lost] = await gone.waitFor(CODE);
    const person = await attach(join(dir, "t.sock"));
    await gone.closed;
    await person.waitFor(/pairing code: \w{4}-\w{4}/);
    const asked = await press(shown, "checked it");
    expect(asked.status).toBe(409);
    expect(asked.body.code).toBe("awaiting_local_confirmation");
    const [, code] = await person.waitFor(CODE);
    expect(code).not.toBe(lost);
    expect(JSON.stringify(asked.body)).not.toContain(code!);
    expect(completed).toHaveLength(0);

    // Pressing again without the code changes nothing.
    expect((await press(shown, "checked it")).status).toBe(409);
    person.socket.write(code === "000000" ? "000001\n" : "000000\n");
    await person.waitFor(/matches nothing/);
    expect((await press(shown, "checked it")).status).toBe(409);
    expect(completed).toHaveLength(0);

    person.socket.write(`${code}\n`);
    await person.waitFor(/Confirmed\./);
    // Another reason was not confirmed, and a changed case is refused even with a confirmed code.
    expect((await press(shown, "something else")).status).toBe(409);
    digest = "sha256:o2";
    expect((await press(shown, "checked it")).body.outcome).toBe("preview_out_of_date");
    digest = "sha256:o1";
    expect(completed).toHaveLength(0);

    const done = await press(shown, "checked it");
    expect(done.body).toMatchObject({ ok: true });
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({ case_id: CASE, item_id: "signoff", justification: "checked it", preconditions: { records: [{ ref: `case:${CASE}`, expected_digest: digest }] } });
    expect((await press(shown, "checked it")).status).toBe(404);
    expect(completed).toHaveLength(1);
    person.socket.destroy();
  });
});

describe("acting on a condition of the case (#84)", () => {
  const CASE = "case_20261220T100000Z_000107";
  const REF = `case:${CASE}`;
  const ID = "connection:00000000-0000-4000-8000-000000000001";
  let keeper: FakeKeeper;
  let app: DeskApp;
  let dir: string;
  let done = false;
  /** Whether the next completion lands, and whether its answer arrives. */
  let next: { lands: boolean; answers: boolean } = { lands: true, answers: true };
  const completed: Record<string, unknown>[] = [];
  beforeAll(async () => {
    setConfirmationCodeSink(null);
    dir = mkdtempSync(join(tmpdir(), "hz-act-"));
    chmodSync(dir, 0o700);
    keeper = fakeCaseKeeper((r) => {
      switch (r.verb) {
        case "authority_approvals":
        case "approval_list":
          return { json: { ok: true, approvals: [] } };
        case "case_list":
          return { json: { cases: [{ case_id: CASE, case_state: "active", summary: "Release", created_at: "2026-12-20T10:00:00Z" }], unreadable: [] } };
        case "case_get_horizon":
          return { json: { case_id: CASE, case_state: "active", events_folded: 1, items: [{ plan_item_id: "signoff", name: "operator sign-off", item_kind: "human_task", execution: done ? "completed" : "active", settlement: "unsettled", required: true, last_event_at: "2026-12-20T10:00:00Z" }] } };
        case "case_get_overview":
          return { json: { case_id: CASE, case_state: "active", summary: "x", created_at: "t", item_count: 1, stages: [], run_ids: [], settlements: [], digest: { ref: REF, expected_digest: "sha256:o1" } } };
        case "human_task_complete":
          completed.push(r);
          if (next.lands) done = true;
          return next.answers ? { json: { ok: true } } : { close: true };
        default:
          return { json: { ok: false, error_class: "unscripted_verb" } };
      }
    });
    const approvals: ApprovalAuthority = { socketPath: keeper.socketPath, service: { actor_id: "cognate-service", role: "service" }, operator: { actor_id: "actor:operator", role: "operator" }, timeoutMs: 1_500 } as ApprovalAuthority;
    app = await startDeskApp({ approvals });
    await app.state();
    await app.application.openOperatorTerminal(join(dir, "t.sock"));
  });
  afterAll(async () => {
    setConfirmationCodeSink(() => undefined);
    await app.stop();
    keeper.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const card = async () => (await app.state()).decide.cards.find((c: any) => c.kind === "human_step");
  const post = async (path: string, body: unknown) => {
    const response = await app.post(path, body);
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  const press = async (shown: any, reason: string, because?: unknown) => post("/desk/decide", { card_id: shown.id, choice: "accept", preview_code: shown.preview.code, records: shown.preview.records, reason, ...(because === undefined ? {} : { because }) });

  test("a proposal is the same act as the direct one, rests on what was seen, and recovers from a lost answer", async () => {
    const note = async (body: string) => (await post("/desk/note", { body, case_ref: REF })).body.note.note_id as string;
    const [first, second] = [await note("Gauge 2.31"), await note("Limit 2.40")];
    const wish = { case_ref: REF, connection_id: ID, expected_rev: 0, label: "is under", follow: false, assessment: "holds", first_note: first, first_rev: 1, second_note: second, second_rev: 1 };
    expect((await post("/desk/connection/save", wish)).body.ok).toBe(true);
    const because = { case_ref: REF, connection_id: ID, rev: 1, first_now: 1, second_now: 1 };
    const shown = await card();
    const person = await attach(join(dir, "t.sock"));
    await person.waitFor(/pairing code/);

    // Not what was seen, not this case, not this kind of decision, no session: nothing is asked for and nothing is sent.
    for (const wrong of [{ ...because, rev: 2 }, { ...because, first_now: 2 }, { ...because, case_ref: "case:other" }, { ...because, connection_id: "connection:none" }, "yes", null])
      expect((await press(shown, "checked it", wrong)).body.outcome).toBe("condition_changed");
    const agent = await fetch(`${app.base}/desk/decide`, { method: "POST", headers: { "content-type": "application/json", "x-test-no-session": "1", authorization: "Bearer agent" }, body: JSON.stringify({ card_id: shown.id, choice: "accept", preview_code: shown.preview.code, records: shown.preview.records, reason: "checked it", because }) });
    expect(agent.ok).toBe(false);
    expect(person.seen()).not.toMatch(/Waiting for you/);

    // The code is for this act. The condition is asked for again after it.
    expect((await press(shown, "checked it", because)).body.code).toBe("awaiting_local_confirmation");
    const [, code] = await person.waitFor(/Waiting for you: mark done: [^\n]*Code: (\d{6})/);
    person.socket.write(`${code}\n`);
    await person.waitFor(/Confirmed\./);
    expect((await post("/desk/note", { note_id: first, expected_rev: 1, body: "Gauge 2.90" })).body.ok).toBe(true);
    expect((await press(shown, "checked it", because)).body.outcome).toBe("condition_changed");
    expect(completed).toHaveLength(0);

    // The code was for the condition it was asked with: left out or replaced, another code is needed.
    const now = { ...because, first_now: 2 };
    const codeOf = new Map<unknown, string>();
    const ask = async (because_?: unknown) => {
      const had = person.seen().length;
      expect((await press(shown, "checked it", because_)).body.code).toBe("awaiting_local_confirmation");
      for (let i = 0; i < 100 && !/Code: \d{6}/.test(person.seen().slice(had)); i += 1) await Bun.sleep(10);
      codeOf.set(because_, /Code: (\d{6})/.exec(person.seen().slice(had))![1]!);
    };
    await ask();
    await ask(now);
    expect(completed).toHaveLength(0);
    const confirmed = async (because_?: unknown) => {
      person.socket.write(`${codeOf.get(because_)}\n`);
      await Bun.sleep(150);
      return press(shown, "checked it", because_);
    };

    // Looked at again. The answer is lost before the step was done: it still waits, and may be sent again.
    next = { lands: false, answers: false };
    const lost = await confirmed(now);
    expect([lost.status, lost.body.ok]).toEqual([502, false]);
    expect(lost.body.message).toContain("may or may not be marked done");
    expect(await card()).toBeDefined();

    // Sent again, without the condition: the same act under the same request, so the keeper can tell a repeat.
    next = { lands: true, answers: false };
    const direct = await confirmed();
    expect(direct.body.ok).toBe(false);
    expect(completed).toHaveLength(2);
    expect(completed[1]).toEqual(completed[0]!);
    expect(completed[0]).toMatchObject({ case_id: CASE, item_id: "signoff", justification: "checked it", preconditions: { records: [{ ref: REF, expected_digest: "sha256:o1" }] } });

    // It landed although no answer came: the keeper's own state says so, and nothing is sent a third time.
    expect(await card()).toBeUndefined();
    expect((await press(shown, "checked it", now)).body.outcome).toBe("gone");
    expect(completed).toHaveLength(2);
    // Done is not settled: that is the owner's own word, and it still says unsettled.
    expect(JSON.stringify((await app.state()).decide)).not.toMatch(/settled\b(?<!unsettled)/);
    person.socket.destroy();
  });
});

test("a code whose terminal left while it was being saved is replaced on the next press", async () => {
  const store = createMemoryStore();
  setConfirmationCodeSink(null);
  const visible = new Set<string>();
  const ask = (leaves: boolean) =>
    gate(store, { tenant: "t", operator: "o", operationId: "case.task.complete", params: { step: "s" }, now: new Date("2026-12-20T10:00:00Z") }, {
      // The code is shown before its record is saved. Here the terminal leaves in between.
      terminal: () => true,
      shown: (id) => void (leaves ? visible.clear() : visible.add(id)),
      readable: (id) => visible.has(id),
    });
  const lost = await ask(true);
  const next = await ask(false);
  expect(next.pending_id).not.toBe(lost.pending_id);
  expect((await ask(false)).pending_id).toBe(next.pending_id);
  setConfirmationCodeSink(() => undefined);
});
