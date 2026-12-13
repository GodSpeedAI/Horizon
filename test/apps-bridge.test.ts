import { describe, expect, test } from "bun:test";
import { BRIDGE_MAX_BYTES, createBridge, newNonce, sanitizeSnapshot, type AppProposal } from "../src/ui/apps/bridge.ts";
import { ProposalQueue } from "../src/ui/apps/proposals.ts";

const NONCE = "00112233445566778899aabbccddeeff";
function rig(over: { nonce?: string } = {}) {
  const posted: { message: unknown; target: string }[] = [];
  const frame = { postMessage: (message: unknown, target: string) => posted.push({ message, target }) };
  const other = { postMessage: () => undefined };
  const queue = new ProposalQueue();
  const bridge = createBridge({
    frame,
    nonce: over.nonce ?? NONCE,
    appId: "app-1",
    mountId: "m1",
    getSnapshot: () => ({ today: "2026-12-12", note: "hello", token: "SECRET", nested: { cookie: "c=1", ok: 1 } }),
    queue,
  });
  const send = (data: unknown, source: unknown = frame, origin = "null") => bridge.handle({ data, source, origin });
  const sendRaw = (data: unknown, source: unknown, origin = "null") => bridge.handle({ data, source, origin });
  return { bridge, send, sendRaw, frame, other, queue, posted };
}
const propose = (over: Record<string, unknown> = {}) => ({ v: 1, nonce: NONCE, type: "proposeAction", id: "p1", action: "case.open", params: { title: "x" }, ...over });

describe("postMessage bridge (#146 AC3)", () => {
  test("nonce is 128-bit hex and fresh each call", () => {
    expect(newNonce()).toMatch(/^[0-9a-f]{32}$/);
    expect(newNonce()).not.toBe(newNonce());
  });
  test("a valid hello is answered with a sanitized snapshot to the frame only", () => {
    const { send, posted } = rig();
    expect(send({ v: 1, nonce: NONCE, type: "hello" }).status).toBe("ok");
    expect(posted).toHaveLength(1);
    const m = posted[0]!.message as { type: string; nonce: string; snapshot: Record<string, unknown> };
    expect(m.type).toBe("snapshot");
    expect(m.nonce).toBe(NONCE);
    expect(m.snapshot.today).toBe("2026-12-12");
    expect(JSON.stringify(m)).not.toMatch(/SECRET|c=1/);
  });
  test("wrong nonce is dropped, with no reply", () => {
    const { send, posted, queue } = rig();
    expect(send({ ...propose(), nonce: "ff".repeat(16) }).status).toBe("dropped");
    expect(send({ v: 1, nonce: "", type: "hello" }).status).toBe("dropped");
    expect(send({ v: 1, type: "hello" }).status).toBe("dropped");
    expect(posted).toHaveLength(0);
    expect(queue.pending()).toHaveLength(0);
  });
  test("wrong source is dropped even with the right nonce", () => {
    const { sendRaw, other, queue } = rig();
    expect(sendRaw(propose(), other).status).toBe("dropped");
    expect(sendRaw(propose(), null).status).toBe("dropped");
    expect(sendRaw(propose(), undefined).status).toBe("dropped");
    expect(queue.pending()).toHaveLength(0);
  });
  test("wrong origin is dropped (a null-origin frame reports 'null' only)", () => {
    const r = rig();
    for (const origin of ["https://horizon.example", "http://localhost:3000", "", "NULL"]) {
      expect(r.send(propose(), r.frame, origin).status).toBe("dropped");
    }
    expect(r.queue.pending()).toHaveLength(0);
  });
  test("schema violations are dropped", () => {
    const { send, queue } = rig();
    const bad: unknown[] = [
      null, "str", 5, [], {},
      { v: 2, nonce: NONCE, type: "hello" },
      { v: 1, nonce: NONCE, type: "exec" },
      propose({ extra: 1 }),
      propose({ action: "" }),
      propose({ action: "Has Space" }),
      propose({ action: "x".repeat(200) }),
      propose({ id: "" }),
      propose({ params: "str" }),
      propose({ params: [1] }),
      propose({ params: { f: () => 1 } }),
      propose({ rationale: 5 }),
      propose({ rationale: "r".repeat(1000) }),
    ];
    for (const m of bad) expect(send(m).status).toBe("dropped");
    expect(queue.pending()).toHaveLength(0);
  });
  test("oversized messages are dropped", () => {
    const { send, queue } = rig();
    const big = propose({ params: { blob: "x".repeat(BRIDGE_MAX_BYTES + 1) } });
    expect(send(big).status).toBe("dropped");
    expect(queue.pending()).toHaveLength(0);
  });
  test("a cyclic or getter-throwing message is dropped, never thrown", () => {
    const { send } = rig();
    const cyc: Record<string, unknown> = { v: 1, nonce: NONCE, type: "proposeAction", id: "p", action: "a.b", params: {} };
    (cyc.params as Record<string, unknown>).self = cyc;
    expect(send(cyc).status).toBe("dropped");
    const evil = { v: 1, nonce: NONCE, type: "hello", get boom(): never { throw new Error("x"); } };
    expect(send(evil).status).toBe("dropped");
  });
  test("proposeAction only enqueues for Decide; it calls no executor and returns no result", () => {
    const { send, queue, posted } = rig();
    expect(send(propose()).status).toBe("ok");
    const [p] = queue.pending();
    expect(p).toMatchObject({ app_id: "app-1", action: "case.open", params: { title: "x" }, status: "pending" });
    expect(Object.isFrozen(p)).toBe(true);
    const ack = posted.at(-1)!.message as { type: string; status: string };
    expect(ack).toMatchObject({ type: "proposalQueued", status: "awaiting_decision" });
  });
  test("duplicate proposal ids from one mount are dropped; the queue is bounded", () => {
    const { send, queue } = rig();
    expect(send(propose()).status).toBe("ok");
    expect(send(propose()).status).toBe("dropped");
    for (let i = 0; i < 40; i++) send(propose({ id: `q${i}` }));
    expect(queue.pending().length).toBeLessThanOrEqual(queue.max);
  });
  test("proposals are copies: mutating the sent object afterwards does not change the queue", () => {
    const { send, queue } = rig();
    const msg = propose({ params: { a: { b: 1 } } });
    send(msg);
    ((msg.params as { a: { b: number } }).a).b = 99;
    expect((queue.pending()[0] as AppProposal).params).toEqual({ a: { b: 1 } });
  });
  test("a disposed bridge drops everything", () => {
    const { send, bridge, queue } = rig();
    bridge.dispose();
    expect(send(propose()).status).toBe("dropped");
    expect(queue.pending()).toHaveLength(0);
  });
  test("posts to the frame use target '*' only because the null origin cannot be named, and only to that frame", () => {
    const { send, posted } = rig();
    send({ v: 1, nonce: NONCE, type: "hello" });
    expect(posted.every((p) => p.target === "*")).toBe(true);
  });
});

describe("sanitized read-only snapshots", () => {
  test("frozen deep copy; token, cookie, secret-like keys removed at any depth", () => {
    const src = { a: 1, accessToken: "t", nested: { Cookie: "x", set_cookie: "y", api_key: "k", password: "p", authorization: "Bearer z", session_id: "s", keep: [1, { secret: "s", ok: true }] } };
    const out = sanitizeSnapshot(src) as Record<string, any>;
    expect(out).toEqual({ a: 1, nested: { keep: [1, { ok: true }] } });
    expect(Object.isFrozen(out)).toBe(true);
    expect(Object.isFrozen(out.nested)).toBe(true);
    expect(Object.isFrozen(out.nested.keep)).toBe(true);
    src.nested.keep.push(7 as never);
    expect(out.nested.keep).toHaveLength(2);
    expect(() => { (out as Record<string, unknown>).a = 2; }).toThrow();
  });
  test("bearer-token-looking string values are redacted, and non-JSON values are dropped", () => {
    const out = sanitizeSnapshot({ h: "Authorization: Bearer abc.def.ghi", f: () => 1, u: undefined, s: Symbol("x"), d: new Date(0), n: Number.NaN, ok: "fine" }) as Record<string, unknown>;
    expect(JSON.stringify(out)).not.toContain("abc.def.ghi");
    expect(out.f).toBeUndefined();
    expect(out.s).toBeUndefined();
    expect(out.ok).toBe("fine");
  });
  test("depth, array and string caps fail closed", () => {
    let deep: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < 30; i++) deep = { n: deep };
    expect(JSON.stringify(sanitizeSnapshot(deep)).length).toBeLessThan(400);
    const arr = sanitizeSnapshot({ a: Array.from({ length: 5000 }, (_, i) => i) }) as { a: unknown[] };
    expect(arr.a.length).toBeLessThanOrEqual(200);
    expect(((sanitizeSnapshot({ s: "x".repeat(100000) }) as { s: string }).s.length)).toBeLessThanOrEqual(4096 + 1);
  });
  test("cycles do not hang or throw", () => {
    const a: Record<string, unknown> = { x: 1 };
    a.self = a;
    expect(() => sanitizeSnapshot(a)).not.toThrow();
  });
  test("__proto__ keys do not pollute", () => {
    const out = sanitizeSnapshot(JSON.parse('{"__proto__":{"polluted":true},"ok":1}')) as Record<string, unknown>;
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.keys(out)).toEqual(["ok"]);
  });
});
