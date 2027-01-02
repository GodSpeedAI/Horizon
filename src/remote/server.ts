/**
 * The phone remote: a second, loopback-only listener that serves the phone pages and a JSON + SSE
 * API. It never accepts the launch secret, never uses the cockpit's Host allowlist, and every
 * request except pairing carries a passkey-backed session. Decisions are made by the same
 * application functions the cockpit uses; this file only authenticates and shapes the exchange.
 */
import type { AgentRunView } from "../ui/desk/agent-run.ts";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, unlinkSync } from "node:fs";
import type { Server } from "bun";
import type { DurableStore } from "@godspeedai/cognate-events";
import type { Caller } from "@godspeedai/cognate-runtime-api";
import {
  ChallengeStore,
  IdentityError,
  SESSIONS,
  WebAuthnError,
  assertionOptions,
  b64url,
  equalBytes,
  fromB64url,
  newChallenge,
  registrationOptions,
  verifyAssertion,
  verifyRegistration,
  type IdentityService,
  type ResolvedSession,
  type SessionRecord,
  type VerifiedRegistration,
} from "@godspeedai/cognate-identity";
import { auditRemote, addDevice, listDevices, roleOf, updateDevice, type RemoteDevice } from "../capabilities/remote-records.ts";
import { abandon as abandonPending, confirmWithProof, describe as describePending, stateOf as pendingStateOf } from "../capabilities/pending-confirmations.ts";
import {
  addDeviceDecideOutcome,
  deviceDecideOutcomeOf,
  deviceDecideRequestOf,
  isDeviceDecideOperation,
  type DeviceDecideOutcome,
} from "../capabilities/remote-decide-records.ts";
import { checkPurpose } from "../capabilities/workspace-records.ts";
import type { WorkspaceChrome, WorkspaceMove, WorkspaceReceipt } from "../ui/workspace/model.ts";
import { identityStoreOf } from "./identity-store.ts";
import { reservedActorField, unknownField } from "../contracts/identity/reserved-fields.ts";
import { refusalWords, type FrozenRefusal } from "../contracts/identity/enforcement.ts";
import { Pairing } from "./pairing.ts";
import type { EnrollmentAuthority } from "./enrollment.ts";
import { clearedCookie, cookieOf, sessionCookie } from "./sessions.ts";
import { phonePage, pairPage, pairBootstrapPage } from "./phone.ts";
import {
  closeWorkbenchSocket,
  openWorkbenchSocket,
  proxyWorkbenchRequest,
  workbenchSocketMessage,
  type WorkbenchSocketLike,
  type WorkbenchUpgradeServer,
} from "./workbench-proxy.ts";
import { allowRootlessRemoteFromEnv, assertRemoteBindingAllowed, authorityProfileFromEnv, type RemoteSettings } from "./settings.ts";

export const REMOTE_SCHEMA = "horizon.remote/1";
/** The actor id an enrolled device is called by. It is not a person, and its prefix says so in every record it writes. */
export const DEVICE_ACTOR_PREFIX = "device:";
/** The one permission a phone enrolled through the remote gets: it is a controller of this desktop's remote session. */
export const REMOTE_CONTROLLER_PERMISSION = "remote_controller";
/**
 * The durable operator an enrolled device is associated with. It is attribution — who the device
 * belongs to and who is answerable for it — never the caller of a device-authenticated request.
 */
export interface DeviceAttribution {
  readonly operator: string;
}
const BODY_LIMIT = 16 * 1024;
/**
 * Request fields that would name an actor. The actor is never taken from the request.
 *
 * The list is the contract's one list (`contracts/identity/reserved-fields.ts`), not a copy of
 * it: the phone once kept a shorter set of its own, so a field the desktop refused outright —
 * `caller_ref`, `principal`, `executor`, `authority` — was an ordinary unknown field here
 * (R4-07).
 */
const COMMAND_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** What the listener needs from the application: reads, and the same write paths the cockpit uses. */
export interface RemoteDeps {
  readonly store: DurableStore;
  /** The runtime tenant (what stored records are scoped by). */
  readonly tenant: string;
  /** The shared identity service over the same store: durable sessions, devices and operators. */
  readonly identity: IdentityService;
  /** The identity-store tenant slug for this runtime tenant. */
  readonly identityTenant: string;
  /**
   * The durable operator the cockpit's own session approves pairing for. A pairing link enrols a
   * passkey for exactly this operator; it never creates one and never grants a role.
   */
  readonly operator: string;
  /**
   * The headless bootstrap file Horizon redeems a CLI-minted token against (#141 S3c), when the host
   * wires one: the `godspeed pair --bootstrap` file. Falls back to `RemoteSettings.bootstrapFile`
   * (`HORIZON_BOOTSTRAP_FILE`) when unset; unset in both means bootstrap redeem is unavailable.
   */
  readonly bootstrapFile?: string | null;
  /**
   * The operator's authorization of a new controller. A verified passkey is held here until the active
   * controller signs the enrolment with its own user-verified passkey; nothing is enrolled before that.
   */
  readonly enrollment: EnrollmentAuthority;
  /** The cockpit's default read: frame, closed surface view and its actions. */
  readonly workspace: () => Promise<{
    readonly frame: { readonly frame_id: string; readonly revision: number };
    readonly view: { readonly actions: readonly { readonly action_id: string; readonly label: string; readonly operation: string; readonly posture: string; readonly affordance: string; readonly consequential: boolean }[] };
  }>;
  readonly chrome: (receipt?: string | null) => Promise<WorkspaceChrome>;
  readonly position: () => Promise<number>;
  /**
   * The cockpit's commit of one offered action, run with the session's Caller (never the server
   * operator's) and the operator the enrolled device is associated with, as attribution only.
   */
  readonly commitAction: (
    actionId: string,
    intentId: string,
    who: Caller,
    attribution: DeviceAttribution,
  ) => Promise<{ readonly ok: true } | { readonly ok: false; readonly code: string; readonly message: string }>;
  /**
   * Open a managed case through the case keeper (#224). The device attribution is recorded in the audit
   * beside the device; it is never the actor the keeper is asked as. A refusal carries the keeper's code
   * and words, and no local case is created instead.
   */
  readonly openCase: (purpose: string, who: Caller, attribution: DeviceAttribution) => Promise<{ readonly ok: true; readonly case_id: string } | { readonly ok: false; readonly code: string; readonly message: string }>;
  /**
   * The operation the phone's command performs, resolved from the identity catalog's dispatch
   * table for `POST /m/api/command`, and the class that operation carries.
   *
   * The phone names a kind, never an operation. The catalog says which row a kind selects, and
   * the settlement command's phase selects between the two settlement rows. A kind or a pair
   * the catalog does not list resolves to nothing, and the command is refused before any effect
   * runs (R3-01, R3-02).
   *
   * The class comes back with the operation because the phone's credential is a device
   * credential: it proves which enrolled device is at the route and never which person is
   * holding it. A governed row therefore needs a protected operation-bound confirmation the
   * remote path does not have, and the command is refused rather than downgraded (R4-02).
   *
   * The catalog's own refusal comes back with the operation (R5-01): the row the catalog refuses
   * is the row the command refuses, with the catalog's own words and its refusal audit, so the
   * contract and this route cannot drift.
   */
  readonly resolveCommand: (kind: string, phase: string | null) => { readonly operation: string; readonly class: string; readonly fields: readonly string[]; readonly refusal: FrozenRefusal | null } | null;
  /**
   * Device P2 decide, phase one (#141 S4): resolve the named card to its catalog P2 device
   * operation, check the preview the person saw still holds, and open the pending-proof record
   * whose operation digest the phone must sign. Refusals carry their HTTP status and typed
   * code; a refusal writes no pending record and dispatches nothing.
   */
  readonly beginDeviceDecide?: (input: {
    readonly card_id: string;
    readonly choice: string;
    readonly preview_code: string;
    readonly records: readonly { readonly ref: string; readonly expected_digest: string }[];
    readonly reason: string | null;
    readonly deviceId: string;
  }) => Promise<
    | { readonly ok: true; readonly pending_id: string; readonly operation: string; readonly digest: string; readonly expires_at: string }
    | { readonly ok: false; readonly status: number; readonly code: string; readonly message: string }
  >;
  /**
   * Device P2 decide, phase two (#141 S4): after this listener has verified the phone's
   * user-verified assertion over the pending digest and confirmed the record once, run the
   * effect through the shared decide executor and consume the confirmation. The device id is
   * attribution recorded beside the operator; the effect itself runs as the desk's caller
   * does, exactly as a desk decision does (R2: Horizon verifies and forwards).
   */
  readonly executeDeviceDecide?: (input: { readonly pending_id: string; readonly deviceId: string }) => Promise<{
    readonly ok: boolean;
    readonly status: number;
    readonly code: string;
    readonly message: string;
    readonly operation?: string;
  }>;
  /**
   * A cheap change marker for the decide cards (#141 S4 events): local store facts only, so
   * the one-second SSE tick never rereads every case from the keeper just to learn whether
   * a lesson was proposed, a hold released or a decision recorded.
   */
  readonly decideCardsMarker?: () => Promise<string>;
  /** The P2 cards a phone may decide (#141 S4), for the phone snapshot: server-resolved, preview pinned. */
  readonly decideCards?: () => Promise<
    readonly {
      readonly card_id: string;
      readonly kind: string;
      readonly title: string;
      readonly preview_code: string;
      readonly records: readonly { readonly ref: string; readonly expected_digest: string }[];
      readonly reason_required: boolean;
      readonly choices: readonly string[];
      readonly agent?: AgentRunView;
    }[]
  >;
  /**
   * The /workbench proxy target (#141 S5), when a workshop is configured: where the loopback
   * Workbench listens, and how to read its key at request time. The token reader is supplied
   * by the application (the `workshop.key_path` file reader); this listener never reads a
   * config path itself and never logs the token.
   */
  readonly workbench?: { readonly target: string; readonly readToken: () => string | null } | null;
}

export interface RemoteStatus {
  readonly state: "off" | "waiting" | "expired" | "connected" | "restoring";
  readonly generation: number;
  readonly expires_at: number | null;
  readonly device: { readonly label: string; readonly paired_at: string; readonly last_seen: string | null } | null;
  readonly public_url: string | null;
  readonly reachable: "not_checked" | "ok" | "failed";
}

type Outcome = {
  readonly state: "done" | "refused" | "waiting";
  readonly code?: string;
  readonly message?: string;
  readonly intent_id?: string;
  readonly receipt?: WorkspaceReceipt | null;
};

/** A coarse device label from the user agent, for the desktop panel. Never the full string. */
export function labelOf(userAgent: string | null): string {
  const ua = userAgent ?? "";
  const device = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Macintosh/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : "Phone";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /CriOS|Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "browser";
  return `${device} · ${browser}`;
}

/** Fixed-window limits per key; the phone is one operator, so this only stops a runaway client. */
class Limiter {
  private readonly hits = new Map<string, number[]>();
  allow(key: string, max: number, windowMs: number, now: number): boolean {
    const recent = (this.hits.get(key) ?? []).filter((at) => now - at < windowMs);
    if (recent.length >= max) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }
}

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
  "x-frame-options": "DENY",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { ...SECURITY_HEADERS, ...headers } });
}

function refusal(status: number, code: string, message: string): Response {
  return json(status, { code, message });
}

function html(body: string, nonce: string): Response {
  const csp = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
  return new Response(body, {
    headers: { ...SECURITY_HEADERS, "content-type": "text/html; charset=utf-8", "content-security-policy": csp },
  });
}

async function bodyOf(request: Request): Promise<Record<string, unknown> | null> {
  if (!(request.headers.get("content-type") ?? "").startsWith("application/json")) return null;
  const text = await request.text();
  if (text.length > BODY_LIMIT) return null;
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function hashed(text: string): Uint8Array {
  return new Uint8Array(createHash("sha256").update(text).digest());
}

/**
 * The challenge a device decision's passkey proof must sign: bound to this one pending
 * record, not just its operation digest. Two starts for the same card/choice/preview produce
 * equal digests but different pending ids, so deriving from both keeps an unused assertion
 * from one ceremony from verifying for another.
 */
export function decideChallengeOf(pendingId: string, operationDigest: string): Uint8Array {
  return new Uint8Array(createHash("sha256").update(fromB64url(operationDigest)).update(`:${pendingId}`).digest());
}

/** The bootstrap file `godspeed pair --bootstrap` writes (#141 S3c/S7): a verifier, never the token. */
interface BootstrapFile {
  readonly verifier_sha256: string;
  readonly expires_at: string;
  readonly operator: string;
  readonly tenant: string;
}

export class RemoteController {
  readonly pairing = new Pairing();
  /** Registration challenges for bootstrap redeem (#141 S3c), kept apart from phone pairing challenges. */
  private readonly bootstrapChallenges = new ChallengeStore();
  /** Redeemed bootstrap tickets awaiting their passkey, by ticket: the validated operator and the file's expiry. */
  private readonly bootstrapPending = new Map<string, { readonly operator: string; readonly expiresAt: number }>();
  /** Command outcomes by session and command id: a retry is answered, never repeated, even while the first is still running. */
  private readonly commands = new Map<string, Map<string, Promise<{ readonly status: number; readonly body: unknown }>>>();
  private commitChain: Promise<unknown> = Promise.resolve();
  private readonly limiter = new Limiter();
  private server: Server<unknown> | null = null;
  private reach: { readonly at: number; readonly ok: boolean } | null = null;

  constructor(
    private readonly settings: RemoteSettings,
    private readonly deps: RemoteDeps,
    private readonly clock: () => number = () => Date.now(),
  ) {}

  get listening(): boolean {
    return this.server !== null;
  }

  /** The origin the phone uses: the public URL when one is configured, else this machine's localhost. */
  get origin(): string {
    if (this.settings.publicUrl !== null) return this.settings.publicUrl;
    return `http://localhost:${this.server?.port ?? this.settings.port}`;
  }

  get rpId(): string {
    return this.settings.publicUrl === null ? "localhost" : new URL(this.settings.publicUrl).hostname;
  }

  private allowedHosts(): string[] {
    if (this.settings.publicUrl !== null) return [new URL(this.settings.publicUrl).host];
    const port = this.server?.port ?? this.settings.port;
    return [`localhost:${port}`, `127.0.0.1:${port}`];
  }

  private async liveDevice(): Promise<RemoteDevice | null> {
    if (!this.pairing.isEnabled) return null;
    const devices = await listDevices(this.deps.store, this.deps.tenant);
    return devices.find((device) => device.revoked_at === null && roleOf(device) === "device" && device.generation === this.pairing.generation) ?? null;
  }

  /** The ledger's operator-role credentials (desk or bootstrap passkeys, #141 S3) that are still live. */
  private async operatorDevices(): Promise<RemoteDevice[]> {
    return (await listDevices(this.deps.store, this.deps.tenant)).filter((device) => device.revoked_at === null && roleOf(device) === "operator");
  }

  /**
   * The enrolment commit. It runs one at a time with refresh and stop, so a stop cannot interleave with the
   * write it must revoke: the controller is checked against the pairing as it is now, not as it was at the request.
   */
  private async completeEnrolment(pendingId: string, now: number): Promise<Response> {
    if (!this.pairing.isEnabled) return refusal(409, "remote_off", "Remote control is off on the desktop.");
    const committed = await this.deps.enrollment.commit({
      pendingId,
      tenant: this.deps.tenant,
      generation: this.pairing.generation,
      currentControllers: await this.activeDeviceIds(),
      currentOperators: (await this.operatorDevices()).map((device) => device.device_id),
      now: new Date(now),
    });
    if (!committed.ok) {
      if (committed.code === "not_authorized") return json(202, { status: "awaiting_phone_authorization" });
      if (committed.code === "undecided") return refusal(409, "authorization_incomplete", "No P3 authority has decided this enrolment. Refresh the QR on your desktop and scan again.");
      if (committed.code === "unapproved") return refusal(409, "authorization_incomplete", "The desktop has no recorded authorization for this phone. Refresh the QR on your desktop and scan again.");
      if (committed.code === "stale") return refusal(409, "controller_changed", "The desktop's controller changed while this phone waited. Refresh the QR on your desktop and scan again.");
      if (committed.code === "expired") return refusal(410, "authorization_expired", "The desktop did not authorize this phone in time. Refresh the QR on your desktop and scan again.");
      return refusal(410, "authorization_used", "This authorization was already used or is not valid. Refresh the QR on your desktop and scan again.");
    }
    const { registration, label } = committed.request;
    const { approval } = committed;
    let enrolledId: string | null = null;
    let ledgerAdded = false;
    try {
      // One active controller, bound to one durable operator that the cockpit's session approved. The identity
      // service revokes the previous device and its sessions in the same commit that enrols this one; it refuses
      // when the operator does not exist or is not active, so the link cannot create an operator or grant a role.
      const at = new Date(now).toISOString();
      // With an operator-role credential enrolled (#141 S3), the commit must keep it: enrol the phone
      // alongside it and revoke only the phone devices it replaces. Without one, the long-standing
      // replace-everything commit is unchanged.
      const operators = await this.operatorDevices();
      let enrolled: Awaited<ReturnType<IdentityService["enrolDevice"]>>;
      if (operators.length > 0) {
        enrolled = await this.deps.identity.enrolDevice({ tenant: this.deps.identityTenant, operatorId: this.deps.operator, label, registration });
        enrolledId = enrolled.device.id;
        const keep = new Set([...operators.map((device) => device.device_id), enrolled.device.id]);
        for (const stale of await this.deps.identity.listDevices(this.deps.identityTenant, this.deps.operator)) {
          if (stale.revokedAt === null && !keep.has(stale.id)) await this.deps.identity.revokeDevice(stale.id, "device replaced");
        }
      } else {
        enrolled = await this.deps.identity.replaceDevices({ tenant: this.deps.identityTenant, operatorId: this.deps.operator, label, registration });
        enrolledId = enrolled.device.id;
      }
      for (const stale of await listDevices(this.deps.store, this.deps.tenant)) {
        if (stale.revoked_at === null && roleOf(stale) === "device") await updateDevice(this.deps.store, stale.device_id, { revoked_at: at });
      }
      this.commands.clear();
      const device: RemoteDevice = {
        device_id: enrolled.device.id,
        credential_id: registration.credentialId,
        public_key: registration.publicKey,
        sign_count: registration.signCount,
        label,
        generation: this.pairing.generation,
        tenant: this.deps.tenant,
        operator: this.deps.operator,
        created_at: at,
        last_seen: at,
        revoked_at: null,
        role: "device",
      };
      await addDevice(this.deps.store, device);
      ledgerAdded = true;
      // The committed record keeps the four roles apart: who asked, which human authorized it, the authority decision
      // it rests on, and which component issued the credential.
      await auditRemote(this.deps.store, {
        tenant: this.deps.tenant,
        operator: this.deps.operator,
        device_id: device.device_id,
        action: "pair",
        outcome: "authorized",
        at,
        actors: {
          requester: { credential_id: registration.credentialId, label, role: "prospective_device" },
          authorizer: {
            device_id: approval.authorizer_device_id,
            credential_id: approval.authorizer_credential_id,
            role: approval.authorizer_role === "operator" ? "operator_passkey" : "operator_with_active_controller",
          },
          decision: { pending_id: approval.pending_id, digest: approval.digest, approved_at: approval.approved_at, role: "controller_approval" },
          issuer: { component: "identity_service", identity_device_id: enrolled.device.id, role: "credential_issuer" },
        },
      });
      return json(200, { ok: true, label: device.label }, { "set-cookie": sessionCookie(enrolled.session.token) });
    } catch (error) {
      // The authorization is spent. If the identity service enrolled the phone but the ledger did not record it,
      // the new device is revoked so no identity credential exists that the ledger does not list.
      // Each compensating write is separate, because nothing here is atomic across identity, ledger and approval. A
      // failed compensation is recorded in the audit so it is visible, not swallowed.
      const failures: string[] = [];
      if (ledgerAdded) await updateDevice(this.deps.store, enrolledId ?? "", { revoked_at: new Date(now).toISOString() }).catch(() => failures.push("ledger"));
      if (enrolledId !== null) await this.deps.identity.revokeDevice(enrolledId, "enrolment did not complete").catch(() => failures.push("identity"));
      await auditRemote(this.deps.store, {
        tenant: this.deps.tenant,
        operator: this.deps.operator,
        device_id: enrolledId ?? "none",
        action: "pair",
        outcome: `refused after authorization: ${failures.length === 0 ? "compensated" : `compensation failed: ${failures.join(",")}`}`,
        at: new Date(now).toISOString(),
      }).catch(() => undefined);
      const message = error instanceof IdentityError ? `Pairing refused: ${error.message}` : "The passkey could not be registered.";
      return refusal(400, "passkey_refused", `${message} Refresh the QR on your desktop and scan again.`);
    }
  }

  /**
   * The ledger's active phone controllers, sorted: what an enrolment request names as the
   * controllers it would replace. Operator-role credentials (#141 S3) are not phone controllers
   * and are never named as replaced; they are tracked separately (`operatorDevices`).
   */
  private async activeDeviceIds(): Promise<string[]> {
    return (await listDevices(this.deps.store, this.deps.tenant))
      .filter((device) => device.revoked_at === null && roleOf(device) === "device")
      .map((device) => device.device_id)
      .sort();
  }

  /**
   * Revoke every phone device in the Horizon ledger and the identity service (which revokes their
   * sessions). Operator-role credentials (#141 S3/R7) survive a refresh or stop: the desk and
   * bootstrap passkeys are the operator's own keys, not the phone link being refreshed. An identity
   * device with no ledger row is a phone for this purpose and is revoked as before.
   */
  private async revokeDevices(at: string, cause: string): Promise<void> {
    const ledger = await listDevices(this.deps.store, this.deps.tenant);
    const operatorIds = new Set(ledger.filter((device) => roleOf(device) === "operator").map((device) => device.device_id));
    for (const device of ledger) {
      if (device.revoked_at === null && roleOf(device) === "device") await updateDevice(this.deps.store, device.device_id, { revoked_at: at });
    }
    for (const device of await this.deps.identity.listDevices(this.deps.identityTenant, this.deps.operator)) {
      if (device.revokedAt === null && !operatorIds.has(device.id)) await this.deps.identity.revokeDevice(device.id, cause);
    }
    this.commands.clear();
  }

  /** Whether the device's current session is live (the phone is connected). */
  private async connected(deviceId: string, now: number): Promise<boolean> {
    const device = (await this.deps.identity.listDevices(this.deps.identityTenant, this.deps.operator)).find((candidate) => candidate.id === deviceId);
    if (device === undefined || device.revokedAt !== null || device.sid === null) return false;
    const stored = await identityStoreOf(this.deps.store).getRecord(SESSIONS, device.sid);
    const session = stored?.value as unknown as SessionRecord | undefined;
    return session !== undefined && session.status === "active" && Date.parse(session.expiresAt) > now;
  }

  /**
   * The Caller for a resolved session: the enrolled device, in the runtime tenant.
   *
   * A device credential proves which device is at the route, never which person is holding it
   * (design §7), so the durable operator behind the enrolment is not substituted for the caller:
   * the device acts, and the operator is recorded beside it as attribution. The operator's own
   * actor still reaches the cockpit's own paths; it is simply not the caller of a
   * device-authenticated request (R5-03). `Principal.kind` has no device kind, so the device is
   * carried as a service principal whose id says it is one.
   */
  private callerOf(session: ResolvedSession): Caller {
    return { tenant: this.deps.tenant, actor: { id: `${DEVICE_ACTOR_PREFIX}${session.session.deviceId ?? session.session.sid}`, kind: "service" } };
  }

  /** The operator the enrolled device is associated with, as attribution beside the device caller. */
  private attributionOf(session: ResolvedSession): DeviceAttribution {
    return { operator: session.caller.actor.id };
  }

  /** Bind the loopback listener and open a pairing link. Old devices stay revoked from any earlier stop. */
  async start(): Promise<void> {
    assertRemoteBindingAllowed({
      authorityProfile: this.settings.authorityProfile ?? authorityProfileFromEnv(),
      publicUrl: this.settings.publicUrl,
      allowRootlessRemote: this.settings.allowRootlessRemote ?? allowRootlessRemoteFromEnv(),
    });
    if (this.server !== null) {
      // Already listening: a new invitation for another phone. It grants no authority and revokes no controller.
      this.pairing.invite(this.clock());
      return;
    }
    // A fresh start after a restart ends any enrolment left in the store by the previous process.
    await this.deps.enrollment.endWaiting(this.deps.tenant, "remote control started again");
    // The cockpit's own session approves pairing for one durable operator that must already exist and be active.
    const operator = await this.deps.identity.getOperator(this.deps.identityTenant, this.deps.operator);
    if (operator === undefined || operator.status !== "active") throw new Error(`REMOTE: operator ${this.deps.operator} is not an active durable operator; a pairing link never creates one`);
    const now = this.clock();
    const devices = await listDevices(this.deps.store, this.deps.tenant);
    // #141 S2/R6: restore the generation exactly from a still-active phone device row, so paired
    // phones (and their durable sessions) survive a daemon restart; a fresh pairing link is still
    // issued. With no active phone, start above every stored generation, as before — revoked rows
    // stay revoked. Operator-role rows never restore the generation: they are not phone sessions.
    const activePhones = devices.filter((device) => device.revoked_at === null && roleOf(device) === "device");
    const generation =
      activePhones.length > 0 ? Math.max(...activePhones.map((device) => device.generation)) : Math.max(0, ...devices.map((device) => device.generation)) + 1;
    this.server = Bun.serve({
      hostname: "127.0.0.1",
      port: this.settings.port,
      fetch: (request, server) => this.handle(request, server),
      websocket: {
        open: (ws) => openWorkbenchSocket(ws as unknown as WorkbenchSocketLike),
        message: (ws, message) => workbenchSocketMessage(ws as unknown as WorkbenchSocketLike, message as string | Uint8Array),
        close: (ws) => closeWorkbenchSocket(ws as unknown as WorkbenchSocketLike),
      },
    });
    this.pairing.start(now, generation, { tenant: this.deps.identityTenant, operatorId: this.deps.operator });
  }

  /** New link, new generation: every prior link, credential and session is revoked at once. */
  async refresh(): Promise<void> {
    return this.serial(() => this.refreshNow());
  }

  private async refreshNow(): Promise<void> {
    if (this.server === null) return;
    const at = new Date(this.clock()).toISOString();
    await this.deps.enrollment.endWaiting(this.deps.tenant, "pairing refreshed");
    await this.revokeDevices(at, "pairing refreshed");
    this.pairing.refresh(this.clock());
  }

  /** Generation bump and listener closed: immediate revocation. */
  async stop(): Promise<void> {
    return this.serial(() => this.stopNow());
  }

  private async stopNow(): Promise<void> {
    const at = new Date(this.clock()).toISOString();
    this.pairing.stop();
    await this.deps.enrollment.endWaiting(this.deps.tenant, "remote control stopped");
    await this.revokeDevices(at, "remote control stopped");
    this.server?.stop(true);
    this.server = null;
  }

  /** The pairing link to show, while it is redeemable. Only the desktop panel reads it. */
  pairingLink(): string | null {
    const current = this.pairing.current(this.clock());
    return current === null ? null : `${this.origin}/m/pair#p=${current.secret}`;
  }

  pairingExpiry(): number | null {
    return this.pairing.current(this.clock())?.expiresAt ?? null;
  }

  async status(): Promise<RemoteStatus> {
    const devices = await listDevices(this.deps.store, this.deps.tenant);
    const device = devices.find((candidate) => candidate.revoked_at === null && roleOf(candidate) === "device" && candidate.generation === this.pairing.generation) ?? null;
    const now = this.clock();
    const expiresAt = this.pairingExpiry();
    let state: RemoteStatus["state"];
    if (!this.pairing.isEnabled) state = "off";
    else if (device !== null) state = (await this.connected(device.device_id, now)) ? "connected" : "restoring";
    else state = expiresAt === null ? "expired" : "waiting";
    return {
      state,
      generation: this.pairing.generation,
      expires_at: expiresAt,
      device: device === null ? null : { label: device.label, paired_at: device.created_at, last_seen: device.last_seen },
      public_url: this.settings.publicUrl,
      reachable: this.reachability(),
    };
  }

  /** Self-check of the public URL's health path. Cached for thirty seconds; never blocks a page for longer than three. */
  async checkReachable(): Promise<void> {
    if (this.settings.publicUrl === null) return;
    const now = this.clock();
    if (this.reach !== null && now - this.reach.at < 30_000) return;
    let ok = false;
    try {
      const response = await fetch(`${this.settings.publicUrl}/m/health`, { signal: AbortSignal.timeout(3000), redirect: "manual" });
      ok = response.ok;
    } catch {
      ok = false;
    }
    this.reach = { at: now, ok };
  }

  private reachability(): RemoteStatus["reachable"] {
    if (this.settings.publicUrl === null) return "not_checked";
    if (this.reach === null) return "not_checked";
    return this.reach.ok ? "ok" : "failed";
  }

  /**
   * The phone's session, if any. The identity service refuses a revoked or expired session, an inactive
   * operator and a stale generation; on top of that the session's device must be this generation's
   * live device in the device ledger.
   */
  private async sessionOf(request: Request): Promise<ResolvedSession | null> {
    const resolved = await this.deps.identity.resolveSession(cookieOf(request));
    if (resolved === undefined || resolved.session.deviceId === null) return null;
    if (resolved.operator.tenant !== this.deps.identityTenant) return null;
    const device = await this.liveDevice();
    if (device === null || device.device_id !== resolved.session.deviceId) return null;
    return resolved;
  }

  private bootstrapFilePath(): string | null {
    return this.deps.bootstrapFile ?? this.settings.bootstrapFile ?? null;
  }

  /**
   * Headless bootstrap redeem (#141 S3c), pre-session like pair redeem. The CLI-minted token arrives
   * hex-encoded; only its SHA-256 verifier is on disk, so the presented bytes are hashed and compared
   * in constant time. The file names the operator and tenant Horizon must already be configured for —
   * a mismatch is refused, never adopted. On success the file is deleted in the same step, so the
   * token is single-use, and a registration challenge is issued for the operator passkey.
   */
  private async bootstrapRedeem(request: Request, now: number): Promise<Response> {
    if (!this.limiter.allow("bootstrap", 10, 60_000, now)) return refusal(429, "rate_limited", "REMOTE: too many attempts, wait a minute");
    const body = await bodyOf(request);
    const path = this.bootstrapFilePath();
    if (path === null) return refusal(409, "bootstrap_absent", "No bootstrap token has been minted for this desktop.");
    let file: BootstrapFile;
    try {
      file = JSON.parse(readFileSync(path, "utf8")) as BootstrapFile;
    } catch {
      return refusal(409, "bootstrap_absent", "No bootstrap token has been minted for this desktop.");
    }
    if (typeof file?.verifier_sha256 !== "string" || !/^[0-9a-fA-F]{64}$/.test(file.verifier_sha256) || typeof file?.expires_at !== "string" || typeof file?.operator !== "string" || typeof file?.tenant !== "string") {
      return refusal(401, "bootstrap_invalid", "The bootstrap file on this desktop is not usable.");
    }
    const token = body?.token;
    if (typeof token !== "string" || token.length === 0 || token.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(token)) {
      return refusal(401, "bootstrap_invalid", "This bootstrap token is not valid.");
    }
    const presented = new Uint8Array(createHash("sha256").update(Buffer.from(token, "hex")).digest());
    if (!equalBytes(presented, new Uint8Array(Buffer.from(file.verifier_sha256, "hex")))) {
      return refusal(401, "bootstrap_invalid", "This bootstrap token is not valid.");
    }
    const expiresAt = Date.parse(file.expires_at);
    if (Number.isNaN(expiresAt)) return refusal(401, "bootstrap_invalid", "The bootstrap file on this desktop is not usable.");
    if (now >= expiresAt) return refusal(410, "bootstrap_expired", "This bootstrap token has expired. Mint a new one on the host.");
    if (file.operator !== this.deps.operator || (file.tenant !== this.deps.identityTenant && file.tenant !== this.deps.tenant)) {
      return refusal(403, "bootstrap_mismatch", "This bootstrap token was minted for a different operator or tenant than this desktop is configured for.");
    }
    try {
      unlinkSync(path);
    } catch {
      return refusal(500, "bootstrap_unavailable", "The bootstrap token could not be consumed. Nothing was enrolled.");
    }
    const challenge = newChallenge();
    const ticket = this.bootstrapChallenges.issue(challenge, "register", now);
    this.bootstrapPending.set(ticket, { operator: file.operator, expiresAt });
    const options = registrationOptions({
      challenge,
      rpId: this.rpId,
      rpName: "Horizon",
      userId: hashed(`${this.deps.tenant}/${this.deps.operator}`).slice(0, 16),
      userName: this.deps.operator,
    });
    return json(200, { ticket, options, expires_at: expiresAt });
  }

  /**
   * The bootstrap passkey registration, against the challenge redeem issued. On success the operator
   * credential is enrolled with role `operator` in the ledger and the remote session cookie is set —
   * the first credential arriving with no phone controller and no seeding (#141 S3c).
   */
  private async bootstrapFinish(request: Request, now: number): Promise<Response> {
    if (!this.limiter.allow("bootstrap-finish", 10, 60_000, now)) return refusal(429, "rate_limited", "REMOTE: too many attempts, wait a minute");
    const body = await bodyOf(request);
    const ticket = typeof body?.ticket === "string" ? body.ticket : "";
    const pending = this.bootstrapPending.get(ticket);
    this.bootstrapPending.delete(ticket);
    const challenge = this.bootstrapChallenges.take(ticket, "register", now);
    if (challenge === null || pending === undefined) return refusal(410, "challenge_expired", "The bootstrap request expired. Mint a new token on the host and open the link again.");
    if (now >= pending.expiresAt) return refusal(410, "bootstrap_expired", "This bootstrap token has expired. Mint a new one on the host.");
    let registration: VerifiedRegistration;
    try {
      registration = verifyRegistration(body?.credential as Parameters<typeof verifyRegistration>[0], { challenge, origin: this.origin, rpId: this.rpId });
    } catch (error) {
      const message = error instanceof WebAuthnError ? error.message : "The passkey could not be registered.";
      return refusal(400, "passkey_refused", message);
    }
    return this.serial(async () => {
      const at = new Date(now).toISOString();
      try {
        const enrolled = await this.deps.identity.enrolDevice({
          tenant: this.deps.identityTenant,
          operatorId: pending.operator,
          label: "Operator passkey (bootstrap)",
          registration,
        });
        await addDevice(this.deps.store, {
          device_id: enrolled.device.id,
          credential_id: registration.credentialId,
          public_key: registration.publicKey,
          sign_count: registration.signCount,
          label: "Operator passkey (bootstrap)",
          generation: this.pairing.generation,
          tenant: this.deps.tenant,
          operator: pending.operator,
          created_at: at,
          last_seen: at,
          revoked_at: null,
          role: "operator",
        });
        await auditRemote(this.deps.store, {
          tenant: this.deps.tenant,
          operator: pending.operator,
          device_id: enrolled.device.id,
          action: "operator_enroll",
          outcome: "enrolled:bootstrap",
          at,
        });
        return json(200, { ok: true }, { "set-cookie": sessionCookie(enrolled.session.token) });
      } catch (error) {
        const message = error instanceof IdentityError ? `Bootstrap refused: ${error.message}` : "The passkey could not be registered.";
        return refusal(400, "passkey_refused", message);
      }
    });
  }

  async handle(request: Request, server?: WorkbenchUpgradeServer): Promise<Response> {
    try {
      return await this.route(request, server);
    } catch (error) {
      // Errors never echo a secret, a token or a stack trace to the phone.
      return refusal(500, "internal", "REMOTE: the request could not be completed");
    }
  }

  private async route(request: Request, server?: WorkbenchUpgradeServer): Promise<Response> {
    const now = this.clock();
    const url = new URL(request.url);
    if (!this.allowedHosts().includes(request.headers.get("host") ?? "")) return refusal(403, "forbidden_host", "REMOTE: the Host header does not name this remote");
    if (request.method === "POST" && request.headers.get("origin") !== this.origin) {
      return refusal(403, "forbidden_origin", "REMOTE: the Origin is not this remote");
    }
    const nonce = randomBytes(16).toString("base64");
    const path = url.pathname;
    if (request.method === "GET" && (path === "/m" || path === "/m/")) return html(phonePage(nonce), nonce);
    if (request.method === "GET" && path === "/m/pair") return html(pairPage(nonce), nonce);
    if (request.method === "GET" && path === "/m/pair-bootstrap") return html(pairBootstrapPage(nonce), nonce);
    if (request.method === "GET" && path === "/m/health") return json(200, { status: "ok", remote: REMOTE_SCHEMA });

    if (request.method === "POST" && path === "/m/api/bootstrap/redeem") return this.bootstrapRedeem(request, now);
    if (request.method === "POST" && path === "/m/api/bootstrap/finish") return this.bootstrapFinish(request, now);

    if (request.method === "POST" && path === "/m/api/pair/redeem") {
      if (!this.limiter.allow("redeem", 10, 60_000, now)) return refusal(429, "rate_limited", "REMOTE: too many attempts, wait a minute");
      const body = await bodyOf(request);
      const result = this.pairing.redeem(body?.secret, now);
      if (!result.ok) {
        if (result.reason === "off") return refusal(409, "remote_off", "Remote control is off on the desktop.");
        if (result.reason === "used") return refusal(410, "pairing_used", "This link was already used.");
        if (result.reason === "expired") return refusal(410, "pairing_expired", "This link has expired. Refresh the QR on your desktop and scan again.");
        return refusal(401, "pairing_invalid", "This link is not valid. Refresh the QR on your desktop and scan again.");
      }
      const options = registrationOptions({ challenge: result.challenge, rpId: this.rpId, rpName: "Horizon", userId: hashed(`${this.deps.tenant}/${this.deps.operator}`).slice(0, 16), userName: this.deps.operator });
      return json(200, { ticket: result.ticket, options, expires_at: result.expiresAt });
    }

    if (request.method === "POST" && path === "/m/api/pair/finish") {
      if (!this.limiter.allow("finish", 10, 60_000, now)) return refusal(429, "rate_limited", "REMOTE: too many attempts, wait a minute");
      if (!this.pairing.isEnabled) return refusal(409, "remote_off", "Remote control is off on the desktop.");
      const body = await bodyOf(request);
      const challenge = this.pairing.takeChallenge(body?.ticket, "register", now);
      if (challenge === null) return refusal(410, "challenge_expired", "The passkey request expired. Scan the QR on your desktop again.");
      try {
        const verified = verifyRegistration(body?.credential as Parameters<typeof verifyRegistration>[0], { challenge, origin: this.origin, rpId: this.rpId });
        // A verified passkey proves the phone holds a new credential. It authorizes nothing: the enrolment is held
        // until the active controller authorizes it with its own user-verified passkey. With no active controller
        // there is no authorizer, and the request is refused. The request is recorded inside the serial chain, so a
        // stop or refresh cannot land between reading the controllers and recording the request.
        // Without a SEA-Forge that can decide, enrolment is refused: nothing is verified, held or issued.
        if (!this.deps.enrollment.authorityWired) {
          return refusal(503, "authority_unavailable", "Device enrolment is refused: this Horizon has no SEA-Forge whose answers it can verify, so nobody can decide it.");
        }
        const requested = await this.serial(async () => {
          if (!this.pairing.isEnabled) return "remote_off" as const;
          const controllers = await this.activeDeviceIds();
          // #141 S3b: with no phone controller, an operator-role passkey (desk or bootstrap) can
          // authorize the first phone, so the request is held for it instead of deadlocked. With
          // neither, there is still no authorizer and the request is refused.
          if (controllers.length === 0 && (await this.operatorDevices()).length === 0) return "no_controller" as const;
          return this.deps.enrollment.request({
            tenant: this.deps.tenant,
            operator: this.deps.operator,
            generation: this.pairing.generation,
            label: labelOf(request.headers.get("user-agent")),
            registration: verified,
            replaces: controllers,
            permissions: [REMOTE_CONTROLLER_PERMISSION],
            requested_at: new Date(now).toISOString(),
          });
        });
        if (requested === "remote_off") return refusal(409, "remote_off", "Remote control is off on the desktop.");
        if (typeof requested === "object" && !requested.ok) {
          console.error(`REMOTE: phone not enrolled (actor:${this.deps.tenant}/${this.deps.operator}): ${requested.reason}`);
          return refusal(503, "authority_unavailable", requested.message);
        }
        if (requested === "no_controller") {
          return refusal(409, "no_controller", "No phone is an active controller and no operator passkey is enrolled, so nothing can authorize this phone. Enroll the desk passkey first, or redeem a headless bootstrap token.");
        }
        return json(202, { status: "awaiting_phone_authorization", pending_id: requested.pendingId, expires_at: requested.expiresAt });
      } catch (error) {
        const message = error instanceof WebAuthnError ? error.message : error instanceof IdentityError ? `Pairing refused: ${error.message}` : "The passkey could not be registered.";
        return refusal(400, "passkey_refused", message);
      }
    }

    if (request.method === "POST" && path === "/m/api/pair/await") {
      if (!this.limiter.allow("await", 60, 60_000, now)) return refusal(429, "rate_limited", "REMOTE: too many attempts, wait a minute");
      if (!this.pairing.isEnabled) return refusal(409, "remote_off", "Remote control is off on the desktop.");
      const body = await bodyOf(request);
      const pendingId = typeof body?.pending_id === "string" ? body.pending_id : "";
      // The commit: applies the operator's confirmation exactly once, after checking the request is still the one
      // the operator saw. Only this writes an active controller, and only after that check.
      return this.serial(() => this.completeEnrolment(pendingId, now));
    }

    if (request.method === "POST" && path === "/m/api/auth/options") {
      if (!this.limiter.allow("auth", 20, 60_000, now)) return refusal(429, "rate_limited", "REMOTE: too many attempts, wait a minute");
      if (!this.pairing.isEnabled) return refusal(409, "remote_off", "Remote control is off on the desktop.");
      const device = await this.liveDevice();
      if (device === null) return refusal(404, "not_paired", "No phone is paired with this desktop. Scan a new QR on the desktop.");
      const challenge = newChallenge();
      const ticket = this.pairing.issueChallenge(challenge, "auth", now);
      return json(200, { ticket, options: assertionOptions({ challenge, rpId: this.rpId, credentialIds: [device.credential_id] }) });
    }

    if (request.method === "POST" && path === "/m/api/auth/finish") {
      if (!this.limiter.allow("auth", 20, 60_000, now)) return refusal(429, "rate_limited", "REMOTE: too many attempts, wait a minute");
      if (!this.pairing.isEnabled) return refusal(409, "remote_off", "Remote control is off on the desktop.");
      const body = await bodyOf(request);
      const challenge = this.pairing.takeChallenge(body?.ticket, "auth", now);
      const device = await this.liveDevice();
      const credential = body?.credential as Parameters<IdentityService["authenticateDevice"]>[0]["credential"] | undefined;
      if (challenge === null || device === null || credential === undefined || (credential as { id?: unknown }).id !== device.credential_id) {
        return refusal(401, "passkey_refused", "The passkey was not recognised for this desktop. Try again.");
      }
      try {
        const issued = await this.deps.identity.authenticateDevice({
          credentialId: device.credential_id,
          credential: credential as Parameters<IdentityService["authenticateDevice"]>[0]["credential"],
          challenge,
          relyingParty: { rpId: this.rpId, origin: this.origin },
        });
        await updateDevice(this.deps.store, device.device_id, { last_seen: new Date(now).toISOString() });
        return json(200, { ok: true }, { "set-cookie": sessionCookie(issued.token) });
      } catch (error) {
        const message = error instanceof WebAuthnError ? error.message : error instanceof IdentityError ? `Sign-in refused: ${error.message}` : "The passkey could not be verified.";
        return refusal(401, "passkey_refused", message);
      }
    }

    if (request.method === "POST" && path === "/m/api/signout") {
      const current = await this.deps.identity.resolveSession(cookieOf(request));
      if (current !== undefined) await this.deps.identity.revokeSession(current.session.sid, "signed out");
      return json(200, { ok: true }, { "set-cookie": clearedCookie() });
    }

    if (path === "/workbench" || path.startsWith("/workbench/")) return this.workbenchRequest(request, now, server);
    if (path.startsWith("/m/api/")) return this.authenticated(request, path, now);
    return refusal(404, "not_found", "REMOTE: no such route");
  }

  /**
   * The /workbench proxy gate (#141 S5, R4): only a live operator-role passkey session in
   * the Horizon ledger reaches the proxy, and only before any forwarding happens. A
   * device-role (phone) session is refused `forbidden_workbench` on every path under the
   * prefix, an unknown or absent session is 401, and an operator session with no workshop
   * configured is 503. Successful proxying is not audited per request — the Workbench page
   * loads many assets per visit — but every refusal is recorded beside the device that
   * attempted it.
   */
  private async workbenchRequest(request: Request, now: number, server?: WorkbenchUpgradeServer): Promise<Response> {
    const resolved = await this.deps.identity.resolveSession(cookieOf(request));
    if (resolved === undefined || resolved.session.deviceId === null || resolved.operator.tenant !== this.deps.identityTenant) {
      return refusal(401, "not_signed_in", "Use your passkey to continue.");
    }
    const device = (await listDevices(this.deps.store, this.deps.tenant)).find(
      (candidate) => candidate.revoked_at === null && candidate.device_id === resolved.session.deviceId,
    );
    if (device === undefined || roleOf(device) !== "operator") {
      await this.audit(resolved, "workbench", "refused:forbidden_workbench", now);
      return refusal(403, "forbidden_workbench", "REMOTE: the Workbench is for the operator's own passkey session. A phone session cannot use it.");
    }
    if (this.deps.workbench === undefined || this.deps.workbench === null) {
      return refusal(503, "workbench_not_configured", "REMOTE: no workshop is configured on this desktop, so /workbench is not available.");
    }
    // A websocket stream is bound to the operator session that authorized its upgrade: the
    // bridge re-checks that session (and its expiry) instead of forwarding on an
    // already-revoked session's stream.
    const isUpgrade = (request.headers.get("upgrade") ?? "").toLowerCase() === "websocket";
    const binding = isUpgrade
      ? {
          sessionId: resolved.session.sid,
          expiresAt: Date.parse(resolved.session.expiresAt),
          isLive: async (): Promise<boolean> => {
            const stored = await identityStoreOf(this.deps.store).getRecord(SESSIONS, resolved.session.sid);
            const record = stored?.value as SessionRecord | undefined;
            return record?.status === "active" && Date.parse(record.expiresAt) > this.clock();
          },
        }
      : undefined;
    return proxyWorkbenchRequest(request, this.deps.workbench, server, binding);
  }

  /**
   * The operator-role authorizer (#141 S3b): a live operator passkey's ledger row, when the session
   * it presents resolves to that device. Offered only for the enrolment pending/authorize routes and
   * only while no phone controller exists; it reaches no phone state, event or command route.
   */
  private async operatorAuthorizer(request: Request): Promise<RemoteDevice | null> {
    const resolved = await this.deps.identity.resolveSession(cookieOf(request));
    if (resolved === undefined || resolved.session.deviceId === null) return null;
    if (resolved.operator.tenant !== this.deps.identityTenant) return null;
    return (await this.operatorDevices()).find((device) => device.device_id === resolved.session.deviceId) ?? null;
  }

  private async authenticated(request: Request, path: string, now: number): Promise<Response> {
    if (!this.pairing.isEnabled) return refusal(409, "remote_off", "Remote control is off on the desktop.");
    const session = await this.sessionOf(request);
    if (session === null) {
      // #141 S3b: with no phone controller, an operator-role passkey session may read the waiting
      // enrolment and authorize it — the two enrolment routes and nothing else.
      const operatorAuthorizer = async (): Promise<RemoteDevice | null> =>
        (await this.liveDevice()) === null ? await this.operatorAuthorizer(request) : null;
      if (request.method === "GET" && path === "/m/api/pair/pending") {
        const operator = await operatorAuthorizer();
        if (operator !== null) return this.pendingEnrolment(now, operator);
      }
      if (request.method === "POST" && path === "/m/api/pair/authorize") {
        const operator = await operatorAuthorizer();
        if (operator !== null) return this.authorizeEnrolment(request, now, operator);
      }
      return refusal(401, "not_signed_in", "Use your passkey to continue.");
    }
    if (request.method === "GET" && path === "/m/api/state") return json(200, await this.snapshot(session));
    if (request.method === "GET" && path === "/m/api/events") return this.events(request, session);
    if (request.method === "GET" && path === "/m/api/pair/pending") return this.pendingEnrolment(now, null);
    if (request.method === "POST" && path === "/m/api/pair/authorize") return this.authorizeEnrolment(request, now, null);
    if (request.method === "POST" && path === "/m/api/command") return this.command(request, session, now);
    if (request.method === "POST" && path === "/m/api/decide/start") return this.decideStart(request, session, now);
    if (request.method === "POST" && path === "/m/api/decide/finish") return this.decideFinish(request, session, now);
    return refusal(404, "not_found", "REMOTE: no such route");
  }

  /**
   * The enrolment waiting for authorization, and the challenge the authorizer's passkey must sign:
   * the active phone controller's, or — with none (#141 S3b) — the operator passkey's.
   */
  private async pendingEnrolment(now: number, operator: RemoteDevice | null): Promise<Response> {
    const controller = operator ?? (await this.liveDevice());
    if (controller === null) return refusal(409, "no_controller", "No phone is an active controller.");
    const waiting = await this.deps.enrollment.waiting(this.deps.tenant, now);
    if (waiting === null) return json(200, { pending: null });
    const options = assertionOptions({ challenge: waiting.challenge, rpId: this.rpId, credentialIds: [controller.credential_id] });
    return json(200, {
      pending: { pending_id: waiting.pendingId, label: waiting.label, replaces: waiting.replaces, expires_at: waiting.expiresAt },
      options,
    });
  }

  /**
   * The authorization. The authorizer's own user-verified passkey signs the enrolment's operation digest,
   * which covers the new credential, its key, its label and the controllers it replaces. The authorizer
   * is the active phone controller, or — when no phone controller exists (#141 S3b) — a live
   * operator-role passkey, through the same digest-and-proof path. Verification uses the identity
   * service's stored key and sign count and issues no session. Only a verified proof confirms the
   * enrolment, and it confirms it once.
   */
  private async authorizeEnrolment(request: Request, now: number, operator: RemoteDevice | null): Promise<Response> {
    if (!this.limiter.allow("authorize", 10, 60_000, now)) return refusal(429, "rate_limited", "REMOTE: too many attempts, wait a minute");
    const body = await bodyOf(request);
    const pendingId = typeof body?.pending_id === "string" ? body.pending_id : "";
    const credential = body?.credential as Parameters<typeof verifyAssertion>[0] | undefined;
    const controller = operator ?? (await this.liveDevice());
    const role = operator === null ? "device" : "operator";
    if (controller === null || credential === undefined || (credential as { id?: unknown }).id !== controller.credential_id) {
      return refusal(
        401,
        "passkey_refused",
        role === "operator" ? "The passkey was not recognised as this desktop's operator passkey." : "The passkey was not recognised as this desktop's controller.",
      );
    }
    const identityDevice = (await this.deps.identity.listDevices(this.deps.identityTenant, this.deps.operator)).find(
      (device) => device.credentialId === controller.credential_id && device.revokedAt === null,
    );
    if (identityDevice === undefined) return refusal(401, "passkey_refused", "The controller's passkey is not enrolled with the identity service.");
    return this.serial(async () => {
      const outcome = await this.deps.enrollment.authorize({
        tenant: this.deps.tenant,
        pendingId,
        now: new Date(now),
        generation: this.pairing.generation,
        currentControllers: await this.activeDeviceIds(),
        currentOperators: (await this.operatorDevices()).map((device) => device.device_id),
        authorizer: { deviceId: controller.device_id, credentialId: controller.credential_id },
        authorizerRole: role,
        verify: async (challenge) => {
          const verified = await verifyAssertion(credential, {
            challenge,
            origin: this.origin,
            rpId: this.rpId,
            publicKey: identityDevice.publicKey,
            signCount: Math.max(identityDevice.signCount, controller.sign_count),
          });
          return verified.signCount;
        },
      });
      if (!outcome.ok) {
        if (outcome.code === "unverified") return refusal(401, "passkey_refused", outcome.message);
        if (outcome.code === "stale") return refusal(409, "controller_changed", outcome.message);
        return refusal(410, `authorization_${outcome.code}`, outcome.message);
      }
      await updateDevice(this.deps.store, controller.device_id, { sign_count: outcome.signCount, last_seen: new Date(now).toISOString() });
      await auditRemote(this.deps.store, {
        tenant: this.deps.tenant,
        operator: this.deps.operator,
        device_id: controller.device_id,
        action: "pair",
        outcome: `${role === "operator" ? "authorized_by_operator" : "authorized_by_controller"} ${pendingId}`,
        at: new Date(now).toISOString(),
      });
      return json(200, { status: "authorized" });
    });
  }

  /**
   * Device decide, phase one (#141 S4): open a pending-proof record for one P2 decision. The
   * application resolves the card the request names (never the request's own say-so), refuses
   * every non-P2 card as `wrong_op_class` before anything is written, and returns the
   * operation digest the phone's passkey must sign with user verification.
   */
  private async decideStart(request: Request, session: ResolvedSession, now: number): Promise<Response> {
    if (!this.limiter.allow(`decide:${session.session.sid}`, 60, 60_000, now)) return refusal(429, "rate_limited", "REMOTE: too many attempts, wait a minute");
    const body = await bodyOf(request);
    if (body === null) return refusal(400, "invalid_argument", "REMOTE: that decision could not be read. Nothing was done.");
    const named = reservedActorField(body);
    if (named !== null) return refusal(400, "forbidden_field", `REMOTE: a request cannot name its own actor (${named}); the actor comes from the signed-in session`);
    const extra = unknownField(body, ["card_id", "choice", "preview_code", "records", "reason"]);
    if (extra !== null) return refusal(400, "unknown_field", `REMOTE: that decision does not take ${extra}. Nothing was done.`);
    if (this.deps.beginDeviceDecide === undefined) return refusal(503, "decide_unavailable", "REMOTE: device decisions are not wired in this build. Nothing was done.");
    const card_id = typeof body.card_id === "string" ? body.card_id : "";
    const choice = typeof body.choice === "string" ? body.choice : "";
    const preview_code = typeof body.preview_code === "string" ? body.preview_code : "";
    const records = (Array.isArray(body.records) ? body.records : []).flatMap((entry: unknown) =>
      typeof entry === "object" && entry !== null && typeof (entry as { ref?: unknown }).ref === "string" && typeof (entry as { expected_digest?: unknown }).expected_digest === "string"
        ? [{ ref: (entry as { ref: string }).ref, expected_digest: (entry as { expected_digest: string }).expected_digest }]
        : [],
    );
    const reason = typeof body.reason === "string" ? body.reason : null;
    const begun = await this.deps.beginDeviceDecide({ card_id, choice, preview_code, records, reason, deviceId: session.session.deviceId ?? session.session.sid });
    if (!begun.ok) {
      await this.auditBestEffort(session, "decide", `refused:${begun.code}`, now);
      return refusal(begun.status, begun.code, begun.message);
    }
    const device = await this.liveDevice();
    const challenge = decideChallengeOf(begun.pending_id, begun.digest);
    const options = assertionOptions({
      challenge,
      rpId: this.rpId,
      credentialIds: device === null ? [] : [device.credential_id],
    });
    await this.auditBestEffort(session, "decide", `started:${begun.operation}`, now);
    return json(200, { pending_id: begun.pending_id, operation: begun.operation, digest: begun.digest, challenge: b64url(challenge), expires_at: begun.expires_at, options });
  }

  /**
   * Device decide, phase two (#141 S4): verify the phone's user-verified assertion over the
   * pending operation digest, confirm the record once, and execute through the shared decide
   * executor. Canonical `verifyAssertion` requires the UP and UV flags, so a UV-clear
   * assertion, a proof over another challenge and a spent sign count all refuse here — before
   * confirmation and before anything is dispatched. A replayed finish answers with the
   * recorded outcome and dispatches nothing again.
   */
  private async decideFinish(request: Request, session: ResolvedSession, now: number): Promise<Response> {
    if (!this.limiter.allow(`decide:${session.session.sid}`, 60, 60_000, now)) return refusal(429, "rate_limited", "REMOTE: too many attempts, wait a minute");
    const body = await bodyOf(request);
    if (body === null) return refusal(400, "invalid_argument", "REMOTE: that decision could not be read. Nothing was done.");
    const named = reservedActorField(body);
    if (named !== null) return refusal(400, "forbidden_field", `REMOTE: a request cannot name its own actor (${named}); the actor comes from the signed-in session`);
    const extra = unknownField(body, ["pending_id", "credential"]);
    if (extra !== null) return refusal(400, "unknown_field", `REMOTE: that decision does not take ${extra}. Nothing was done.`);
    const pendingId = typeof body.pending_id === "string" ? body.pending_id : "";
    const credentialRaw: unknown = body.credential;
    return this.serial(async () => {
      // Re-read the clock and the session inside the queue: time spent waiting behind another
      // finish must not let an expired decision be proved, and a session signed out (or
      // replaced) while this request waited must not proceed on the entry-time resolution.
      const finishNow = this.clock();
      const resolvedNow = await this.deps.identity.resolveSession(cookieOf(request));
      if (
        resolvedNow === undefined ||
        resolvedNow.session.sid !== session.session.sid ||
        resolvedNow.session.deviceId !== session.session.deviceId ||
        resolvedNow.operator.tenant !== this.deps.identityTenant
      ) {
        return refusal(401, "not_signed_in", "Use your passkey to continue.");
      }
      const device = await this.liveDevice();
      if (device === null || device.device_id !== session.session.deviceId) return refusal(401, "not_signed_in", "Use your passkey to continue.");
      const descriptor = pendingId === "" ? null : await describePending(this.deps.store, pendingId);
      if (descriptor === null || descriptor.tenant !== this.deps.tenant) return refusal(404, "decide_unknown", "REMOTE: no waiting device decision has that id. Nothing was done.");
      // Ownership before replay or proof: only the device that started this decision may
      // receive its recorded result or prove it. A replacement phone gets neither.
      const requestRow = await deviceDecideRequestOf(this.deps.store, pendingId);
      if (requestRow !== null && requestRow.tenant === this.deps.tenant && requestRow.device_id !== device.device_id) {
        await this.auditBestEffort(session, "decide", "refused:decide_device_mismatch", finishNow);
        return refusal(403, "decide_device_mismatch", "REMOTE: that device decision was started by another phone. Nothing was done.");
      }
      const recorded = await deviceDecideOutcomeOf(this.deps.store, pendingId);
      if (recorded !== null && recorded.tenant === this.deps.tenant) {
        if (recorded.device_id !== undefined && recorded.device_id !== device.device_id) {
          await this.auditBestEffort(session, "decide", "refused:decide_device_mismatch", finishNow);
          return refusal(403, "decide_device_mismatch", "REMOTE: that device decision was started by another phone. Nothing was done.");
        }
        return json(recorded.status, recorded.body);
      }
      if (requestRow === null || requestRow.tenant !== this.deps.tenant) {
        // A pending proof with no durable start request was not opened by device decide
        // start (which writes the row before returning the pending id): refuse it unknown
        // rather than proving a record nobody owns.
        return refusal(404, "decide_unknown", "REMOTE: no waiting device decision has that id. Nothing was done.");
      }
      if (!isDeviceDecideOperation(descriptor.operation_id)) {
        await this.auditBestEffort(session, "decide", "refused:wrong_op_class", finishNow);
        return refusal(403, "wrong_op_class", "REMOTE: device decisions cover only P2 lessons and your own case steps. Escalations, case approvals and settlements stay on the desktop. Nothing was done.");
      }
      if (this.deps.executeDeviceDecide === undefined) return refusal(503, "decide_unavailable", "REMOTE: device decisions are not wired in this build. Nothing was done.");
      if (credentialRaw === null || typeof credentialRaw !== "object") {
        return refusal(401, "passkey_refused", "The passkey was not recognised as this phone's passkey. Nothing was done.");
      }
      const credential = credentialRaw as Parameters<typeof verifyAssertion>[0];
      if ((credential as { id?: unknown }).id !== device.credential_id) {
        return refusal(401, "passkey_refused", "The passkey was not recognised as this phone's passkey. Nothing was done.");
      }
      const identityDevice = (await this.deps.identity.listDevices(this.deps.identityTenant, this.deps.operator)).find(
        (candidate) => candidate.credentialId === device.credential_id && candidate.revokedAt === null,
      );
      if (identityDevice === undefined) return refusal(401, "passkey_refused", "The phone's passkey is not enrolled with the identity service.");
      const head = await pendingStateOf(this.deps.store, pendingId);
      const expired = finishNow > Date.parse(descriptor.expires_at);
      if (head === "applied") {
        // Reconcile: a prior attempt applied the effect but its outcome record failed. The
        // executor replays idempotently (same keeper request id / already-decided lesson);
        // expiry no longer gates recording an outcome that already happened in-window.
      } else if (expired) {
        await abandonPending(this.deps.store, pendingId, new Date(finishNow), "device decision expired before it was proved");
        await this.auditBestEffort(session, "decide", "refused:expired", finishNow);
        return refusal(410, "decide_expired", "REMOTE: that device decision expired before it was proved. Nothing was done.");
      } else if (head === "pending") {
        let signedCount: number | null = null;
        const confirmed = await confirmWithProof(
          this.deps.store,
          { tenant: this.deps.tenant, pendingId, now: new Date(finishNow), reason: "device P2 decide authorized by a user-verified passkey" },
          async (pending) => {
            const verified = await verifyAssertion(credential, {
              challenge: decideChallengeOf(pendingId, pending.operation_digest),
              origin: this.origin,
              rpId: this.rpId,
              publicKey: identityDevice.publicKey,
              signCount: Math.max(identityDevice.signCount, device.sign_count),
            });
            signedCount = verified.signCount;
          },
        );
        if (!confirmed.ok) {
          await this.auditBestEffort(session, "decide", `refused:${confirmed.code}`, finishNow);
          if (confirmed.code === "expired") return refusal(410, "decide_expired", "REMOTE: that device decision expired before it was proved. Nothing was done.");
          if (confirmed.code === "unverified") return refusal(401, "passkey_refused", "REMOTE: the passkey proof did not verify for that decision. Nothing was done.");
          if (confirmed.code === "unknown") return refusal(404, "decide_unknown", "REMOTE: no waiting device decision has that id. Nothing was done.");
          return refusal(409, "decide_not_pending", "REMOTE: that device decision is no longer waiting. Nothing was done.");
        }
        if (signedCount !== null) {
          try {
            await updateDevice(this.deps.store, device.device_id, { sign_count: signedCount, last_seen: new Date(finishNow).toISOString() });
          } catch {
            // The proof is confirmed but its sign-count write failed: the request stays
            // resumable (confirmed head) and a retry of this finish resumes it below.
            await this.auditBestEffort(session, "decide", "resumable:sign_count_unrecorded", finishNow);
            return refusal(503, "decide_unavailable", "REMOTE: the passkey proof verified but recording it failed. Retry the same finish to resume this decision; nothing was dispatched yet.");
          }
        }
      } else if (head === "confirmed") {
        // Resume: the proof verified in an earlier attempt and only its follow-up failed.
        // The executor's consume compare-and-swap still guarantees a single dispatch.
      } else if (head === "expired") {
        return refusal(410, "decide_expired", "REMOTE: that device decision expired before it was proved. Nothing was done.");
      } else {
        return refusal(409, "decide_not_pending", "REMOTE: that device decision is no longer waiting. Nothing was done.");
      }
      let executed: Awaited<ReturnType<NonNullable<RemoteDeps["executeDeviceDecide"]>>>;
      try {
        executed = await this.deps.executeDeviceDecide({ pending_id: pendingId, deviceId: device.device_id });
      } catch {
        await this.auditBestEffort(session, "decide", "resumable:dispatch_failed", finishNow);
        return refusal(503, "decide_unavailable", "REMOTE: the decision could not be completed. Retry the same finish to resume it; it will not be applied twice.");
      }
      const outcomeBody = {
        ok: executed.ok,
        code: executed.code,
        message: executed.message,
        operation: executed.operation ?? descriptor.operation_id,
        pending_id: pendingId,
      };
      const outcome: DeviceDecideOutcome = {
        pending_id: pendingId,
        tenant: this.deps.tenant,
        device_id: device.device_id,
        status: executed.status,
        body: outcomeBody,
        recorded_at: new Date(finishNow).toISOString(),
      };
      const recording = await addDeviceDecideOutcome(this.deps.store, outcome);
      if (!recording.recorded) {
        if (recording.existing !== null && recording.existing.tenant === this.deps.tenant && (recording.existing.device_id === undefined || recording.existing.device_id === device.device_id)) {
          return json(recording.existing.status, recording.existing.body);
        }
        // No durable receipt exists, so no durable result is reported: the retry reconciles
        // through the executor's idempotent replay instead of dispatching twice.
        await this.auditBestEffort(session, "decide", "resumable:outcome_unrecorded", finishNow);
        return refusal(503, "decide_unavailable", "REMOTE: the decision outcome could not be recorded, so this result is not durable. Retry the same finish to reconcile it; the keeper will not apply it twice.");
      }
      await this.auditBestEffort(session, "decide", executed.ok ? `executed:${outcomeBody.operation}` : `refused:${executed.code}`, finishNow);
      return json(executed.status, outcomeBody);
    });
  }

  /**
   * A remote audit that must never mask the authoritative answer: start and finish already
   * hold a durable pending/outcome record when they audit, so an audit insert failure is
   * reported separately (console, no payloads) instead of hiding a saved result behind 500.
   */
  private async auditBestEffort(session: ResolvedSession, action: string, outcome: string, now: number): Promise<void> {
    try {
      await this.audit(session, action, outcome, now);
    } catch (error) {
      console.error(`REMOTE: decide audit failed (${outcome}): ${error instanceof Error ? error.name : "unknown"}`);
    }
  }

  /** The phone's home: the same canonical reads the cockpit makes, shaped for a narrow screen. */
  private async snapshot(session: ResolvedSession): Promise<unknown> {
    const data = await this.deps.workspace();
    const chrome = await this.deps.chrome();
    const device = (await listDevices(this.deps.store, this.deps.tenant)).find((candidate) => candidate.device_id === session.session.deviceId) ?? null;
    const moves: readonly WorkspaceMove[] = chrome.moves;
    return {
      schema: REMOTE_SCHEMA,
      position: await this.deps.position(),
      device: device === null ? null : { label: device.label, paired_at: device.created_at, last_seen: device.last_seen },
      status: chrome.status,
      open_case: chrome.openCase,
      frame: { frame_id: data.frame.frame_id, revision: data.frame.revision },
      actions: data.view.actions
        .filter((action) => action.posture === "offered" && action.affordance === "available")
        .map((action) => ({ action_id: action.action_id, label: action.label, operation: action.operation, consequential: action.consequential })),
      decisions: moves.filter((move) => move.approval_id !== null && move.decided.state === "awaiting"),
      // The Workbench link works only for the operator's own passkey, so no other phone is offered it.
      decide_cards: this.deps.decideCards === undefined ? [] : (await this.deps.decideCards()).map((card) => {
        if (card.agent === undefined || (device !== null && roleOf(device) === "operator")) return card;
        const { href: _href, ...agent } = card.agent;
        return { ...card, agent };
      }),
      moves: moves.slice(0, 20),
    };
  }

  /**
   * Server-sent events. A record write (a case, a skip) does not move the event store, so the change
   * signal is the store position plus a digest of the cockpit state the phone shows; `id` carries both,
   * and a reconnect with the same `Last-Event-ID` is not told again. A revoked session is told so and
   * the stream closes. A heartbeat every 5s keeps a quiet stream under Bun's 10s idle timeout.
   */
  private events(request: Request, session: ResolvedSession): Response {
    const encoder = new TextEncoder();
    let sent = request.headers.get("last-event-id") ?? "";
    let timer: ReturnType<typeof setInterval> | null = null;
    let beat = 0;
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        const write = (text: string) => controller.enqueue(encoder.encode(text));
        const tick = async () => {
          const current = await this.sessionOf(request);
          if (current === null || current.session.sid !== session.session.sid) {
            write("event: revoked\ndata: {}\n\n");
            if (timer !== null) clearInterval(timer);
            controller.close();
            return;
          }
          beat += 1;
          const position = await this.deps.position();
          const digest = createHash("sha256").update(JSON.stringify(await this.deps.chrome())).digest("hex").slice(0, 16);
          // The decide-cards marker is local-store facts only (lessons, holds, decisions), so
          // a proposed lesson or released hold signals the phone without the tick rereading
          // every case from the keeper.
          const decideMarker =
            this.deps.decideCardsMarker === undefined ? "" : await this.deps.decideCardsMarker().catch(() => "unavailable");
          const marker = `${position}-${digest}-${decideMarker}`;
          if (marker !== sent) {
            sent = marker;
            write(`id: ${marker}\nevent: state\ndata: ${JSON.stringify({ position })}\n\n`);
          } else if (beat % 5 === 0) {
            write(": heartbeat\n\n");
          }
        };
        write("retry: 1000\n\n");
        void tick();
        timer = setInterval(() => void tick().catch(() => undefined), 1000);
      },
      cancel: () => {
        if (timer !== null) clearInterval(timer);
      },
    });
    return new Response(stream, { headers: { ...SECURITY_HEADERS, "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" } });
  }

  /** One command at a time through the commit path: a second submission sees the frame the first one moved. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.commitChain.then(work, work);
    this.commitChain = run.catch(() => undefined);
    return run;
  }

  /** One command: validated, dedup'd by command id (also while the first is in flight), and answered with its distinct claims. */
  private async command(request: Request, session: ResolvedSession, now: number): Promise<Response> {
    const sid = session.session.sid;
    if (!this.limiter.allow(`command:${sid}`, 60, 60_000, now)) return refusal(429, "rate_limited", "REMOTE: too many commands, wait a minute");
    const body = await bodyOf(request);
    const commandId = typeof body?.command_id === "string" ? body.command_id : "";
    if (!COMMAND_ID.test(commandId)) return refusal(400, "invalid_argument", "REMOTE: command_id must be a UUID");
    // The actor is the session's, from the durable operator record and the configured mapping. A request that
    // names one is refused outright rather than quietly ignored.
    const named = reservedActorField(body);
    if (body !== null && named !== null) return refusal(400, "forbidden_field", `REMOTE: a request cannot name its own actor (${named}); the actor comes from the signed-in session`);
    const perSession = this.commands.get(sid) ?? new Map<string, Promise<{ readonly status: number; readonly body: unknown }>>();
    this.commands.set(sid, perSession);
    const seen = perSession.get(commandId);
    if (seen !== undefined) {
      const replay = await seen;
      return json(replay.status, replay.body);
    }
    let settle!: (value: { readonly status: number; readonly body: unknown }) => void;
    perSession.set(commandId, new Promise((resolve) => (settle = resolve)));
    const reply = async (status: number, accepted: boolean, outcome: Outcome) => {
      const payload = { command_id: commandId, received: true, accepted, outcome };
      settle({ status, body: payload });
      return json(status, payload);
    };
    try {
      return await this.execute(body, session, now, reply);
    } catch (error) {
      perSession.delete(commandId);
      settle({ status: 500, body: { command_id: commandId, received: true, accepted: false, outcome: { state: "refused", code: "internal", message: "REMOTE: the command could not be completed" } } });
      throw error;
    }
  }

  private async execute(body: Record<string, unknown> | null, session: ResolvedSession, now: number, reply: (status: number, accepted: boolean, outcome: Outcome) => Promise<Response>): Promise<Response> {
    const who = this.callerOf(session);
    const kind = body?.kind;
    const namedKind = typeof kind === "string" ? kind : "";
    // The command route is a dispatcher: the phone names a kind, and the catalog says which
    // operation that kind performs. A kind or a pair the catalog does not list is Px and is
    // refused before any effect runs (R3-01, R3-02).
    const phase = typeof body?.phase === "string" ? body.phase : null;
    let resolved: { readonly operation: string; readonly class: string; readonly fields: readonly string[]; readonly refusal: FrozenRefusal | null } | null;
    try {
      resolved = this.deps.resolveCommand(namedKind, phase);
    } catch (error) {
      return reply(503, false, { state: "refused", code: "unavailable", message: `REMOTE: the identity catalog could not be loaded, so nothing was done (${error instanceof Error ? error.message : String(error)}).` });
    }
    if (resolved === null) {
      const message = namedKind === "settle" ? "REMOTE: that settlement is not one Horizon knows. Nothing was done." : "REMOTE: that command is not one Horizon knows. Nothing was done.";
      return reply(400, false, { state: "refused", code: "px", message });
    }
    const operation = resolved.operation;
    // Containment: a device credential may not reach a governed row. A governed row needs the
    // operation-bound pending record, the protected confirmation and its own A3-UV evidence, and
    // the remote path has none of them: the phone's credential proves which enrolled device is
    // at the route, never which person is holding it. The command is refused rather than
    // downgraded to something the device's session can do on its own (R3-01, R4-02).
    //
    // The refusal the catalog states is the refusal the command answers with (R5-01). The class
    // check below stays as a backstop for a catalog that stopped refusing a governed row: a row
    // this route cannot support is refused, never run.
    if (resolved.refusal !== null) {
      // A governed row is refused because the protected confirmation cannot exist on the phone. A
      // P0/P1 row is refused for its own stated reason — the commit row's is the missing
      // device-attributed delegation — and answers in the catalog's own words (R5-03).
      const governed = resolved.class === "P2" || resolved.class === "P3";
      await this.audit(session, namedKind, governed ? "refused:no_protected_confirmation_path" : `refused:catalog:${resolved.operation}`, now);
      return reply(
        403,
        false,
        governed
          ? { state: "refused", code: "no_protected_confirmation_path", message: "REMOTE: that action can only be taken on the desktop, where the confirmation is protected. Nothing was done." }
          : { state: "refused", code: "refused", message: refusalWords(resolved.refusal) },
      );
    }
    if (resolved.class === "P2" || resolved.class === "P3") {
      await this.audit(session, namedKind, "refused:no_protected_confirmation_path", now);
      return reply(403, false, { state: "refused", code: "no_protected_confirmation_path", message: "REMOTE: that action can only be taken on the desktop, where the confirmation is protected. Nothing was done." });
    }
    // The body has a closed vocabulary: the dispatch envelope plus the fields the resolved
    // operation's schema names. A field nothing names is refused rather than ignored, so a
    // caller never believes an unnamed field was read (R4-07).
    const extra = unknownField(body, ["command_id", "kind", "phase", ...resolved.fields]);
    if (extra !== null) {
      await this.audit(session, namedKind, `refused:unknown_field:${extra}`, now);
      return reply(400, false, { state: "refused", code: "unknown_field", message: `REMOTE: that command does not take ${extra}. Nothing was done.` });
    }
    if (operation === "device.case.open") {
      const check = checkPurpose(body?.purpose);
      if (!check.ok) return reply(400, false, { state: "refused", code: check.code, message: check.code === "empty" ? "Write the purpose in one line." : "The purpose is longer than 200 characters." });
      const opened = await this.deps.openCase(check.purpose, who, this.attributionOf(session));
      if (!opened.ok) {
        await this.audit(session, "open_case", `refused:${opened.code}`, now);
        return reply(opened.code === "keeper_unavailable" || opened.code === "unreachable" ? 503 : 409, false, { state: "refused", code: opened.code, message: opened.message });
      }
      await this.audit(session, "open_case", "accepted", now);
      return reply(200, true, { state: "done", receipt: null });
    }
    if (operation === "device.surface.intent.commit") {
      return this.serial(async () => {
        const data = await this.deps.workspace();
        if (body?.frame_id !== data.frame.frame_id || String(body?.frame_revision) !== String(data.frame.revision)) {
          return reply(409, false, { state: "refused", code: "stale_surface", message: "The desktop has moved on. Refresh the phone and choose again." });
        }
        const action = data.view.actions.find((candidate) => candidate.action_id === body?.action_id);
        if (action === undefined || action.posture !== "offered" || action.affordance !== "available") {
          return reply(409, false, { state: "refused", code: "not_available", message: "That move is no longer available." });
        }
        const intentId = randomUUID();
        const result = await this.deps.commitAction(action.action_id, intentId, who, this.attributionOf(session));
        if (!result.ok && result.code !== "awaiting_authority") {
          await this.audit(session, "commit", `refused:${result.code}`, now);
          return reply(409, false, { state: "refused", code: result.code, message: result.message });
        }
        const receipt = (await this.deps.chrome(intentId)).receipt;
        await this.audit(session, "commit", result.ok ? "accepted" : "awaiting", now);
        return reply(200, true, { state: result.ok ? "done" : "waiting", intent_id: intentId, receipt });
      });
    }
    if (operation === "device.settlement.observe" || operation === "device.settlement.rule" || operation === "horizon.settlement.observe" || operation === "horizon.settlement.rule") {
      // Unreachable while the catalog holds: the settlement rows the phone's command selects are
      // device-credential rows, and a device credential may not reach a governed row. The branch
      // is kept as a backstop so a catalog that drifted back to the shared rows still refuses the
      // settlement rather than calling SEA-Forge's final settlement from a device session.
      return reply(403, false, { state: "refused", code: "no_protected_confirmation_path", message: "REMOTE: that action can only be taken on the desktop, where the confirmation is protected. Nothing was done." });
    }
    return reply(400, false, { state: "refused", code: "px", message: "REMOTE: that command is not one Horizon knows. Nothing was done." });
  }

  private async audit(session: ResolvedSession, action: string, outcome: string, now: number): Promise<void> {
    await auditRemote(this.deps.store, { tenant: this.deps.tenant, operator: session.session.operatorId, device_id: session.session.deviceId ?? session.session.sid, action, outcome, at: new Date(now).toISOString() });
  }

}
