/** @jsxImportSource react */
/**
 * Renders one static-html app (#146): a null-origin sandboxed iframe (allow-scripts only), a CSP of connect-src 'none'
 * unless the operator granted a domain at install, and the nonce-bound bridge. The component holds no Horizon state
 * beyond the snapshot the host passes in, which is sanitized again before it leaves.
 */
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { createBridge, newNonce } from "./bridge.ts";
import type { ProposalQueue } from "./proposals.ts";
import { APP_SANDBOX, buildAppCsp, buildSrcdoc } from "./sandbox.ts";

export interface SandboxedAppProps {
  readonly appId: string;
  readonly title: string;
  readonly html: string;
  readonly requestedDomains: readonly string[];
  readonly grantedDomains: readonly string[];
  readonly getSnapshot: () => unknown;
  readonly queue: ProposalQueue;
}

export function SandboxedApp({ appId, title, html, requestedDomains, grantedDomains, getSnapshot, queue }: SandboxedAppProps): ReactNode {
  const ref = useRef<HTMLIFrameElement>(null);
  // One nonce per mount; a remount gets a new one.
  const nonce = useMemo(() => newNonce(), [appId]);
  const mountId = useMemo(() => `${appId}-${nonce.slice(0, 8)}`, [appId, nonce]);
  const srcDoc = useMemo(() => buildSrcdoc(html, { csp: buildAppCsp({ requested: requestedDomains, granted: grantedDomains }), nonce }), [html, nonce, requestedDomains, grantedDomains]);
  useEffect(() => {
    const frame = ref.current?.contentWindow;
    if (!frame) return;
    const bridge = createBridge({ frame, nonce, appId, mountId, getSnapshot, queue });
    const onMessage = (e: MessageEvent): void => {
      bridge.handle({ data: e.data, source: e.source, origin: e.origin });
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      bridge.dispose();
    };
  }, [nonce, appId, mountId, getSnapshot, queue]);
  return (
    <section className="generated-app" data-app-id={appId} aria-label={`Generated app: ${title}`}>
      <h2>{title}</h2>
      <iframe ref={ref} title={title} sandbox={APP_SANDBOX} srcDoc={srcDoc} referrerPolicy="no-referrer" loading="lazy" />
    </section>
  );
}

/** Zero or more apps for a view. Renders nothing when there are none. */
export function GeneratedApps({ apps }: { readonly apps: readonly SandboxedAppProps[] | undefined }): ReactNode {
  if (!apps || apps.length === 0) return null;
  return (
    <div className="generated-apps">
      {apps.map((a) => (
        <SandboxedApp key={a.appId} {...a} />
      ))}
    </div>
  );
}
