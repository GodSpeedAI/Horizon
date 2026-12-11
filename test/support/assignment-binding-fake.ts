/**
 * Test support: a stateful fake of SEA's record-only delegate admission
 * (`assignment_delegate_admit`, #226 L1) and its joined binding read
 * (`assignment_binding_get`), shared by the socket fakes. Admission writes a
 * link, an admitted run record and a binding with one digest; re-admission
 * with the identical approval and delegate principal reuses the recorded
 * binding, a changed one is refused `ASSIGNMENT_APPROVAL_MISMATCH`. Tests may
 * tamper with the stored records to prove the desk verifies what it reads.
 */
import { createHash } from "node:crypto";

export interface FakeBindingRecord {
  /** Fingerprint of {approval, instruction, delegate_principal, episode_ref key} as first admitted. */
  readonly fingerprint: string;
  /** The raw binding record admission returns (`AdmissionResult.binding`). */
  readonly binding: Record<string, unknown>;
  /** The joined view the binding read serves (`{case_id, binding}` inner object). */
  readonly joined: Record<string, unknown>;
}

export interface AssignmentBindingFake {
  /** assignment_id -> admitted record. Mutable on purpose: tamper tests edit these. */
  readonly bindings: Map<string, FakeBindingRecord>;
  /** When set, every new admission is refused with this error class/message. */
  refusal: { readonly error_class: string; readonly error: string } | null;
  admit(request: Record<string, any>): Record<string, unknown>;
  get(request: Record<string, any>): Record<string, unknown>;
}

const PRINCIPAL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ASSIGNMENT_ID = /^assign:([^:\s]+):([^:\s]+):([1-9][0-9]*):([1-9][0-9]*)$/;

const refused = (error_class: string, error: string): Record<string, unknown> => ({ ok: false, error_class, error });
/** The effective actor SEA attributes a request to: `on_behalf_of` when presented, else the caller. */
const effectiveActor = (request: Record<string, any>): string => {
  const onBehalf = (request.on_behalf_of as { actor_id?: unknown } | undefined)?.actor_id;
  if (typeof onBehalf === "string" && onBehalf !== "") return onBehalf;
  const actor = (request.actor as { actor_id?: unknown } | undefined)?.actor_id;
  return typeof actor === "string" && actor !== "" ? actor : "operator_local";
};
/** SEA canonicalizes an actor by trimming and lower-casing it before comparing principals. */
const canonical = (value: unknown): string => (typeof value === "string" ? value.trim().toLowerCase() : "");
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

export function createAssignmentBindingFake(): AssignmentBindingFake {
  const bindings = new Map<string, FakeBindingRecord>();
  const seen = new Map<string, { readonly body: string; readonly reply: Record<string, unknown> }>();
  let counter = 0;

  const fake: AssignmentBindingFake = {
    bindings,
    refusal: null,
    admit(request) {
      const { case_id, episode_ref, assignment_id, assignment, instruction, delegate_principal, request_id } = request;
      const bodyOf = (): string => JSON.stringify({ case_id, episode_ref, assignment_id, assignment, instruction, delegate_principal });
      if (request_id !== undefined && request_id !== "") {
        const prior = seen.get(String(request_id));
        if (prior !== undefined) {
          return prior.body === bodyOf() ? { ...prior.reply } : refused("request_id_reused", "request id already used for a different request");
        }
      }
      const remember = (reply: Record<string, unknown>): Record<string, unknown> => {
        if (typeof request_id === "string" && request_id !== "") seen.set(request_id, { body: bodyOf(), reply });
        return reply;
      };

      // Required-field and join validation, mirroring the AdmissionRequest schema.
      if (typeof case_id !== "string" || case_id === "" || typeof assignment_id !== "string" || typeof instruction !== "string" || instruction.trim() === "" || typeof delegate_principal !== "string" || typeof request_id !== "string" || request_id === "") {
        return remember(refused("SCHEMA_INVALID", "assignment_delegate_admit requires case_id, episode_ref, assignment_id, assignment, instruction, delegate_principal and request_id"));
      }
      const parts = ASSIGNMENT_ID.exec(assignment_id);
      const episodeKey = episode_ref as { case_id?: unknown; plan_item_id?: unknown; n?: unknown; kind?: unknown } | undefined;
      if (!parts || typeof episodeKey?.case_id !== "string" || typeof episodeKey?.plan_item_id !== "string" || typeof episodeKey?.n !== "number" || (episodeKey?.kind !== "evaluated" && episodeKey?.kind !== "exploratory")) {
        return remember(refused("SCHEMA_INVALID", "assignment_id or episode_ref is malformed"));
      }
      if (parts[1] !== case_id || parts[2] !== episodeKey.plan_item_id || Number(parts[3]) !== episodeKey.n || episodeKey.case_id !== case_id) {
        return remember(refused("SCHEMA_INVALID", "assignment_id does not join the case, step and episode it names"));
      }
      if (!PRINCIPAL.test(delegate_principal)) {
        return remember(refused("SCHEMA_INVALID", "delegate_principal is not a provisionable actor id"));
      }
      const approval = assignment as { domain_meaning?: unknown; context_refs?: unknown; budget?: unknown } | undefined;
      if (typeof approval?.domain_meaning !== "string" || approval.domain_meaning.trim() === "" || !Array.isArray(approval?.context_refs) || !Array.isArray(approval?.budget) || approval.budget.length !== 5) {
        return remember(refused("ASSIGNMENT_APPROVAL_INVALID", "the assignment approval is missing its domain meaning, context refs or five-currency budget"));
      }
      if (fake.refusal !== null) return remember(refused(fake.refusal.error_class, fake.refusal.error));

      const fingerprint = sha256(bodyOf());
      const existing = bindings.get(assignment_id);
      if (existing !== undefined) {
        if (existing.fingerprint !== fingerprint) {
          return remember(refused("ASSIGNMENT_APPROVAL_MISMATCH", "the re-admission's approval or delegate differs from the recorded binding"));
        }
        const binding = existing.binding;
        return remember({
          outcome: "admitted",
          case_id,
          assignment_id,
          episode_ref: (binding.assignment as { episode_ref: string }).episode_ref,
          binding,
          link_id: binding.link_id,
          run_id: binding.run_id,
          binding_digest: binding.binding_digest,
          reused: true,
        });
      }

      counter += 1;
      const linkId = `link-${counter}`;
      const runId = `sea-run-${counter}`;
      const now = new Date();
      const episodeRef = `episode:${case_id}:${episodeKey.plan_item_id}:${episodeKey.n}@sha256:${sha256(`${assignment_id}:${instruction}`)}`;
      const brief = {
        instruction,
        adoptable_problem: "The problem the frozen case names for this step.",
        domain_meaning: approval.domain_meaning,
        context_refs: approval.context_refs,
      };
      const composed = {
        assignment_id,
        case_id,
        step_id: episodeKey.plan_item_id,
        n: episodeKey.n,
        k: Number(parts[4]),
        episode_ref: episodeRef,
        brief,
        budget: approval.budget,
        issued_at: now.toISOString(),
      };
      const binding_digest = sha256(JSON.stringify({ assignment_id, episode_ref: episodeRef, brief, budget: approval.budget, link_id: linkId, run_id: runId }));
      const binding: Record<string, unknown> = {
        version: 1,
        assignment: composed,
        link_id: linkId,
        run_id: runId,
        world_ref: `world:horizon@sha256:${sha256(worldFrom(case_id))}`,
        episode_kind: episodeKey.kind,
        binding_digest,
        recorded_at: now.toISOString(),
      };
      const link = {
        link_id: linkId,
        case_id,
        episode_ref: episodeRef,
        assignment_id,
        delegator: effectiveActor(request),
        gateway_actor: null,
        delegate: delegate_principal,
        issued_at: now.toISOString(),
        expires_at: new Date(now.getTime() + 8 * 3600_000).toISOString(),
      };
      const run = { run_id: runId, case_id, episode_ref: episodeRef, verb: "assignment_delegate_admit", role: "executor", actor: delegate_principal, link_id: linkId, started_at: now.toISOString() };
      const joined: Record<string, unknown> = {
        case_id,
        episode_key: { case_id, plan_item_id: episodeKey.plan_item_id, n: episodeKey.n },
        assignment: composed,
        link_id: linkId,
        run_id: runId,
        world_ref: binding.world_ref,
        episode_kind: episodeKey.kind,
        binding_digest,
        version: 1,
        recorded_at: binding.recorded_at,
        link,
        run,
      };
      bindings.set(assignment_id, { fingerprint, binding, joined });
      return remember({ outcome: "admitted", case_id, assignment_id, episode_ref: episodeRef, binding, link_id: linkId, run_id: runId, binding_digest, reused: false });
    },
    get(request) {
      const record = bindings.get(String(request.assignment_id ?? ""));
      // The hidden answer: an unknown assignment (or a case it does not join) reads as absent —
      // and so does a read by anyone but the link's delegate or delegator, the effective actor
      // SEA resolves (`on_behalf_of` included), exactly as the real keeper serves it.
      if (record === undefined || (record.binding.assignment as { case_id: string }).case_id !== request.case_id) {
        return refused("not_found", "unknown assignment binding");
      }
      const link = record.joined.link as { delegate?: unknown; delegator?: unknown } | undefined;
      const viewer = canonical(effectiveActor(request));
      if (viewer === "" || (viewer !== canonical(link?.delegator) && viewer !== canonical(link?.delegate))) {
        return refused("not_found", "unknown assignment binding");
      }
      return { case_id: request.case_id, binding: record.joined };
    },
  };
  return fake;
}

const worldFrom = (caseId: string): string => `world:horizon:${caseId}`;
