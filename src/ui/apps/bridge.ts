/**
 * The host side of the postMessage bridge between Horizon and one sandboxed app mount (#146).
 *
 * Every inbound message must pass, in order: not disposed, source is exactly this mount's iframe window, origin is
 * "null" (a sandboxed frame without allow-same-origin), size within cap, strict schema, and the per-mount nonce.
 * A message that fails any step is dropped silently: no reply, no side effect, no error to the app.
 * Outbound: read-only sanitized snapshots, and an acknowledgement that a proposal is waiting for a person.
 * Replies use target "*" because a null origin cannot be named; the target is the one iframe window object, so it
 * is not broadcast.
 */
import { z } from "zod";
import { ProposalQueue, type AppProposal } from "./proposals.ts";

export type { AppProposal } from "./proposals.ts";

export const BRIDGE_MAX_BYTES = 16 * 1024;
const MAX_DEPTH = 8;
const MAX_ARRAY = 200;
const MAX_KEYS = 100;
const MAX_STRING = 4096;

const SECRET_KEY = /token|cookie|secret|authorization|passw|credential|api[_-]?key|session|bearer|private[_-]?key|csrf/i;
const SECRET_VALUE = /(bearer\s+[a-z0-9._~+/=-]{8,}|authorization\s*:|gh[pousr]_[a-z0-9]{20,}|sk-[a-z0-9]{16,}|eyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.)/i;

export function newNonce(): string {
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** A frozen, depth/size-capped JSON copy with secret-looking keys and token-looking strings removed. Never throws. */
export function sanitizeSnapshot(input: unknown): unknown {
  const seen = new WeakSet<object>();
  const walk = (v: unknown, depth: number): unknown => {
    if (v === null) return null;
    switch (typeof v) {
      case "string":
        if (SECRET_VALUE.test(v)) return "[redacted]";
        return v.length > MAX_STRING ? `${v.slice(0, MAX_STRING)}…` : v;
      case "number":
        return Number.isFinite(v) ? v : undefined;
      case "boolean":
        return v;
      case "object": {
        if (depth >= MAX_DEPTH || seen.has(v)) return undefined;
        seen.add(v);
        if (Array.isArray(v)) {
          return Object.freeze(v.slice(0, MAX_ARRAY).map((x) => walk(x, depth + 1)).filter((x) => x !== undefined));
        }
        const proto = Object.getPrototypeOf(v);
        if (proto !== Object.prototype && proto !== null) return undefined;
        const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
        let n = 0;
        for (const k of Object.keys(v)) {
          if (k === "__proto__" || k === "constructor" || k === "prototype" || SECRET_KEY.test(k)) continue;
          if (n >= MAX_KEYS) break;
          let child: unknown;
          try {
            child = walk((v as Record<string, unknown>)[k], depth + 1);
          } catch {
            continue;
          }
          if (child === undefined) continue;
          out[k] = child;
          n += 1;
        }
        // Plain object with a normal prototype so equality and JSON behave; frozen.
        return Object.freeze({ ...out });
      }
      default:
        return undefined;
    }
  };
  try {
    return walk(input, 0) ?? Object.freeze({});
  } catch {
    return Object.freeze({});
  }
}

const nonceField = z.string().regex(/^[0-9a-f]{8,128}$/);
const json = (v: unknown, depth = 0): boolean =>
  v === null || typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)) ||
  (depth < MAX_DEPTH && Array.isArray(v) && v.every((x) => json(x, depth + 1))) ||
  (depth < MAX_DEPTH && typeof v === "object" && v !== null && Object.getPrototypeOf(v) === Object.prototype && Object.values(v).every((x) => json(x, depth + 1)));
const params = z.custom<Record<string, unknown>>((v) => typeof v === "object" && v !== null && !Array.isArray(v) && json(v));

const hello = z.strictObject({ v: z.literal(1), nonce: nonceField, type: z.literal("hello") });
const requestSnapshot = z.strictObject({ v: z.literal(1), nonce: nonceField, type: z.literal("requestSnapshot") });
const proposeAction = z.strictObject({
  v: z.literal(1),
  nonce: nonceField,
  type: z.literal("proposeAction"),
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  action: z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){0,5}$/).max(96),
  params,
  rationale: z.string().max(500).optional(),
});
const inbound = z.discriminatedUnion("type", [hello, requestSnapshot, proposeAction]);

export interface FrameLike {
  postMessage(message: unknown, targetOrigin: string): void;
}
export interface BridgeEvent {
  readonly data: unknown;
  readonly source: unknown;
  readonly origin: string;
}
export type BridgeResult = { readonly status: "ok" } | { readonly status: "dropped"; readonly reason: string };

export interface BridgeOptions {
  readonly frame: FrameLike;
  readonly nonce: string;
  readonly appId: string;
  readonly mountId: string;
  readonly getSnapshot: () => unknown;
  readonly queue: ProposalQueue;
  readonly now?: () => Date;
}

function sameNonce(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export function createBridge(o: BridgeOptions) {
  let disposed = false;
  const drop = (reason: string): BridgeResult => ({ status: "dropped", reason });
  const snapshot = (): void => {
    o.frame.postMessage({ v: 1, nonce: o.nonce, type: "snapshot", snapshot: sanitizeSnapshot(o.getSnapshot()) }, "*");
  };
  return {
    handle(e: BridgeEvent): BridgeResult {
      try {
        if (disposed) return drop("disposed");
        if (e.source !== o.frame || e.source === null || e.source === undefined) return drop("source");
        if (e.origin !== "null") return drop("origin");
        let size: number;
        try {
          size = JSON.stringify(e.data)?.length ?? Number.POSITIVE_INFINITY;
        } catch {
          return drop("unserializable");
        }
        if (size > BRIDGE_MAX_BYTES) return drop("size");
        const parsed = inbound.safeParse(e.data);
        if (!parsed.success) return drop("schema");
        const m = parsed.data;
        if (!sameNonce(m.nonce, o.nonce)) return drop("nonce");
        if (m.type === "hello" || m.type === "requestSnapshot") {
          snapshot();
          return { status: "ok" };
        }
        const proposal: AppProposal = {
          proposal_id: `${o.mountId}:${m.id}`,
          app_id: o.appId,
          mount_id: o.mountId,
          action: m.action,
          // A deep copy: later changes by the app cannot alter a queued proposal.
          params: JSON.parse(JSON.stringify(m.params)) as Record<string, unknown>,
          rationale: m.rationale ?? null,
          requested_at: (o.now?.() ?? new Date()).toISOString(),
          status: "pending",
        };
        if (!o.queue.add(proposal)) return drop("queue");
        o.frame.postMessage({ v: 1, nonce: o.nonce, type: "proposalQueued", id: m.id, status: "awaiting_decision" }, "*");
        return { status: "ok" };
      } catch {
        return drop("error");
      }
    },
    dispose(): void {
      disposed = true;
    },
  };
}
