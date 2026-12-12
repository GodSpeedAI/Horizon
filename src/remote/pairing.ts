/**
 * Horizon's pairing generation wrapper over the canonical pairing in `@godspeedai/cognate-identity`
 * (#141 S1). The canonical `Pairing` owns the single-use five-minute secret (only its SHA-256
 * verifier is kept) and the two-minute challenge store; this wrapper adds the two things Horizon
 * needs that the canonical surface deliberately does not provide:
 *
 * - a generation counter persisted on the durable device ledger, so a restart can restore the
 *   generation of the still-active phone instead of revoking it (#141 S2/R6), and
 * - the plain secret held in memory so the desktop panel can redisplay the same link until it is
 *   redeemed, expires or is replaced (the canonical secret is returned once and never retained).
 *
 * `refresh` moves this generation (revoking every prior link, credential and session); `invite`
 * issues a new secret under the current generation without moving it. Both delegate to the
 * canonical refresh, which also drops outstanding challenges.
 */
import {
  Pairing as CanonicalPairing,
  type ChallengeKind,
  type PairingSubject,
  type RedeemResult as CanonicalRedeemResult,
} from "@godspeedai/cognate-identity";

export { CHALLENGE_TTL_MS, PAIRING_TTL_MS, type ChallengeKind } from "@godspeedai/cognate-identity";

export type RedeemResult =
  | { readonly ok: true; readonly ticket: string; readonly challenge: Uint8Array; readonly expiresAt: number }
  | { readonly ok: false; readonly reason: "off" | "used" | "expired" | "invalid" };

export class Pairing {
  /** The ledger generation every link, device credential and session is bound to. Moved by refresh and stop. */
  generation = 0;
  private readonly canonical = new CanonicalPairing();
  private subject: PairingSubject | null = null;
  private secret: string | null = null;
  private expiresAt = 0;

  get isEnabled(): boolean {
    return this.canonical.isEnabled;
  }

  /**
   * Turn remote control on at exactly `generation` — restored from the durable device ledger by the
   * caller on a restart (#141 S2), or the floor above every stored row when nothing is active — and
   * issue a fresh pairing link under it.
   */
  start(now: number, generation: number, subject: PairingSubject): { readonly secret: string; readonly expiresAt: number; readonly generation: number } {
    this.generation = generation;
    this.subject = subject;
    const issued = this.canonical.start(subject, now);
    this.secret = issued.secret;
    this.expiresAt = issued.expiresAt;
    return { secret: issued.secret, expiresAt: issued.expiresAt, generation: this.generation };
  }

  /**
   * A new invitation under the current generation, for another phone. It grants no authority and revokes nothing:
   * the controller still authorizes whatever it enrols. Only a refresh moves the generation.
   */
  invite(now: number): { readonly secret: string; readonly expiresAt: number; readonly generation: number } | null {
    if (!this.isEnabled || this.subject === null) return null;
    const issued = this.canonical.refresh(this.subject, now);
    this.secret = issued.secret;
    this.expiresAt = issued.expiresAt;
    return { secret: issued.secret, expiresAt: issued.expiresAt, generation: this.generation };
  }

  /** A new link and a new generation: every prior link, credential and session stops working. */
  refresh(now: number): { readonly secret: string; readonly expiresAt: number; readonly generation: number } {
    if (this.subject === null) throw new Error("REMOTE: pairing cannot refresh before it has started");
    this.generation += 1;
    const issued = this.canonical.refresh(this.subject, now);
    this.secret = issued.secret;
    this.expiresAt = issued.expiresAt;
    return { secret: issued.secret, expiresAt: issued.expiresAt, generation: this.generation };
  }

  /** Turn remote control off: the generation moves on, so nothing issued before this call is honoured. */
  stop(): void {
    this.generation += 1;
    this.canonical.stop();
    this.secret = null;
    this.expiresAt = 0;
  }

  /** The link the desktop shows, while it is still redeemable. */
  current(now: number): { readonly secret: string; readonly expiresAt: number } | null {
    if (!this.isEnabled || this.secret === null) return null;
    if (this.canonical.pending(now) === null) return null;
    return { secret: this.secret, expiresAt: this.expiresAt };
  }

  /**
   * Redeem a pairing secret. The check and the consumption happen in one synchronous step inside the
   * canonical pairing, so two concurrent redemptions cannot both succeed.
   */
  redeem(secret: unknown, now: number): RedeemResult {
    const result: CanonicalRedeemResult = this.canonical.redeem(secret, now);
    if (!result.ok) return result;
    this.secret = null;
    return { ok: true, ticket: result.ticket, challenge: result.challenge, expiresAt: result.expiresAt };
  }

  /** A fresh single-use challenge for a registration or an assertion, bound to this generation's challenges. */
  issueChallenge(challenge: Uint8Array, kind: ChallengeKind, now: number): string {
    return this.canonical.challenges.issue(challenge, kind, now);
  }

  /** Take a challenge out of the store. It is gone after this call whether or not the caller succeeds. */
  takeChallenge(ticket: unknown, kind: ChallengeKind, now: number): Uint8Array | null {
    return this.canonical.challenges.take(ticket, kind, now);
  }
}
