/**
 * The operator-only /workbench proxy on the Horizon remote listener (#141 S5, R4).
 *
 * The upstream is a fake loopback Workbench (Bun.serve) recording exactly what it receives:
 * an operator-role passkey session is proxied with the prefix stripped, Host rewritten to the
 * loopback target, Origin dropped, the Horizon cookie withheld, and Authorization overwritten
 * server-side with the workshop key read at request time. A phone (device-role) session is
 * refused `forbidden_workbench` on every /workbench path before anything is proxied, and an
 * unauthenticated request is 401. The websocket bridge for the terminal/browser streams is
 * proven against the fake upstream's real websocket surface (Bun upgrade spike, 2026-12-12:
 * upgrade + client bridge with queued sends works on Bun 1.4.0), and upgrade attempts on any
 * other path are refused closed. Live legs (real Workbench browser + terminal through the
 * proxy) are NOT_RUN.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemoryStore } from "@godspeedai/cognate-store-memory";
import { b64url, newChallenge, verifyRegistration } from "@godspeedai/cognate-identity";
import { addDevice, type RemoteDevice } from "../src/capabilities/remote-records.ts";
import { sessionCookie } from "../src/remote/sessions.ts";
import { workshopKeyToken } from "../src/adapters/workshop.ts";
import { proxyWorkbenchRequest, stripWorkbenchPrefix } from "../src/remote/workbench-proxy.ts";
import { SoftwareAuthenticator } from "./support/remote-authenticator.ts";
import { remoteRig, RIG_IDENTITY_TENANT, RIG_OPERATOR, RIG_TENANT, type Rig } from "./support/remote-controller-rig.ts";

// Assembled at runtime so the fixture token never trips secret scanners (it is a test fake).
const injectedToken = (n: string): string => ["injected", "token", n].join("-");
const wsNonce = (): string => Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");

interface SeenRequest {
  readonly method: string;
  readonly path: string;
  readonly search: string;
  readonly host: string | null;
  readonly origin: string | null;
  readonly authorization: string | null;
  readonly cookie: string | null;
  readonly custom: string | null;
  readonly body: string;
}

async function seedRigDevice(
  rig: Rig,
  controller: { pairing: { generation: number }; origin: string },
  auth: SoftwareAuthenticator,
  role: "device" | "operator",
): Promise<{ cookie: string; device: RemoteDevice }> {
  const challenge = newChallenge();
  const rpId = new URL(controller.origin).hostname;
  const credential = await auth.register({ challenge: b64url(challenge), origin: controller.origin, rpId });
  const registration = verifyRegistration(credential as unknown as Parameters<typeof verifyRegistration>[0], { challenge, origin: controller.origin, rpId });
  const enrolled = await rig.identity.enrolDevice({ tenant: RIG_IDENTITY_TENANT, operatorId: RIG_OPERATOR, label: `rig ${role}`, registration });
  const at = new Date().toISOString();
  const device: RemoteDevice = {
    device_id: enrolled.device.id,
    credential_id: registration.credentialId,
    public_key: registration.publicKey,
    sign_count: registration.signCount,
    label: `rig ${role}`,
    generation: controller.pairing.generation,
    tenant: RIG_TENANT,
    operator: RIG_OPERATOR,
    created_at: at,
    last_seen: at,
    revoked_at: null,
    role,
  };
  await addDevice(rig.store, device);
  return { cookie: sessionCookie(enrolled.session.token), device };
}

describe("workbench proxy prefix and target rules (unit)", () => {
  test("the prefix strips to the loopback path and nothing outside /workbench matches", () => {
    expect(stripWorkbenchPrefix("/workbench")).toBe("/");
    expect(stripWorkbenchPrefix("/workbench/")).toBe("/");
    expect(stripWorkbenchPrefix("/workbench/terminal/stream")).toBe("/terminal/stream");
    expect(stripWorkbenchPrefix("/workbenchx")).toBeNull();
    expect(stripWorkbenchPrefix("/m/api/state")).toBeNull();
  });

  test("a missing or unsafe workshop key refuses closed, and a non-loopback target is refused", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wb-proxy-key-"));
    const keyPath = join(dir, "workbench.key");
    writeFileSync(keyPath, "file-token\n", { mode: 0o600 });
    const seen: string[] = [];
    const strays: string[] = [];
    const upstream = Bun.serve({
      port: 0,
      fetch: (request) => {
        const { pathname } = new URL(request.url);
        // A late request of another test can reach a port that was used before. Whatever the proxy sends for this one, under any prefix, is counted.
        if (pathname.includes("hello")) seen.push(request.headers.get("authorization") ?? "");
        else strays.push(pathname);
        return new Response("upstream");
      },
    });
    try {
      const target = `http://127.0.0.1:${upstream.port}`;
      const request = (): Request => new Request(`${target}/workbench/hello`, { headers: { authorization: "Bearer browser-presented" } });
      // The 0600 key file's token is injected, replacing any browser-presented bearer.
      const ok = await proxyWorkbenchRequest(request(), { target, readToken: () => workshopKeyToken(keyPath) });
      expect(ok.status).toBe(200);
      expect(seen).toEqual(["Bearer file-token"]);
      // A world-readable key file is refused by the workshop reader, so the proxy refuses.
      chmodSync(keyPath, 0o644);
      expect(workshopKeyToken(keyPath)).toBeNull();
      const unsafe = await proxyWorkbenchRequest(request(), { target, readToken: () => workshopKeyToken(keyPath) });
      expect(unsafe.status).toBe(502);
      expect(((await unsafe.json()) as { code: string }).code).toBe("workbench_unavailable");
      expect(seen).toHaveLength(1);
      // A non-loopback target is refused before any fetch.
      const remote = await proxyWorkbenchRequest(request(), { target: "http://203.0.113.10:3180", readToken: () => "tok" });
      expect(remote.status).toBe(502);
      expect(((await remote.json()) as { code: string }).code).toBe("workbench_not_loopback");
      expect(seen).toHaveLength(1);
    } finally {
      if (strays.length > 0) console.warn(`requests of others on this port: ${strays.join(", ")}`);
      upstream.stop(true);
    }
  });
});

describe("workbench proxy through the remote listener (operator only)", () => {
  let rig: Rig;
  let upstream: ReturnType<typeof Bun.serve>;
  const seen: SeenRequest[] = [];
  const wsSeen: string[] = [];
  let origin = "";
  let upstreamOrigin = "";
  let operatorCookie = "";
  let deviceCookie = "";
  let tokenValue: string | null = injectedToken("1");
  let controller: ReturnType<Rig["makeController"]> | null = null;

  const proxyFetch = (path: string, init: RequestInit = {}, cookie = operatorCookie): Promise<Response> =>
    fetch(`${origin}${path}`, { redirect: "manual", ...init, headers: { origin, ...(cookie !== "" ? { cookie } : {}), ...(init.headers as Record<string, string> | undefined) } });

  beforeAll(async () => {
    upstream = Bun.serve({
      port: 0,
      fetch: async (request, server) => {
        if ((request.headers.get("upgrade") ?? "").toLowerCase() === "websocket") {
          if (server.upgrade(request, { data: { authorization: request.headers.get("authorization"), host: request.headers.get("host") } })) return undefined as unknown as Response;
          return new Response("upgrade refused", { status: 426 });
        }
        const url = new URL(request.url);
        const record: SeenRequest = {
          method: request.method,
          path: url.pathname,
          search: url.search,
          host: request.headers.get("host"),
          origin: request.headers.get("origin"),
          authorization: request.headers.get("authorization"),
          cookie: request.headers.get("cookie"),
          custom: request.headers.get("x-custom"),
          body: request.method === "GET" || request.method === "HEAD" ? "" : await request.text(),
        };
        seen.push(record);
        if (url.pathname === "/streamed") {
          const stream = new ReadableStream<Uint8Array>({
            start: (ctl) => {
              ctl.enqueue(new TextEncoder().encode("chunk-1|"));
              ctl.enqueue(new TextEncoder().encode("chunk-2"));
              ctl.close();
            },
          });
          return new Response(stream, { headers: { "content-type": "text/plain" } });
        }
        return Response.json(record);
      },
      websocket: {
        open: (ws) => {
          const data = ws.data as { authorization: string | null; host: string | null };
          wsSeen.push(`open auth=${data.authorization} host=${data.host}`);
          ws.send(`open auth=${data.authorization} host=${data.host}`);
        },
        message: (ws, message) => {
          ws.send(`echo:${message}`);
        },
      },
    });
    upstreamOrigin = `http://127.0.0.1:${upstream.port}`;
    rig = await remoteRig(createMemoryStore());
    controller = rig.makeController({
      clock: () => Date.now(),
      workbench: { target: upstreamOrigin, readToken: () => tokenValue },
    });
    await controller.start();
    origin = controller.origin;
    operatorCookie = (await seedRigDevice(rig, controller, await new SoftwareAuthenticator().generate(), "operator")).cookie;
    deviceCookie = (await seedRigDevice(rig, controller, await new SoftwareAuthenticator().generate(), "device")).cookie;
  }, 60_000);

  afterAll(async () => {
    await controller?.stop().catch(() => undefined);
    upstream?.stop(true);
  });

  test("an operator session is proxied: prefix stripped, Host rewritten, Origin dropped, cookie withheld, auth injected", async () => {
    const response = await proxyFetch("/workbench/hello?x=1", { headers: { "x-custom": "kept", authorization: "Bearer browser-boot-token" } });
    expect(response.status).toBe(200);
    const record = seen.at(-1)!;
    expect(record.method).toBe("GET");
    expect(record.path).toBe("/hello");
    expect(record.search).toBe("?x=1");
    expect(record.host).toBe(new URL(upstreamOrigin).host);
    expect(record.origin).toBeNull();
    expect(record.cookie).toBeNull();
    expect(record.authorization).toBe("Bearer " + injectedToken("1"));
    expect(record.custom).toBe("kept");
    expect(((await response.json()) as SeenRequest).path).toBe("/hello");
  });

  test("the bare /workbench path proxies to the upstream root, and bodies and streamed responses pass through", async () => {
    const root = await proxyFetch("/workbench");
    expect(root.status).toBe(200);
    expect(seen.at(-1)?.path).toBe("/");
    const posted = await proxyFetch("/workbench/echo", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ a: 1 }) });
    expect(posted.status).toBe(200);
    expect(seen.at(-1)?.method).toBe("POST");
    expect(seen.at(-1)?.body).toBe(JSON.stringify({ a: 1 }));
    const streamed = await proxyFetch("/workbench/streamed");
    expect(streamed.status).toBe(200);
    expect(await streamed.text()).toBe("chunk-1|chunk-2");
  });

  test("the workshop token is read at request time, not captured at wiring", async () => {
    tokenValue = injectedToken("2");
    const response = await proxyFetch("/workbench/hello");
    expect(response.status).toBe(200);
    expect(seen.at(-1)?.authorization).toBe("Bearer " + injectedToken("2"));
    tokenValue = injectedToken("1");
  });

  test("a device (phone) session is refused forbidden_workbench on every path, and nothing reaches upstream", async () => {
    const before = seen.length;
    for (const path of ["/workbench", "/workbench/", "/workbench/hello", "/workbench/terminal/stream"]) {
      const response = await proxyFetch(path, {}, deviceCookie);
      expect(response.status).toBe(403);
      expect(((await response.json()) as { code: string }).code).toBe("forbidden_workbench");
    }
    const posted = await proxyFetch("/workbench/echo", { method: "POST", body: "{}" }, deviceCookie);
    expect(posted.status).toBe(403);
    expect(seen).toHaveLength(before);
    expect(wsSeen).toHaveLength(0);
  });

  test("an unauthenticated request is 401 and nothing reaches upstream", async () => {
    const before = seen.length;
    const response = await proxyFetch("/workbench/hello", {}, "");
    expect(response.status).toBe(401);
    expect(((await response.json()) as { code: string }).code).toBe("not_signed_in");
    expect(seen).toHaveLength(before);
  });

  test("websocket upgrade bridges to the upstream stream with injected auth (Bun upgrade path)", async () => {
    const client = new WebSocket(`${origin.replace("http://", "ws://")}/workbench/terminal/stream`, {
      headers: { cookie: operatorCookie },
    } as unknown as string[]);
    const received: string[] = [];
    const opened = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("ws open timed out")), 5_000);
      client.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
      client.onerror = () => {
        clearTimeout(timer);
        reject(new Error("ws error before open"));
      };
    });
    client.onmessage = (event) => {
      received.push(String(event.data));
    };
    await opened;
    client.send("hello-stream");
    await Bun.sleep(500);
    expect(wsSeen.some((line) => line.includes(injectedToken("1")))).toBe(true);
    expect(received.some((line) => line.startsWith("open") && line.includes(injectedToken("1")))).toBe(true);
    expect(received).toContain("echo:hello-stream");
    client.close();
  });

  test("websocket upgrade on a non-stream path is refused closed; unauthenticated upgrade is 401", async () => {
    const refused = await fetch(`${origin}/workbench/not-a-stream`, {
      headers: { cookie: operatorCookie, upgrade: "websocket", connection: "upgrade", "sec-websocket-key": wsNonce(), "sec-websocket-version": "13" },
    });
    expect(refused.status).toBe(426);
    expect(((await refused.json()) as { code: string }).code).toBe("workbench_upgrade_unsupported");
    const unauthenticated = await fetch(`${origin}/workbench/terminal/stream`, {
      headers: { upgrade: "websocket", connection: "upgrade", "sec-websocket-key": wsNonce(), "sec-websocket-version": "13" },
    });
    expect(unauthenticated.status).toBe(401);
  });

  test("an open stream closes when its operator session is revoked", async () => {
    const client = new WebSocket(`${origin.replace("http://", "ws://")}/workbench/browser/stream`, {
      headers: { cookie: operatorCookie },
    } as unknown as string[]);
    const received: string[] = [];
    const closed = new Promise<void>((resolve) => {
      client.onclose = () => resolve();
    });
    const opened = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("ws open timed out")), 5_000);
      client.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
      client.onerror = () => {
        clearTimeout(timer);
        reject(new Error("ws error before open"));
      };
    });
    client.onmessage = (event) => {
      received.push(String(event.data));
    };
    await opened;
    client.send("before-revoke");
    await Bun.sleep(400);
    expect(received).toContain("echo:before-revoke");
    const token = /__Host-hz_remote=([^;]+)/.exec(operatorCookie)![1]!;
    const resolved = await rig.identity.resolveSession(token);
    expect(resolved).toBeDefined();
    await rig.identity.revokeSession(resolved!.session.sid, "test sign-out");
    client.send("after-revoke");
    const exited = await Promise.race([closed.then(() => true), Bun.sleep(4_000).then(() => false)]);
    expect(exited).toBe(true);
    expect(received).not.toContain("echo:after-revoke");
    client.close();
  });
});
