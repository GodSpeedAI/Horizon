/**
 * SEA-Forge decides whether a device may be enrolled (contracts/identity/v1/operations.yaml, device.pair).
 *
 * The request has an operation kind of its own, `device_enrollment`. A policy rule that allows every capability
 * therefore never allows a phone, and a SEA-Forge that does not know the kind refuses it. The request names the
 * operator, this desk and the digest of exactly what would be enrolled.
 *
 * Only a plain allow whose signed ledger proof verified counts. Everything else enrols nothing: a deny, an
 * escalation, an allow with conditions Horizon does not carry out, an unverified answer, silence, an error.
 */
import { buildAuthorityRequest, type AuthorityRequestEnvelope, type GovernanceDecision, type GovernedOperation } from "@godspeedai/cognate-runtime-bun";
import type { P3Authority, P3Decision } from "../remote/enrollment.ts";

/** The resource a SEA-Forge policy names to let phones be enrolled at this product's desk. */
export const ENROLMENT_RESOURCE = "horizon:desk";

export interface DecisionClient {
  requestDecision(envelope: AuthorityRequestEnvelope): Promise<GovernanceDecision>;
}

export function enrolmentRequest(input: Parameters<P3Authority["decide"]>[0], worldRef: string, now: Date): AuthorityRequestEnvelope {
  const digest = Buffer.from(input.operationDigest, "base64url");
  if (digest.length !== 32) throw new Error("the operation digest is not a SHA-256 digest");
  const operation = {
    kind: "capability",
    request: { operation: "invoke", actor: { id: input.operator }, tenant: input.tenant, scopeId: input.pendingId, capability: { id: ENROLMENT_RESOURCE }, providerId: "horizon", correlationId: input.pendingId },
    claims: { operation_digest: `sha256:${digest.toString("hex")}`, pending_id: input.pendingId },
  } as unknown as GovernedOperation;
  const { envelope } = buildAuthorityRequest(operation, worldRef, now);
  const asked = envelope.extensions["godspeed.authority_request"];
  return { ...envelope, extensions: { ...envelope.extensions, "godspeed.authority_request": { ...asked, operation_kind: "device_enrollment", operation_name: input.operationId } } };
}

/** What the answer comes to. Kept apart from the asking, so that every shape of answer can be tried. */
export function enrolmentDecision(answer: GovernanceDecision): P3Decision {
  const no = (reason: string): P3Decision => ({ decision: "unavailable", reason });
  if (answer.disposition !== "allow") return no(`SEA-Forge did not allow this phone: ${answer.reason}`);
  if (answer.decisionVerified !== true) return no("SEA-Forge's answer could not be verified, so the phone was not enrolled.");
  if ((answer.constraints?.length ?? 0) > 0 || (answer.compensatingControls?.length ?? 0) > 0) return no("SEA-Forge allowed this phone only under conditions that Horizon cannot carry out.");
  if (!answer.decisionRef) return no("SEA-Forge's answer names no decision, so the phone was not enrolled.");
  return { decision: "approved", decisionId: answer.decisionRef };
}

export function seaForgeEnrolment(client: DecisionClient, worldRef: string, now: () => Date = () => new Date()): P3Authority {
  return {
    decide: async (input) => {
      try {
        return enrolmentDecision(await client.requestDecision(enrolmentRequest(input, worldRef, now())));
      } catch (error) {
        return { decision: "unavailable", reason: `SEA-Forge could not be asked: ${error instanceof Error ? error.message : String(error)}` };
      }
    },
  };
}
