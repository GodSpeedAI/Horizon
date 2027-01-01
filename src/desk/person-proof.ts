/**
 * Proof that a person, not script in the page, is doing a consequential thing on the desk.
 *
 * A paired session cookie and the absence of an agent label prove nothing: script in the page has the first and can leave out
 * the second. So a hand off, a decision and an authorization ask this one function, which accepts only what script cannot make:
 *
 * - In the desktop app, its own native dialog (desktop-confirm), whatever passkeys exist: the webview may have no WebAuthn.
 * - With a desk passkey enrolled, a WebAuthn assertion with user verification. Its challenge is server-issued, works once,
 *   expires and is bound to the operation and its parameters: a proof for one cannot confirm another.
 * - Otherwise, the code shown on the Horizon terminal (pending-confirmations). Never nothing.
 *
 * The answer is null when the person has proved it, else the response to send instead. Nothing has been done in that case.
 *
 * What it cannot do: the passkey prompt names the site, not the operation. Script that controls the page can show one thing and
 * ask the person to tap for another. The terminal code is shown beside the operation in the server's own words.
 */
import { createHash } from "node:crypto";
import { assertionOptions, verifyAssertion, type IdentityService } from "@godspeedai/cognate-identity";
import type { DurableStore } from "@godspeedai/cognate-events";
import { applyConfirmed, confirmWithProof, describe, openAwaitingProof, operationDigest } from "../capabilities/pending-confirmations.ts";
import { listDevices, roleOf, updateDevice, type RemoteDevice } from "../capabilities/remote-records.ts";

/** Where the assertion travels, so no operation's body schema changes. JSON of `{ pending_id, credential }`, all base64url. */
export const PROOF_HEADER = "x-horizon-person-proof";
/** The label desk enrolment writes. Only those passkeys are bound to `localhost`, where the desk can ask for them. */
export const DESK_PASSKEY_LABEL = "Operator passkey (desk)";
export const PASSKEY_WORDS = "Confirm with your passkey. Nothing was changed yet.";
export const PROOF_REFUSED_WORDS = "That passkey confirmation was not for this, was already used, or did not verify. Nothing was done. Press the button again.";

export interface PersonAsk {
  readonly operationId: string;
  /** Everything the effect depends on. The proof, or the code, covers exactly these. */
  readonly params: Readonly<Record<string, unknown>>;
  /** The operation in the person's words, shown beside the terminal code. */
  readonly what: string;
}

export type RequirePerson = (request: Request, ask: PersonAsk) => Promise<Response | null>;

export interface PersonProofPorts {
  readonly store: DurableStore;
  readonly tenant: string;
  /** Who records the confirmation. */
  readonly operator: string;
  readonly identity: IdentityService;
  readonly identityTenant: string;
  /** The operator id the desk passkeys are enrolled for. */
  readonly desktopOperator: string;
  readonly now: () => Date;
  /** The terminal confirmation: null once the person typed the code, else what to answer while it waits. */
  readonly terminal: (ask: PersonAsk) => Promise<Response | null>;
  /** True when the desktop shell can show its dialog, which `terminal` then uses. */
  readonly native: () => boolean;
}

const challengeOf = (pendingId: string, digest: string): Uint8Array =>
  new Uint8Array(createHash("sha256").update(`horizon-person\n${pendingId}\n${digest}`).digest());

const headers = { "cache-control": "no-store" };

export function personProof(ports: PersonProofPorts): RequirePerson {
  /** The desk passkeys that are live in the ledger and in the identity service. */
  async function passkeys(): Promise<(RemoteDevice & { readonly identity_sign_count: number })[]> {
    const ledger = (await listDevices(ports.store, ports.tenant)).filter((d) => roleOf(d) === "operator" && d.revoked_at === null && d.label === DESK_PASSKEY_LABEL);
    if (ledger.length === 0) return [];
    const known = (await ports.identity.listDevices(ports.identityTenant, ports.desktopOperator)).filter((d) => d.revokedAt === null);
    return ledger.flatMap((d) => {
      const match = known.find((k) => k.credentialId === d.credential_id);
      return match === undefined ? [] : [{ ...d, identity_sign_count: match.signCount }];
    });
  }

  const refused = (status = 403): Response => Response.json({ ok: false, outcome: "proof_refused", code: "proof_refused", message: PROOF_REFUSED_WORDS }, { status, headers });

  return async (request, ask) => {
    const host = request.headers.get("host") ?? "";
    if (ports.native()) return ports.terminal(ask);
    const held = await passkeys();
    // A desk passkey works only at localhost, and a browser sets Host itself. Elsewhere the terminal is asked.
    if (held.length === 0 || !host.startsWith("localhost:")) return ports.terminal(ask);

    const given = request.headers.get(PROOF_HEADER);
    const now = ports.now();
    if (given === null) {
      const opened = await openAwaitingProof(ports.store, { tenant: ports.tenant, operator: ports.operator, operationId: ask.operationId, params: ask.params, now });
      const options = assertionOptions({ challenge: challengeOf(opened.pending_id, opened.operation_digest), rpId: "localhost", credentialIds: held.map((d) => d.credential_id) });
      return Response.json({ ok: false, outcome: "passkey_required", code: "passkey_required", pending_id: opened.pending_id, options, message: PASSKEY_WORDS }, { status: 409, headers });
    }

    let proof: { pending_id?: unknown; credential?: Parameters<typeof verifyAssertion>[0] & { id?: unknown } } | null;
    try {
      proof = JSON.parse(given) as typeof proof;
    } catch {
      return refused();
    }
    const pendingId = proof?.pending_id;
    const credential = proof?.credential;
    if (typeof pendingId !== "string" || typeof credential !== "object" || credential === null) return refused();
    const descriptor = await describe(ports.store, pendingId);
    if (descriptor === null || descriptor.operator !== ports.operator || descriptor.operation_id !== ask.operationId || descriptor.operation_digest !== operationDigest(ask.operationId, ask.params)) return refused();
    const device = held.find((d) => d.credential_id === credential.id);
    if (device === undefined) return refused();
    let signCount = device.sign_count;
    const confirmed = await confirmWithProof(ports.store, { tenant: ports.tenant, pendingId, now, reason: "a user-verified desk passkey" }, async () => {
      const verified = await verifyAssertion(credential, {
        challenge: challengeOf(pendingId, descriptor.operation_digest),
        origin: `http://${host}`,
        rpId: "localhost",
        publicKey: device.public_key,
        signCount: Math.max(device.sign_count, device.identity_sign_count),
      });
      signCount = verified.signCount;
    });
    if (!confirmed.ok) return refused(confirmed.code === "expired" ? 410 : 403);
    if (!(await applyConfirmed(ports.store, pendingId, now, "consumed by the operation"))) return refused();
    await updateDevice(ports.store, device.device_id, { sign_count: signCount, last_seen: now.toISOString() });
    return null;
  };
}
