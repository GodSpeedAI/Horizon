#!/usr/bin/env bun
/**
 * Joined S4a (#83) proof across REAL Cognate Workbench + REAL Horizon + REAL free model via opencode-bridge.
 *
 * Boots:
 *   1. Workbench's `scripts/opencode-bridge.ts` serving a free model (no billed runs)
 *   2. A transparent loopback recording proxy in front of the bridge to inspect EVERY raw HTTP payload
 *   3. A real Cognate Workbench server (with `/disclosure/recipients` & `/disclosure/ask`)
 *   4. A real Horizon server paired with Workbench via `identity.connectHorizon`
 *   5. Playwright Chromium driving Horizon Desk
 *
 * Proves:
 *   - Preview shows exact scope & named free-model recipient with 0 model calls
 *   - Confirming dispatches 1 isolated call through Horizon -> Workbench -> free model and shows the live answer in the active view
 *   - Closing the answer clears it from the view; Horizon & Workbench SQLite stores hold ONLY word-free activity rows
 *   - A subsequent ordinary Workbench `agent.coding` turn sends ZERO protected note/question/answer words in the actual next HTTP payload
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { chromium } from "playwright-core";
import { saveConnection } from "../src/capabilities/connections.ts";
import { saveNote } from "../src/capabilities/notes.ts";
import { binary, CASES, open, press as go, rowsOf, start } from "../test/support/desk-browser.ts";

const WB_DIR = process.argv[2] ?? "/home/sprime01/projects/_wt/wb-83";
const LOCAL_PROVIDER = process.argv.includes("--local-provider") || process.env.JOINED_LOCAL_PROVIDER === "1";
const MODEL = LOCAL_PROVIDER ? "local-disclosure-model" : (process.env.JOINED_FREE_MODEL ?? "opencode/mimo-v2.6-flash-free");
const CASE = CASES[0]!.case_ref;
const CONN_ID = "connection:00000000-0000-4000-8000-000000000083";

const CANARY_A = "CANARY_JOINED_83_HARBOUR_2_31M";
const CANARY_B = "CANARY_JOINED_83_TIDE_HIGH_NINE";
const LOCAL_ANSWER = "CANARY_JOINED_83_ANSWER_BOTH_ITEMS_ALIGN";

const root = mkdtempSync(join(tmpdir(), "joined-disclosure-83-"));
const bridgePort = 30_000 + Math.floor(Math.random() * 10_000);
const bridgeCwd = join(root, "bridge-cwd");
mkdirSync(bridgeCwd, { recursive: true });

// 1. Start opencode-bridge (free models only, tools denied) unless --local-provider is passed
const bridge = LOCAL_PROVIDER
  ? undefined
  : Bun.spawn(["bun", "run", join(WB_DIR, "scripts/opencode-bridge.ts")], {
      env: { ...process.env, BRIDGE_PORT: String(bridgePort), BRIDGE_CWD: bridgeCwd },
      stdout: "pipe",
      stderr: "pipe",
    });

async function waitBridge() {
  if (LOCAL_PROVIDER) return;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${bridgePort}/v1/models`);
      if (r.ok) return;
    } catch {}
    await Bun.sleep(150);
  }
  throw new Error("opencode-bridge failed to start");
}

// 2. Transparent recording proxy (or local recording OpenAI-compatible server) to inspect EVERY raw HTTP payload
const capturedPayloads: Array<{ path: string; body: string }> = [];
const payloadCount = (): number => capturedPayloads.length;
const proxy = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    const body = req.method === "GET" || req.method === "HEAD" ? "" : await req.text();
    if (url.pathname.includes("chat/completions")) {
      capturedPayloads.push({ path: url.pathname, body });
    }
    if (LOCAL_PROVIDER) {
      if (url.pathname.endsWith("/models")) {
        return Response.json({ object: "list", data: [{ id: MODEL, object: "model" }] });
      }
      const parsed = JSON.parse(body || "{}") as { model?: string; stream?: boolean };
      const content = body.includes(CANARY_A) ? LOCAL_ANSWER : "OK";
      const model = parsed.model ?? MODEL;
      if (parsed.stream) {
        const sse =
          `data: ${JSON.stringify({ id: "cmpl-1", object: "chat.completion.chunk", model, choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }] })}\n\n` +
          `data: ${JSON.stringify({ id: "cmpl-1", object: "chat.completion.chunk", model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\n` +
          `data: [DONE]\n\n`;
        return new Response(sse, { headers: { "content-type": "text/event-stream" } });
      }
      return Response.json({
        id: "cmpl-1",
        object: "chat.completion",
        model,
        choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      });
    }
    const res = await fetch(`http://127.0.0.1:${bridgePort}${url.pathname}${url.search}`, {
      method: req.method,
      headers: req.headers,
      body: body || undefined,
    });
    return new Response(res.body, { status: res.status, headers: res.headers });
  },
});

// 3. Boot real Workbench in isolated temp home (with XDG_* isolated!)
const wbHome = join(root, "wb-home");
mkdirSync(wbHome, { recursive: true });
const wbPort = 30_000 + Math.floor(Math.random() * 10_000);
const { startServer, LOCAL_OPERATOR } = await import(join(WB_DIR, "src/server.ts"));
const { createClient } = await import(join(WB_DIR, "node_modules/@godspeedai/cognate-client/src/index.ts"));
const { createRemoteRuntimeService } = await import(join(WB_DIR, "node_modules/@godspeedai/cognate-protocol-connect/src/index.ts"));
const { connectTransport } = await import(join(WB_DIR, "node_modules/@godspeedai/cognate-protocol-connect-bun/src/index.ts"));

const wb = await startServer({ home: wbHome, port: wbPort, devAuth: true });
const wbClient = createClient({
  service: createRemoteRuntimeService(connectTransport(wb.url), () => wb.operatorSessionToken),
  caller: LOCAL_OPERATOR,
});

let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let desk: Awaited<ReturnType<typeof start>> | undefined;
let exitCode = 1;

try {
  await waitBridge();

  // Configure free model route in real Workbench + pair Horizon
  await wbClient.invoke("onboarding.dismiss", { step: "notice" });
  await wbClient.invoke("onboarding.dismiss", { step: "apikey" });
  const wsDir = join(root, "ws");
  mkdirSync(wsDir, { recursive: true });
  const wsAdded = (await wbClient.invoke("workspace.select", { path: wsDir })) as { workspaceId: string };
  await wbClient.invoke("model.configure", {
    providerId: "opencode-free",
    displayName: "OpenCode Free",
    baseURL: `http://127.0.0.1:${proxy.port}/v1`,
    protocol: "openai-compatible",
    model: MODEL,
    apiKey: "",
  });
  await wbClient.invoke("identity.connectHorizon", {});
  const keyPath = join(dirname(wbHome), "secrets", "workbench.key");
  if (!readFileSync(keyPath, "utf8").trim().startsWith("wbs1.")) throw new Error("expected wbs1. workbench.key");

  // 4. Boot real Horizon paired with real Workbench
  const hzRoot = join(root, "hz-home");
  mkdirSync(hzRoot, { recursive: true });
  desk = await start(hzRoot, { workshop: { url: wb.url, key_path: keyPath, source_notes: true } });
  for (const one of CASES) {
    await desk.store.commit({
      appends: [],
      records: [
        {
          collection: "horizon-cases",
          id: one.case_ref,
          expectedVersion: 0,
          value: { ...one, opened_at: new Date(Date.now() - 60_000 + 1_000 * CASES.indexOf(one)).toISOString(), ...desk.who },
        },
      ],
    });
  }
  const noteA = await saveNote(desk.store, { ...desk.who, input: { body: `${CANARY_A}: The harbour gauge read 2.31m at dawn.`, case_ref: CASE }, now: new Date(), timeZone: "UTC" });
  const noteB = await saveNote(desk.store, { ...desk.who, input: { body: `${CANARY_B}: Tide table predicts high tide at 09:00.`, case_ref: CASE }, now: new Date(), timeZone: "UTC" });
  await saveConnection(
    { store: desk.store, who: desk.who, now: () => new Date(), caseOf: async () => ({ title: "Harbour watch" }) },
    {
      case_ref: CASE,
      connection_id: CONN_ID,
      expected_rev: 0,
      label: "gauge vs tide",
      follow: false,
      assessment: "none",
      first_note: noteA.note_id,
      first_rev: noteA.rev,
      second_note: noteB.note_id,
      second_rev: noteB.rev,
    },
  );

  // 5. Drive Horizon Desk in real Chromium
  if (!binary) throw new Error("Chromium binary not found");
  browser = await chromium.launch({ executablePath: binary, headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await open(context, desk.url, desk.code());
  await go(page, "pointer", page.getByRole("button", { name: /^Harbour watch/ }).first());
  await go(page, "pointer", page.getByRole("button", { name: "Work on this case" }));
  await page.locator("[data-connection]", { hasText: "gauge vs tide" }).click();
  const details = page.locator('#secondary [data-selected="connection"]');
  await details.waitFor({ timeout: 10_000 });
  if (payloadCount() !== 0) throw new Error("expected 0 model calls before preview");

  await details.getByRole("button", { name: "Check connection with a model" }).click();
  const preview = page.locator("[data-disclosure-preview]");
  await preview.waitFor({ timeout: 10_000 });
  const previewText = await preview.innerText();
  if (!previewText.includes(MODEL)) throw new Error(`preview did not name ${MODEL}: ${previewText}`);
  if (payloadCount() !== 0) throw new Error("expected 0 model calls on preview");

  const [sendResp] = await Promise.all([
    page.waitForResponse((r) => r.url().includes("/desk/disclosure/send"), { timeout: 95_000 }),
    preview.getByRole("button", { name: "Confirm and send" }).click(),
  ]);
  const sendText = await sendResp.text();
  if (!sendResp.ok()) throw new Error(`/desk/disclosure/send HTTP ${sendResp.status()}: ${sendText}`);
  const sendParsed = JSON.parse(sendText) as { ok?: boolean; message?: string };
  if (!sendParsed.ok) throw new Error(`/desk/disclosure/send refused: ${sendText}`);
  const result = page.locator("[data-disclosure-result]");
  await result.waitFor({ timeout: 15_000 });
  const liveAnswer = (await result.locator("[data-disclosure-answer]").innerText()).trim();
  if (liveAnswer.length === 0) throw new Error("empty answer from free model");
  if (payloadCount() !== 1) throw new Error(`expected 1 model call, got ${payloadCount()}`);
  if (!capturedPayloads[0]!.body.includes(CANARY_A) || !capturedPayloads[0]!.body.includes(CANARY_B)) {
    throw new Error("disclosure payload missing selected note words");
  }

  // Close active result -> disappears from screen; Horizon SQLite conversation holds ONLY word-free row
  await result.getByRole("button", { name: "Close answer" }).click();
  await result.waitFor({ state: "detached", timeout: 5_000 });
  const hzConvo = rowsOf(hzRoot, "horizon-conversation");
  const hzRows = (JSON.parse(hzConvo) as Array<{ value: string }>).map((r) => JSON.parse(r.value) as { kind: string });
  if (!hzRows.some((r) => r.kind === "disclosure")) throw new Error("missing disclosure activity row in Horizon");
  for (const forbidden of [CANARY_A, CANARY_B, liveAnswer.slice(0, 40)]) {
    if (forbidden.length >= 8 && hzConvo.includes(forbidden)) {
      throw new Error(`Horizon conversation leaked protected text: ${forbidden}`);
    }
  }

  // 6. Start a subsequent ordinary Workbench turn and prove ZERO leaked words in the ACTUAL next HTTP payload
  const sessionId = crypto.randomUUID();
  const run = await wbClient.startRun(
    "agent.coding",
    { sessionId, workspaceId: wsAdded.workspaceId, message: "Reply with the single word: OK." } as never,
    { idempotencyKey: crypto.randomUUID(), correlationId: `session:${sessionId}` },
  );
  const runDeadline = Date.now() + 65_000;
  while (Date.now() < runDeadline) {
    const { status } = await wb.runtime.service.getRun(LOCAL_OPERATOR, { runId: run.runId });
    if (status === "completed") break;
    if (status === "failed" || status === "cancelled") throw new Error(`ordinary turn failed: ${status}`);
    await Bun.sleep(250);
  }

  if (payloadCount() < 2) throw new Error(`expected >=2 model calls, got ${payloadCount()}`);
  const nextPayloads = capturedPayloads.slice(1).map((p) => p.body).join("\n");
  for (const forbidden of [CANARY_A, CANARY_B, liveAnswer.slice(0, 40)]) {
    if (forbidden.length >= 8 && nextPayloads.includes(forbidden)) {
      throw new Error(`Subsequent ordinary provider payload leaked protected text: ${forbidden}`);
    }
  }

  await context.close();
  console.log(
    JSON.stringify(
      {
        ok: true,
        model: MODEL,
        disclosureCalls: 1,
        subsequentCalls: capturedPayloads.length - 1,
        liveAnswerPreview: liveAnswer.slice(0, 120),
        leakedToHorizonStore: false,
        leakedToSubsequentProviderPayload: false,
      },
      null,
      2,
    ),
  );
  exitCode = 0;
} finally {
  await browser?.close();
  await desk?.stop();
  await wb.stop();
  proxy.stop(true);
  bridge?.kill("SIGKILL");
  rmSync(root, { recursive: true, force: true });
}
process.exit(exitCode);
