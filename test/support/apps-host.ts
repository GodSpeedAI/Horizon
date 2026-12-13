/** Browser entry for the sandboxed-app e2e (#146): mounts one app frame and the real bridge, like SandboxedApp does. */
import { createBridge, newNonce } from "../../src/ui/apps/bridge.ts";
import { ProposalQueue } from "../../src/ui/apps/proposals.ts";

const queue = new ProposalQueue();
const nonce = newNonce();
const iframe = document.createElement("iframe");
iframe.setAttribute("sandbox", "allow-scripts");
iframe.src = `/desk/apps/app-1/frame?nonce=${nonce}`;
document.body.append(iframe);
const bridge = createBridge({
  frame: iframe.contentWindow!,
  nonce,
  appId: "app-1",
  mountId: "m1",
  getSnapshot: () => ({ note: "hello from the host", token: "SHOULD-NOT-LEAK", nested: { cookie: "horizon_session=SECRET" } }),
  queue,
});
window.addEventListener("message", (e) => bridge.handle({ data: e.data, source: e.source, origin: e.origin }));
(window as unknown as Record<string, unknown>).__queue = queue;
