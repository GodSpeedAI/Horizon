/**
 * The operator-only /workbench proxy (#141 S5, R4): the Horizon remote listener is the sole
 * remote ingress, and the Workbench itself listens only on loopback. An operator-role
 * passkey session reaches it here; the proxy strips the `/workbench` prefix, rewrites Host
 * to the loopback target, drops Origin and the Horizon cookie, and overwrites Authorization
 * server-side with the workshop key read at request time — a browser-presented boot token
 * never reaches the upstream. Device (phone) sessions never reach this module: the listener
 * refuses them `forbidden_workbench` before proxying.
 *
 * Websocket streams (`/terminal/stream`, `/browser/stream`) bridge through Bun's server
 * upgrade: the fetch handler upgrades only after the listener's operator check, and the
 * bridge opens a client websocket to the upstream carrying the same injected bearer,
 * queueing messages until it opens. (Spike, Bun 1.4.0, 2026-12-12: server upgrade plus a
 * Bun client WebSocket with headers bridges text in both directions; the headers option is
 * Bun-specific, which is fine — this listener is Bun-only.) Any other upgrade path is
 * refused closed rather than proxied.
 */
export interface WorkbenchProxyConfig {
  /** The loopback Workbench origin from the workshop config (`workshop.url`). */
  readonly target: string;
  /** Reads the workshop key now. Supplied by the application over `workshop.key_path`. */
  readonly readToken: () => string | null;
}

/** The slice of Bun's server the upgrade path needs, so tests can stand in for it. */
export interface WorkbenchUpgradeServer {
  upgrade(request: Request, options?: { readonly data?: unknown }): boolean;
}

/** The websocket paths a browser opens under the proxy; upgrades elsewhere are refused. */
export const WORKBENCH_STREAM_PATHS: readonly string[] = ["/terminal/stream", "/browser/stream"];

/** The path under the loopback target for a `/workbench` pathname, or null when not under it. */
export function stripWorkbenchPrefix(pathname: string): string | null {
  if (pathname === "/workbench") return "/";
  if (pathname.startsWith("/workbench/")) return pathname.slice("/workbench".length);
  return null;
}

function jsonRefusal(status: number, code: string, message: string): Response {
  return Response.json(
    { code, message },
    { status, headers: { "x-content-type-options": "nosniff", "cache-control": "no-store" } },
  );
}

function loopbackTargetOf(config: WorkbenchProxyConfig): URL | null {
  let target: URL;
  try {
    target = new URL(config.target);
  } catch {
    return null;
  }
  if (target.protocol !== "http:" && target.protocol !== "https:") return null;
  const hostname = target.hostname.replace(/^\[|\]$/g, "");
  if (hostname !== "127.0.0.1" && hostname !== "localhost" && hostname !== "::1") return null;
  return target;
}

export interface WorkbenchSocketData {
  readonly target: string;
  readonly token: string;
  readonly path: string;
  readonly search: string;
  /** The operator session that authorized this upgrade, when bound (#141 session-end close). */
  readonly sessionId?: string;
  /** That session's expiry (epoch ms); the bridge closes at expiry even with no traffic. */
  readonly sessionExpiresAt?: number;
  /** Re-checks the bound session; a false answer closes both sides instead of forwarding. */
  readonly sessionLive?: () => Promise<boolean>;
}

type Bytes = Uint8Array<ArrayBuffer>;

interface Bridge {
  upstream: WebSocket | null;
  readonly queue: (string | Bytes)[];
  closed: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  poll: ReturnType<typeof setInterval> | null;
}

const bridges = new WeakMap<object, Bridge>();

/** The slice of a Bun server websocket the bridge drives. */
export type WorkbenchSocketLike = {
  readonly data: WorkbenchSocketData;
  send(data: string | Bytes): unknown;
  close(code?: number, reason?: string): unknown;
};
type SocketLike = WorkbenchSocketLike;

function asBytesValue(message: Uint8Array): Bytes {
  const copy = new Uint8Array(message.length);
  copy.set(message);
  return copy;
}

function asBytes(message: string | Uint8Array | ArrayBuffer | Blob): Promise<string | Bytes> {
  if (typeof message === "string") return Promise.resolve(message);
  if (message instanceof Uint8Array) return Promise.resolve(asBytesValue(message));
  if (message instanceof ArrayBuffer) return Promise.resolve(new Uint8Array(message));
  return message.arrayBuffer().then((buffer) => new Uint8Array(buffer));
}

function closeBridge(socket: SocketLike, bridge: Bridge): void {
  if (bridge.closed) return;
  bridge.closed = true;
  if (bridge.timer !== null) clearTimeout(bridge.timer);
  if (bridge.poll !== null) clearInterval(bridge.poll);
  bridge.timer = null;
  bridge.poll = null;
  try {
    socket.close(1008, "session ended");
  } catch {
    // Already closed.
  }
  try {
    bridge.upstream?.close();
  } catch {
    // Already closed.
  }
}

/** Opens the upstream client websocket for an upgraded browser socket and bridges both ways. */
export function openWorkbenchSocket(socket: SocketLike): void {
  const bridge: Bridge = { upstream: null, queue: [], closed: false, timer: null, poll: null };
  bridges.set(socket, bridge);
  // Bind the stream to its authorizing session: close at expiry, and poll for revocation so
  // an existing connection cannot outlive the session that authorized it.
  if (socket.data.sessionExpiresAt !== undefined) {
    const wait = Math.min(Math.max(socket.data.sessionExpiresAt - Date.now(), 0), 2_147_483_647);
    bridge.timer = setTimeout(() => closeBridge(socket, bridge), wait);
    bridge.timer.unref?.();
  }
  if (socket.data.sessionLive !== undefined) {
    const isLive = socket.data.sessionLive;
    bridge.poll = setInterval(() => {
      void isLive()
        .catch(() => false)
        .then((live) => {
          if (!live) closeBridge(socket, bridge);
        });
    }, 5_000);
    bridge.poll.unref?.();
  }
  let upstream: WebSocket;
  try {
    // The headers option is Bun's client-websocket extension; it is what lets the injected
    // workshop bearer reach the upstream during the handshake.
    upstream = new WebSocket(`${socket.data.target}${socket.data.path}${socket.data.search}`, {
      headers: { authorization: `Bearer ${socket.data.token}` },
    } as unknown as string[]);
  } catch {
    closeBridge(socket, bridge);
    return;
  }
  bridge.upstream = upstream;
  upstream.onopen = () => {
    for (const queued of bridge.queue.splice(0)) upstream.send(queued);
  };
  upstream.onmessage = (event) => {
    void asBytes(event.data as string | Uint8Array | ArrayBuffer | Blob).then((data) => {
      try {
        socket.send(data);
      } catch {
        // The browser side closed underneath us; the close handler tears the bridge down.
      }
    });
  };
  const tearDown = (): void => closeBridge(socket, bridge);
  upstream.onerror = tearDown;
  upstream.onclose = tearDown;
}

/** Forwards one browser message upstream, queueing it until the upstream socket opens. */
export function workbenchSocketMessage(socket: SocketLike, message: string | Uint8Array): void {
  const bridge = bridges.get(socket);
  if (bridge === undefined || bridge.upstream === null || bridge.closed) return;
  const data: string | Bytes = typeof message === "string" ? message : asBytesValue(message);
  const forward = (): void => {
    if (bridge.closed || bridge.upstream === null) return;
    if (bridge.upstream.readyState === WebSocket.OPEN) bridge.upstream.send(data);
    else bridge.queue.push(data);
  };
  // A stream bound to a session forwards only while that session is still live: revocation
  // or expiry closes both sides instead of delivering this message.
  if (socket.data.sessionLive !== undefined) {
    const isLive = socket.data.sessionLive;
    void isLive()
      .catch(() => false)
      .then((live) => {
        if (!live) closeBridge(socket, bridge);
        else forward();
      });
    return;
  }
  forward();
}

/** Closes the upstream side when the browser socket closes. */
export function closeWorkbenchSocket(socket: SocketLike): void {
  const bridge = bridges.get(socket);
  bridges.delete(socket);
  if (bridge !== undefined) closeBridge(socket, bridge);
}

/**
 * Proxies one HTTP request (or websocket upgrade) to the loopback Workbench. The workshop
 * token is read fresh on every call and a missing token refuses closed with nothing sent
 * upstream, as does a target that is not loopback.
 */
export async function proxyWorkbenchRequest(
  request: Request,
  config: WorkbenchProxyConfig,
  server?: WorkbenchUpgradeServer,
  sessionBinding?: { readonly sessionId: string; readonly expiresAt: number; readonly isLive: () => Promise<boolean> },
): Promise<Response> {
  const url = new URL(request.url);
  const stripped = stripWorkbenchPrefix(url.pathname);
  if (stripped === null) return jsonRefusal(404, "not_found", "REMOTE: no such route");
  const target = loopbackTargetOf(config);
  if (target === null) return jsonRefusal(502, "workbench_not_loopback", "REMOTE: the workshop target is not a loopback address, so nothing was proxied.");
  const token = config.readToken();
  if (token === null || token === "") return jsonRefusal(502, "workbench_unavailable", "REMOTE: the workshop key is not available on this desktop, so nothing was proxied.");

  if ((request.headers.get("upgrade") ?? "").toLowerCase() === "websocket") {
    if (!WORKBENCH_STREAM_PATHS.includes(stripped)) {
      return jsonRefusal(426, "workbench_upgrade_unsupported", "REMOTE: only the terminal and browser streams upgrade under /workbench. Nothing was proxied.");
    }
    if (server === undefined) {
      return jsonRefusal(426, "workbench_upgrade_unavailable", "REMOTE: websocket proxying needs the Bun server upgrade path, and this request did not arrive through it. Nothing was proxied.");
    }
    const wsTarget = `${target.protocol === "https:" ? "wss:" : "ws:"}//${target.host}`;
    const data: WorkbenchSocketData = {
      target: wsTarget,
      token,
      path: stripped,
      search: url.search,
      ...(sessionBinding === undefined
        ? {}
        : { sessionId: sessionBinding.sessionId, sessionExpiresAt: sessionBinding.expiresAt, sessionLive: sessionBinding.isLive }),
    };
    if (!server.upgrade(request, { data })) {
      return jsonRefusal(426, "workbench_upgrade_refused", "REMOTE: the websocket upgrade was refused. Nothing was proxied.");
    }
    // Bun's contract: a fetch handler that upgraded returns nothing.
    return undefined as unknown as Response;
  }

  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.set("host", target.host);
  headers.delete("origin");
  headers.delete("authorization");
  headers.set("authorization", `Bearer ${token}`);
  headers.delete("cookie");
  headers.delete("content-length");
  headers.delete("connection");
  const basePath = target.pathname === "/" ? "" : target.pathname.replace(/\/+$/, "");
  const upstreamUrl = `${target.origin}${basePath}${stripped}${url.search}`;
  let upstream: Response;
  try {
    upstream = await fetch(upstreamUrl, {
      method: request.method,
      headers,
      body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
      redirect: "manual",
    } as RequestInit);
  } catch {
    return jsonRefusal(502, "workbench_unreachable", "REMOTE: the workshop did not answer, so nothing was proxied. The work may not have been handed over; try again.");
  }
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: upstream.headers });
}
