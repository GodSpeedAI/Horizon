/** Reading one capture: a real file key and a stand-in for Workbench's `POST /capture/read`. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemoryStore } from "@godspeedai/cognate-store-memory";
import { captureKeyPath, keepsToItself, noteDeskOwner, ownsCaptureKey, readCapture as read } from "../src/adapters/capture.ts";
import { whileShown } from "../src/capabilities/source-notes.ts";
import { contentDigest, type PinnedSource } from "../src/domain/source.ts";

const root = mkdtempSync(join(tmpdir(), "desk-source-"));
const text = "A paragraph Workbench keeps.";
const pin: PinnedSource = { run_ref: "run-1", browser_session_ref: "session-1", capture_ref: "capture-1", content_digest: contentDigest(text) };
const good = { runId: "run-1", browserSessionId: "session-1", captureId: "capture-1", digest: pin.content_digest, text, url: "https://source.test/", title: "Title", observedAt: "2026-12-24T09:59:00Z" };
const store = createMemoryStore();
const me = { tenant: "t", operator: "op-1" };
const readCapture = (config: Parameters<typeof read>[0], asked: PinnedSource, who = me) => read(config, asked, (writtenAt) => ownsCaptureKey(store, who, writtenAt));
let reply: () => Response = () => Response.json(good);
let asked: { path: string; key: string | null; body: unknown } | null = null;
let server: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
  await noteDeskOwner(store, me, new Date());
  server = Bun.serve({ port: 0, fetch: async (request) => { asked = { path: new URL(request.url).pathname, key: request.headers.get("authorization"), body: await request.json() }; return reply(); } });
});
afterAll(async () => { await server.stop(true); rmSync(root, { recursive: true, force: true }); });

test("one exact capture is read with the capture key, and only an exact answer is shown", async () => {
  const config = { url: `http://127.0.0.1:${server.port}`, key_path: join(root, "workbench.key") };
  writeFileSync(config.key_path, "wbs1.operator\n", { mode: 0o600 });
  expect(await readCapture(config, pin)).toEqual({ ok: false, reason: "not_connected" });
  expect(await readCapture(undefined, pin)).toEqual({ ok: false, reason: "not_connected" });
  expect(asked).toBeNull();
  writeFileSync(captureKeyPath(config), "wbc1.capture\n", { mode: 0o600 });
  expect(await readCapture(config, pin)).toEqual({ ok: true, source: { text, url: good.url, title: "Title", observed_at: good.observedAt } });
  expect(asked!).toEqual({ path: "/capture/read", key: "Bearer wbc1.capture", body: { runId: "run-1", browserSessionId: "session-1", captureId: "capture-1", digest: pin.content_digest } });

  for (const wrong of [{ text: "Other words." }, { captureId: "capture-2" }, { runId: "run-2" }, { browserSessionId: "s" }, { digest: contentDigest("x") }, { text: "Other words.", digest: contentDigest("Other words.") }]) {
    reply = () => Response.json({ ...good, ...wrong });
    expect(await readCapture(config, pin)).toEqual({ ok: false, reason: "mismatch" });
  }
  for (const [status, reason] of [[401, "not_allowed"], [404, "missing"], [500, "unreachable"]] as const) {
    reply = () => new Response("{}", { status });
    expect(await readCapture(config, pin)).toEqual({ ok: false, reason });
  }
  reply = () => Response.redirect("http://127.0.0.1:1/");
  expect(await readCapture(config, pin)).toEqual({ ok: false, reason: "unreachable" });
  if (process.platform !== "win32") {
    chmodSync(captureKeyPath(config), 0o644); // others can read it: not used
    expect(await readCapture(config, pin)).toEqual({ ok: false, reason: "not_connected" });
  }
});

test("a key written for another operator or tenant is not used, even one nobody used; a newly connected one is", async () => {
  reply = () => Response.json(good);
  const config = { url: `http://127.0.0.1:${server.port}`, key_path: join(root, "second", "workbench.key") };
  mkdirSync(join(root, "second"));
  writeFileSync(captureKeyPath(config), "wbc1.first\n", { mode: 0o600 });
  let later = Date.now() + 60_000;
  for (const who of [{ ...me, operator: "op-2" }, { ...me, tenant: "u" }, me]) {
    // The desk changes hands: the key that is there belonged to the one before.
    await noteDeskOwner(store, who, new Date(later));
    asked = null;
    expect(await readCapture(config, pin, who)).toEqual({ ok: false, reason: "not_connected" });
    expect(asked).toBeNull();
    utimesSync(captureKeyPath(config), later / 1000 + 5, later / 1000 + 5); // connected again
    expect(await readCapture(config, pin, who)).toMatchObject({ ok: true });
    // A restart by the same person changes nothing.
    await noteDeskOwner(store, who, new Date(later + 30_000));
    expect(await readCapture(config, pin, who)).toMatchObject({ ok: true });
    later += 60_000;
  }
});

test("the first start that records the owner trusts no older key when the store knows another operator", async () => {
  const written = 1_000;
  for (const [operators, trusted] of [[["op-1"], true], [["op-0", "op-1"], false]] as const) {
    const fresh = createMemoryStore();
    for (const operatorId of operators) await fresh.commit({ appends: [], records: [{ collection: "identity-operators", id: operatorId, expectedVersion: 0, value: { operatorId } }] });
    await noteDeskOwner(fresh, me, new Date(2_000));
    expect(await ownsCaptureKey(fresh, me, written)).toBe(trusted);
    expect(await ownsCaptureKey(fresh, me, 3_000)).toBe(true);
  }
});

test("the key goes out only encrypted, or without leaving this computer", () => {
  for (const url of ["http://127.0.0.1:3290", "http://localhost:3290", "http://[::1]:3290", "https://workbench.example"]) expect(keepsToItself(new URL(url))).toBe(true);
  for (const url of ["http://192.168.1.4:3290", "http://workbench.example", "http://127.0.0.1.example", "http://localhost.example"]) expect(keepsToItself(new URL(url))).toBe(false);
});

test("a source asked for before presenting began is not given after it", async () => {
  let presenting = false;
  const mayShow = async (): Promise<void> => { if (presenting) throw new Error("presenting"); };
  expect(await whileShown(mayShow, async () => "words")).toBe("words");
  await expect(whileShown(mayShow, async () => { presenting = true; return "words"; })).rejects.toThrow("presenting");
});
