// `serve --desktop` has no terminal. The shell that started it shows a native dialog and answers on the server's stdin, which
// neither the page nor HTTP can write to. Without that shell the reserved operation stays refused.
import { agentAnswer, readRows } from "./workshop-reads.ts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Access } from "../src/adapters/workshop.ts";
import { setConfirmationCodeSink } from "../src/capabilities/pending-confirmations.ts";
import { dialogText, DIALOG_LIMIT } from "../src/desk/desktop-confirm.ts";
import { READY_MARKER } from "../src/desktop.ts";
import { startDeskApp, type DeskApp } from "./support/desk-app.ts";
import { fakeCaseKeeper, type FakeKeeper } from "./support/fake-case-keeper.ts";
import { SoftwareAuthenticator } from "./support/remote-authenticator.ts";

const CASE = "case_20261107T061312Z_820737";
const NONCE = "test-nonce-1";
let keeper: FakeKeeper;
let app: DeskApp;
let port: string;
let writes: string[] = [];
let announced: { nonce: string; id: string; text: string }[] = [];
let shell: { receive: (line: string) => Promise<void> };

const workshop = (): Access => ({
  kind: "ready",
  client: {
    async invoke(capability, input) {
      const told = agentAnswer(capability, input);
      if (told) return told as never;
      const asked = input as Record<string, any>;
      if (capability === "case.handoff.status") return { handoffs: (asked.handoffs as object[]).map((h) => ({ ...h, link: "#handoffs/c/s", state: "not-found" })) } as never;
      writes.push(capability);
      return { assignmentId: asked.id } as never;
    },
    readRows: readRows(),
  },
});

beforeAll(() => {
  let plan: string[] = [];
  keeper = fakeCaseKeeper((r) => {
    switch (r.verb) {
      case "authority_approvals": return { json: { ok: true, approvals: [] } };
      case "approval_list": return { json: { approvals: [] } };
      case "case_list": return { json: { cases: [{ case_id: CASE, case_state: "active", summary: "Ship the checkout fix", created_at: "2026-11-07T06:13:12.793Z" }], unreadable: [] } };
      case "case_get_overview": return { json: { case_id: CASE, case_state: "active", template_ref: "t@1", digest: { ref: `case:${CASE}`, expected_digest: `sha256:${plan.join(",")}` } } };
      case "case_add_item": {
        const item = r.item as { plan_item_id: string };
        if (r.dry_run === true) return { json: { ok: true, dry_run: true, outcome: "would_add", case_id: r.case_id, plan_item_id: item.plan_item_id, proposed_by: "operator_local", item, plan_precondition: { ref: `plan:${CASE}`, expected_digest: "sha256:p" } } };
        writes.push("case_add_item");
        plan = [...plan, item.plan_item_id];
        return { json: { ok: true, case_id: r.case_id, plan_item_id: item.plan_item_id, proposed_by: "operator_local" } };
      }
      case "case_advance": return { json: { ok: true } };
      case "case_get_horizon": return { json: { case_id: CASE, case_state: "active", items: plan.map((id) => ({ plan_item_id: id, name: `Step ${id}`, item_kind: "human_task", execution: "pending", settlement: "unsettled" })) } };
      default: return { json: { ok: false, error_class: "unscripted_verb" } };
    }
  });
});
afterAll(() => keeper.stop());

const line = (marker: string, body: object): string => `${marker} ${JSON.stringify(body)}`;
const answer = (id: string, approve: boolean) => shell.receive(line("horizon-desktop-answer", { id, approve }));

async function call(path: string, body: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`${app.base}${path}`, { method: "POST", headers: { host: `localhost:${port}`, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as Record<string, any> };
}

const ceremony = (challenge: string) => ({ challenge, origin: `http://localhost:${port}`, rpId: "localhost" });

async function enrolment() {
  const authenticator = await new SoftwareAuthenticator().generate();
  const options = (await call("/desk/passkey/enroll/options", {})).body;
  return { authenticator, body: { ticket: options.ticket, credential: await authenticator.register(ceremony(options.options.challenge)) } };
}

async function previewed(text: string) {
  const { draftId } = await app.get("/desk/draft");
  const look = (await call("/desk/handoff/preview", { draft_id: draftId, text })).body;
  return { draft_id: draftId, text, plan_precondition: look.preview.plan_precondition, assign: false };
}

describe("the desktop confirmation channel", () => {
  beforeEach(async () => {
    writes = [];
    announced = [];
    setConfirmationCodeSink(null);
    app = await startDeskApp({ approvals: { socketPath: keeper.socketPath, service: { actor_id: "cognate-service", role: "service" }, operator: { actor_id: "actor:operator", role: "operator" }, timeoutMs: 1_500 }, workshop, now: () => new Date() });
    port = new URL(app.base).port;
    shell = app.application.openDesktopConfirm((written) => {
      expect(written.startsWith("horizon-desktop-confirm ")).toBe(true);
      announced.push(JSON.parse(written.slice("horizon-desktop-confirm ".length)));
    });
  });
  afterEach(async () => {
    setConfirmationCodeSink(() => undefined);
    await app.stop();
  });
  const attach = () => shell.receive(line("horizon-desktop-hello", { nonce: NONCE }));

  test("with no shell saying hello, it stays refused", async () => {
    const asked = await call("/desk/passkey/enroll/finish", (await enrolment()).body);
    expect([asked.status, asked.body.code]).toEqual([409, "no_terminal"]);
    expect(announced).toEqual([]);
  });

  test("a hand off waits for the dialog, shows the whole text, and HTTP cannot approve it", async () => {
    await attach();
    const text = `Fix the checkout total. ${"Check every line. ".repeat(40)}THE-END`;
    const handoff = await previewed(text);
    const asked = await call("/desk/handoff", handoff);
    expect([asked.status, asked.body.code]).toEqual([409, "awaiting_local_confirmation"]);
    expect(asked.body.message).toContain("window");
    expect(writes).toEqual([]);
    expect(announced.length).toBe(1);
    expect(announced[0]!.nonce).toBe(NONCE);
    expect(announced[0]!.id).toBe(asked.body.pending_id);
    expect(announced[0]!.text).toContain(text);

    // What a page could try: press again, name the id, claim to have confirmed, send the answer line as a request.
    const forged = { id: asked.body.pending_id, approve: true };
    for (const path of ["/desk/confirm", "/desk/desktop/answer", "/horizon-desktop-answer", "/desk/handoff"]) await call(path, { ...handoff, ...forged });
    const again = await call("/desk/handoff", handoff, { "x-horizon-person-proof": JSON.stringify(forged) });
    expect([again.status, again.body.pending_id]).toEqual([409, asked.body.pending_id]);
    expect([writes, announced.length]).toEqual([[], 1]);

    await answer(asked.body.pending_id, true);
    expect((await call("/desk/handoff", handoff)).status).toBe(200);
    expect(writes).toEqual(["case_add_item"]);
  });

  test("a disclosure confirmed in the dialog goes on at the next press, which is stamped later", async () => {
    await attach();
    const asked = { disclosure_id: "d1", question: "What changed?", provider_id: "p", model: "m", confirmation_digest: "x", confirmed_at: "2026-12-31T10:00:00.000Z" };
    const first = await call("/desk/disclosure/send", asked);
    expect([first.status, first.body.code]).toEqual([409, "awaiting_local_confirmation"]);
    await answer(first.body.pending_id, true);
    // The desk stamps each press anew; the confirmation covers what is sent, not when the button was pressed.
    const second = await call("/desk/disclosure/send", { ...asked, confirmed_at: "2026-12-31T10:00:30.000Z" });
    expect(second.body.code).not.toBe("awaiting_local_confirmation");
    expect(announced.length).toBe(1);
  });

  test("what is asked is said with names: a disclosure and a run label", async () => {
    await attach();
    const first = await call("/desk/disclosure/send", { disclosure_id: "d1", mode: "ask", case_ref: `case:${CASE}`, note_ids: ["n1", "n2"], question: "What changed?", provider_id: "anthropic", model: "claude", base_url_origin: "https://api.example", confirmation_digest: "x", confirmed_at: "2026-12-31T10:00:00.000Z" });
    expect(first.body.code).toBe("awaiting_local_confirmation");
    expect(announced[0]!.text).toBe('Send 2 notes from the case "T" to the model claude (anthropic, at https://api.example), with the question "What changed?"');
    await answer(first.body.pending_id, false);
    const label = await fetch(`${app.base}/desk/label`, { method: "POST", redirect: "manual", body: new URLSearchParams({ session: "session-0123456789abcdef", event: "e1", record_seq: "3", verdict: "wrong", first_failure: "it guessed" }) });
    expect(label.status).toBeLessThan(500);
    expect(announced[1]!.text).toBe('Mark record 3 of a recorded agent run as "wrong", first failure "it guessed" (run 89abcdef)');
  });

  test("one dialog at a time; cancel ends that ask, and an answer for another id does nothing", async () => {
    await attach();
    const first = (await enrolment()).body;
    const second = (await enrolment()).body;
    const asked = await call("/desk/passkey/enroll/finish", first);
    const other = await call("/desk/passkey/enroll/finish", second);
    expect([other.status, other.body.pending_id]).toEqual([409, null]);
    expect(other.body.message).toContain("already");
    await call("/desk/passkey/enroll/finish", first);
    expect(announced.length).toBe(1);

    await answer("pending_someone_else", true);
    expect((await call("/desk/passkey/enroll/finish", first)).status).toBe(409);
    await answer(asked.body.pending_id, false);
    await answer(asked.body.pending_id, true);
    const after = await call("/desk/passkey/enroll/finish", first);
    expect(after.status).toBe(409);
    expect(after.body.pending_id).not.toBe(asked.body.pending_id);
    expect(announced.length).toBe(2);
  });

  test("the dialog is used even with a desk passkey enrolled", async () => {
    await attach();
    const first = (await enrolment()).body;
    const asked = await call("/desk/passkey/enroll/finish", first);
    await answer(asked.body.pending_id, true);
    expect((await call("/desk/passkey/enroll/finish", first)).status).toBe(200);
    const sent = await call("/desk/handoff", await previewed("Fix the checkout total"));
    expect(sent.body.code).toBe("awaiting_local_confirmation");
    expect(announced.length).toBe(2);
    expect(writes).toEqual([]);
  });

  test("a cut is said, never silent", () => {
    expect(dialogText("send: hi\nthere‮")).toBe("send: hi there");
    const long = "x".repeat(DIALOG_LIMIT + 25);
    const shown = dialogText(long);
    expect(shown).toContain("25 more characters are not shown");
    expect(dialogText("y".repeat(DIALOG_LIMIT))).toBe("y".repeat(DIALOG_LIMIT));
  });
});

describe("horizon serve --desktop, answered on stdin", () => {
  test("announces on stdout, takes the answer on stdin, and still exits when stdin closes", async () => {
    const data = mkdtempSync(join(tmpdir(), "horizon-desktop-confirm-"));
    const child = Bun.spawn(["bun", "run", "src/main.ts", "serve", "--desktop", "--port", "0", "--data", data], { cwd: join(import.meta.dir, ".."), stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, HORIZON_SETUP: "" } });
    try {
      const reader = child.stdout.getReader();
      const decoder = new TextDecoder();
      let seen = "";
      const next = async (marker: string): Promise<any> => {
        for (;;) {
          const found = seen.split("\n").slice(0, -1).find((l) => l.startsWith(`${marker} `));
          if (found !== undefined) {
            seen = seen.slice(seen.indexOf(found) + found.length);
            return JSON.parse(found.slice(marker.length + 1));
          }
          const { value, done } = await reader.read();
          if (done) throw new Error(`stdout ended before ${marker}`);
          seen += decoder.decode(value);
        }
      };
      const ready = await next(READY_MARKER);
      child.stdin.write(`${line("horizon-desktop-hello", { nonce: NONCE })}\n`);
      await child.stdin.flush();
      const local = ready.url.replace("127.0.0.1", "localhost");
      port = new URL(local).port;
      const raw = (path: string, body: unknown, cookie?: string) =>
        fetch(`${ready.url}${path}`, { method: "POST", headers: { "x-test-no-session": "1", "content-type": "application/json", host: `localhost:${port}`, origin: local, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
      const cookie = /horizon_desk=[A-Za-z0-9_-]+/.exec((await raw("/desk/pair", { code: ready.code })).headers.get("set-cookie") ?? "")![0];
      const authenticator = await new SoftwareAuthenticator().generate();
      const options = (await (await raw("/desk/passkey/enroll/options", {}, cookie)).json()) as any;
      const body = { ticket: options.ticket, credential: await authenticator.register(ceremony(options.options.challenge)) };
      const asked = await raw("/desk/passkey/enroll/finish", body, cookie);
      expect(asked.status).toBe(409);
      const shown = await next("horizon-desktop-confirm");
      expect(shown.nonce).toBe(NONCE);
      child.stdin.write(`${line("horizon-desktop-answer", { id: shown.id, approve: true })}\n`);
      await child.stdin.flush();
      let status = 409;
      for (let tries = 0; tries < 50 && status === 409; tries += 1) {
        await Bun.sleep(100);
        status = (await raw("/desk/passkey/enroll/finish", body, cookie)).status;
      }
      expect(status).toBe(200);
      await child.stdin.end();
      expect(await Promise.race([child.exited, Bun.sleep(20_000).then(() => "timeout")])).toBe(0);
    } finally {
      child.kill();
      await child.exited;
      rmSync(data, { recursive: true, force: true });
    }
  }, 120_000);
});
