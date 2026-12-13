/**
 * The sandbox contract for static-html apps (#146): a null-origin iframe, a closed CSP, and a bridge shim.
 * The sandbox attribute is a constant. It never gains allow-same-origin: with it the app would share Horizon's origin
 * and could read its cookies, storage and tokens.
 */
import { isRequestableDomain } from "./descriptor.ts";

export const APP_SANDBOX = "allow-scripts";

export interface CspInput {
  /** Domains the bundle's descriptor asked for. */
  readonly requested: readonly string[];
  /** Domains the operator granted at install time. */
  readonly granted: readonly string[];
}

/** Network is allowed only for a domain that is both requested by the descriptor and granted at install, and well formed. */
export function effectiveAllowlist({ requested, granted }: CspInput): string[] {
  const g = new Set(granted.map((d) => d.toLowerCase()));
  return [...new Set(requested.map((d) => d.toLowerCase()))].filter((d) => isRequestableDomain(d) && g.has(d));
}

export function buildAppCsp(input: CspInput): string {
  const hosts = effectiveAllowlist(input).map((d) => `https://${d}`);
  return [
    "default-src 'none'",
    // Inline only: the app is one srcdoc document. No eval, no remote scripts.
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "img-src data:",
    `connect-src ${hosts.length > 0 ? hosts.join(" ") : "'none'"}`,
    "frame-src 'none'",
    "object-src 'none'",
    "worker-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    // Only the desk may embed the frame.
    "frame-ancestors 'self'",
  ].join("; ");
}

const NONCE = /^[0-9a-f]{8,128}$/;
const escAttr = (s: string): string => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * The page-side shim. It exposes window.horizon.{snapshot, proposeAction}. A proposal is only ever a request to the host:
 * the shim cannot execute anything. It sends the per-mount nonce with each message and ignores messages that do not carry it.
 */
function shim(nonce: string): string {
  return `(function(){var N="${nonce}",id=0,snap=null,subs=[];
function send(m){m.v=1;m.nonce=N;parent.postMessage(m,"*");}
addEventListener("message",function(e){var d=e.data;if(e.source!==parent||!d||d.nonce!==N)return;
if(d.type==="snapshot"){snap=d.snapshot;subs.forEach(function(f){try{f(snap)}catch(_){}});}});
window.horizon=Object.freeze({snapshot:function(){return snap},onSnapshot:function(f){subs.push(f);if(snap)f(snap)},
proposeAction:function(action,params,rationale){var m={type:"proposeAction",id:"p"+(++id)+"-"+Math.random().toString(36).slice(2,8),action:action,params:params||{}};if(rationale)m.rationale=rationale;send(m);return m.id;},
refresh:function(){send({type:"requestSnapshot"})}});send({type:"hello"});})();`;
}

/** The document the frame route serves. Wraps the app's HTML: our CSP meta first, then the shim. The app's own HTML follows and cannot remove either. */
export function buildFrameDocument(html: string, { csp, nonce }: { readonly csp: string; readonly nonce: string }): string {
  if (!NONCE.test(nonce)) throw new Error("bridge nonce must be lowercase hex");
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${escAttr(csp)}"><script>${shim(nonce)}</script></head><body>${html}</body></html>`;
}
