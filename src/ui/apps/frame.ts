/**
 * Installed generated apps and the frame route's response (#146). The desk serves each mounted static-html app from
 * its own URL so the app document carries its OWN response CSP; a srcdoc frame would inherit the desk page's CSP
 * (script-src 'self') and its inline scripts could not run.
 *
 * The response sets no cookie and reads none. The desk's pairing gate runs before this (it is a paired read), and the
 * framed document is null-origin, so it cannot read the desk's cookies, storage or tokens.
 */
import { validateAppBundle, type AppDescriptor } from "./descriptor.ts";
import { buildAppCsp, buildFrameDocument } from "./sandbox.ts";

export interface FrameReply {
  readonly status: 200 | 404;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

const NOT_FOUND: FrameReply = { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" }, body: "Not found" };
const NONCE = /^[0-9a-f]{8,128}$/;
const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

export class AppFrameStore {
  private readonly apps = new Map<string, { readonly descriptor: AppDescriptor; readonly html: string; readonly granted: readonly string[] }>();

  /** Installs one validated static-html app. `granted` is the operator's install-time network allowlist. Throws on an invalid bundle. */
  install(raw: unknown, html: string, granted: readonly string[] = []): AppDescriptor {
    const v = validateAppBundle(raw);
    if (!v.ok) throw new Error(`app bundle refused: ${v.reasons.join("; ")}`);
    if (v.descriptor.kind !== "static-html") throw new Error("only static-html apps are framed");
    this.apps.set(v.descriptor.id, { descriptor: v.descriptor, html, granted: [...granted] });
    return v.descriptor;
  }

  /** The frame for one mount. Unknown id or malformed nonce: 404, nothing else said. */
  frame(id: string, nonce: string | null): FrameReply {
    if (!ID.test(id) || nonce === null || !NONCE.test(nonce)) return NOT_FOUND;
    const app = this.apps.get(id);
    if (app === undefined) return NOT_FOUND;
    const csp = buildAppCsp({ requested: app.descriptor.network?.domains ?? [], granted: app.granted });
    return {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "content-security-policy": csp,
        // A second policy: the response is sandboxed even if a browser is handed the URL directly.
        "content-security-policy-sandbox": "sandbox allow-scripts",
      },
      body: buildFrameDocument(app.html, { csp, nonce }),
    };
  }
}

/** Builds a Response, sending the sandbox policy as a second Content-Security-Policy header. */
export function frameResponse(reply: FrameReply): Response {
  const headers = new Headers();
  for (const [k, v] of Object.entries(reply.headers)) {
    if (k === "content-security-policy-sandbox") headers.append("content-security-policy", v);
    else headers.set(k, v);
  }
  return new Response(reply.body, { status: reply.status, headers });
}
