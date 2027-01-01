/** SEA-Forge's say about enrolling a phone: what is asked, and that only a plain, verified yes counts. */
import { describe, expect, test } from "bun:test";
import { createMemoryStore } from "@godspeedai/cognate-store-memory";
import type { AuthorityRequestEnvelope, GovernanceDecision } from "@godspeedai/cognate-runtime-bun";
import { ENROLMENT_RESOURCE, enrolmentDecision, enrolmentRequest, seaForgeEnrolment } from "../src/adapters/sea-forge-enrolment.ts";
import { ENROLMENTS_COLLECTION, ENROLMENT_WINDOW_MS, EnrollmentAuthority, P3_DECISIONS_COLLECTION, type EnrolmentRequest, type P3Authority } from "../src/remote/enrollment.ts";

const YES: GovernanceDecision = { disposition: "allow", reason: "policy", decisionRef: "dec-1", decisionVerified: true };
const ASKED = { tenant: "t", operator: "sam", operationId: "device.pair", operationDigest: Buffer.alloc(32, 7).toString("base64url"), pendingId: "p-1" };
const REQUEST = { tenant: "t", operator: "sam", credentialId: "c", publicKey: "k", counter: 0, label: "Phone", replaces: [] } as unknown as EnrolmentRequest;

describe("what is asked", () => {
  test("it has a kind of its own, and names the operator, the desk and the exact digest", () => {
    const envelope = enrolmentRequest(ASKED, "world:x@sha256:1", new Date()), asked = envelope.extensions["godspeed.authority_request"];
    expect(asked.operation_kind).toBe("device_enrollment");
    expect(asked.resource_id).toBe(ENROLMENT_RESOURCE);
    expect(asked.claims).toEqual({ operation_digest: `sha256:${"07".repeat(32)}`, pending_id: "p-1" });
    expect(JSON.stringify(envelope)).toContain("actor:t/sam");
  });
  test("something that is no digest is never sent", async () => {
    let sent = 0;
    const answer = await seaForgeEnrolment({ requestDecision: async () => (sent++, YES) }, "w").decide({ ...ASKED, operationDigest: "short" });
    expect([answer.decision, sent]).toEqual(["unavailable", 0]);
  });
});

describe("only a plain, verified yes counts", () => {
  test("yes", () => expect(enrolmentDecision(YES)).toEqual({ decision: "approved", decisionId: "dec-1" }));
  for (const [what, change] of Object.entries({
    denied: { disposition: "deny" }, "to be approved by somebody": { disposition: "escalate" }, unknown: { disposition: "unknown" }, boundary: { disposition: "boundary" },
    "constrained allow": { disposition: "constrained_allow" }, degraded: { disposition: "degraded" }, unverified: { decisionVerified: false }, "not said to be verified": { decisionVerified: undefined },
    constrained: { constraints: [{ type: "timeout_secs", value: "1" }] }, "with compensating controls": { compensatingControls: ["x"] }, "without a decision": { decisionRef: undefined },
  })) test(`${what}: no`, () => expect(enrolmentDecision({ ...YES, ...change } as GovernanceDecision).decision).toBe("unavailable"));
});

describe("nothing is held without it", () => {
  const ask = async (p3: P3Authority, clock = () => Date.now()) => {
    const store = createMemoryStore(), outcome = await new EnrollmentAuthority(store, clock, p3).request(REQUEST);
    return { outcome, held: (await store.listRecords(ENROLMENTS_COLLECTION, {})).length, decided: (await store.listRecords(P3_DECISIONS_COLLECTION, {})).length };
  };
  const answering = (requestDecision: (e: AuthorityRequestEnvelope) => Promise<GovernanceDecision>) => seaForgeEnrolment({ requestDecision }, "w");
  test("a yes holds the request and keeps the decision", async () => expect(await ask(answering(async () => YES))).toMatchObject({ outcome: { ok: true }, held: 1, decided: 1 }));
  test("a no, an error and silence hold nothing", async () => {
    for (const p3 of [answering(async () => ({ ...YES, disposition: "deny" })), answering(async () => { throw new Error("gone"); })]) expect(await ask(p3)).toMatchObject({ outcome: { ok: false, code: "authority_unavailable" }, held: 0, decided: 0 });
  });
  test("a yes that comes after the request ended holds nothing", async () => {
    let now = Date.now();
    expect(await ask(answering(async () => { now += ENROLMENT_WINDOW_MS + 1; return YES; }), () => now)).toMatchObject({ outcome: { ok: false, code: "authority_unavailable" }, held: 0, decided: 0 });
  });
});
