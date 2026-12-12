/**
 * A bare RemoteController over a caller-supplied store, for the #141 restart and bootstrap suites:
 * the durable store and identity service are shared across controller instances, so a new controller
 * over the same store is a daemon restart. The application-level rigs live in their own suites.
 */
import { createIdentityService } from "@godspeedai/cognate-identity";
import { identityStoreOf } from "../../src/remote/identity-store.ts";
import { EnrollmentAuthority, type P3Authority } from "../../src/remote/enrollment.ts";
import { RemoteController, type RemoteDeps } from "../../src/remote/server.ts";
import type { DurableStore } from "@godspeedai/cognate-events";

export const RIG_TENANT = "local:rig";
export const RIG_IDENTITY_TENANT = "rig";
export const RIG_OPERATOR = "operator";

/** A P3 double that approves the exact enrolment it is asked about, as in the application rigs. */
export const approvingP3: P3Authority = {
  decide: async ({ pendingId }) => ({ decision: "approved", decisionId: `rig-decision-${pendingId}` }),
};

export interface Rig {
  readonly store: DurableStore;
  readonly identity: ReturnType<typeof createIdentityService>;
  makeController(options?: {
    readonly bootstrapFile?: string | null;
    readonly clock?: () => number;
    /** Device-decide seams (#141 S4): a rig that wires neither keeps the production refusal. */
    readonly beginDeviceDecide?: RemoteDeps["beginDeviceDecide"];
    readonly executeDeviceDecide?: RemoteDeps["executeDeviceDecide"];
    /** The /workbench proxy seam (#141 S5). */
    readonly workbench?: RemoteDeps["workbench"];
    /** The cheap decide-cards change marker seam (#141 S4 events). */
    readonly decideCardsMarker?: RemoteDeps["decideCardsMarker"];
    readonly resolveCommand?: RemoteDeps["resolveCommand"];
  }): RemoteController;
}

export async function remoteRig(store: DurableStore): Promise<Rig> {
  const identity = createIdentityService(identityStoreOf(store));
  await identity.registerOperator({ tenant: RIG_IDENTITY_TENANT, operatorId: RIG_OPERATOR });
  const makeController = (options: Parameters<Rig["makeController"]>[0] = {}): RemoteController => {
    const deps: RemoteDeps = {
      store,
      tenant: RIG_TENANT,
      identity,
      identityTenant: RIG_IDENTITY_TENANT,
      operator: RIG_OPERATOR,
      bootstrapFile: options.bootstrapFile ?? null,
      enrollment: new EnrollmentAuthority(store, options.clock, approvingP3),
      workspace: async () => ({ frame: { frame_id: "frame:rig", revision: 1 }, view: { actions: [] } }),
      chrome: (async () => ({ moves: [], status: "ok", openCase: null, receipt: null })) as unknown as RemoteDeps["chrome"],
      position: async () => 0,
      commitAction: async () => ({ ok: true }),
      openCase: async () => ({ ok: false, code: "no_device_delegation", message: "rig" }),
      resolveCommand: options.resolveCommand ?? (() => null),
      ...(options.beginDeviceDecide !== undefined ? { beginDeviceDecide: options.beginDeviceDecide } : {}),
      ...(options.executeDeviceDecide !== undefined ? { executeDeviceDecide: options.executeDeviceDecide } : {}),
      ...(options.workbench !== undefined ? { workbench: options.workbench } : {}),
      ...(options.decideCardsMarker !== undefined ? { decideCardsMarker: options.decideCardsMarker } : {}),
    };
    return new RemoteController({ port: 0, publicUrl: null, bootstrapFile: options.bootstrapFile ?? null }, deps, options.clock);
  };
  return { store, identity, makeController };
}

/**
 * Closes the listener the OS process would lose on a restart, without the revoke-on-stop path:
 * a daemon restart kills the listener but writes nothing, which is exactly the boundary #141 S2 moves.
 */
export function simulateProcessDeath(controller: RemoteController): void {
  const internals = controller as unknown as { server: { stop(force?: boolean): void } | null };
  internals.server?.stop(true);
}

export function postJson(origin: string, path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${origin}${path}`, {
    method: "POST",
    redirect: "manual",
    headers: { origin, "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

export function cookieHeaderOf(response: Response): string {
  return /__Host-hz_remote=[^;]+/.exec(response.headers.get("set-cookie") ?? "")?.[0] ?? "";
}

export function secretOf(link: string): string {
  return new URLSearchParams(link.split("#")[1] ?? "").get("p") ?? "";
}
