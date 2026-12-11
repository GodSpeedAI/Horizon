/**
 * Test support: a scripted case keeper for the managed case-open flow (`case_entry_options`, `case_preflight`,
 * `case_commit`, `case_list`, `case_get_overview`, `case_get_horizon`, `approval_list`) on the existing
 * `fakeCaseKeeper` socket fake. `case_commit` keeps the real keeper's request-id discipline: the first body for an
 * id is applied once, an identical resend replays the stored reply, and a changed body under the same id is
 * refused `request_id_reused`. A commit can be made to hang after being applied (the lost-reply case).
 */
import { fakeCaseKeeper, type FakeKeeper, type FakeReply } from "./fake-case-keeper.ts";
import { createAssignmentBindingFake, type AssignmentBindingFake } from "./assignment-binding-fake.ts";

export interface ManagedTemplate {
  readonly template_ref: string;
  readonly description: string;
  readonly parameters: Readonly<Record<string, { readonly type: string; readonly required: boolean }>>;
}

export const PURPOSE_TEMPLATE: ManagedTemplate = {
  template_ref: "purpose-case@0.1.0",
  description: "Purpose-led case",
  parameters: { purpose: { type: "string", required: false } },
};
export const PLAIN_TEMPLATE: ManagedTemplate = { template_ref: "plain-case@0.1.0", description: "Plain case", parameters: {} };

export interface ManagedCase {
  readonly case_id: string;
  readonly template_ref: string;
  readonly params: Readonly<Record<string, string>>;
  readonly created_at: string;
}

export interface ManagedKeeperOptions {
  readonly templates?: readonly ManagedTemplate[];
  /** When set, every preflight answers `ok:false` with these errors. */
  readonly preflightErrors?: readonly string[];
  /** The first applied commit hangs instead of answering (the reply is lost after the write). */
  readonly hangFirstCommit?: boolean;
  /** Every new commit is refused with this error class and message. */
  readonly commitRefusal?: { readonly error_class: string; readonly error: string };
  /** Every new commit answers `rejected_as_stale`. */
  readonly commitStale?: boolean;
  /** New cases park awaiting approval instead of running. */
  readonly commitAwaitingApproval?: boolean;
  /** `case_get_overview` errors, so a case title falls back to its summary (the purpose). */
  readonly overviewErrors?: boolean;
  /** New commits answer a well-formed reply carrying no `case_id` (an unreadable success shape). */
  readonly commitReplyWithoutCaseId?: boolean;
}

export interface ManagedKeeper {
  readonly fake: FakeKeeper;
  readonly socketPath: string;
  readonly cases: readonly ManagedCase[];
  /** Cases actually opened: a replayed or refused commit opens none. */
  readonly opened: () => number;
  /** Change the plan digest later preflights return, as if the template bytes changed since. */
  bumpPlanDigest(): void;
  /** The record-only delegate admission store (`assignment_delegate_admit` / `assignment_binding_get`). */
  readonly assignmentBindings: AssignmentBindingFake;
  stop(): void;
}

const planDigest = (templateRef: string, params: Readonly<Record<string, string>>): string =>
  `sha256:${[...templateRef].reduce((a, c) => a + c.charCodeAt(0), 0)}:${Object.entries(params).map(([k, v]) => `${k}=${v}`).join("&")}`;

export function startManagedKeeper(options: ManagedKeeperOptions = {}): ManagedKeeper {
  const templates = options.templates ?? [PURPOSE_TEMPLATE, PLAIN_TEMPLATE];
  const cases: ManagedCase[] = [];
  const seen = new Map<string, { readonly body: string; readonly reply: Record<string, unknown> }>();
  let counter = 0;
  let planSalt = 0;
  const assignmentBindings = createAssignmentBindingFake();
  let hangLeft = options.hangFirstCommit === true ? 1 : 0;
  const opened = (): number => cases.length;
  const fake = fakeCaseKeeper((request): FakeReply => {
    switch (request.verb) {
      case "case_entry_options":
        return { json: { templates: templates.map((t) => ({ template_ref: t.template_ref, description: t.description, parameters: t.parameters })) } };
      case "case_preflight": {
        const templateRef = String(request.template_ref ?? "");
        const params = (request.params ?? {}) as Record<string, string>;
        if (options.preflightErrors !== undefined) {
          return { json: { ok: false, template_ref: templateRef, errors: [...options.preflightErrors], items: [], precondition: { ref: `template:${templateRef}`, expected_digest: "sha256:template" }, plan_precondition: null } };
        }
        return {
          json: {
            ok: true,
            template_ref: templateRef,
            errors: [],
            items: [{ plan_item_id: "step_1", name: "First step", item_kind: "human_task" }],
            precondition: { ref: `template:${templateRef}`, expected_digest: `sha256:template:${planSalt}` },
            plan_precondition: { ref: `plan:${templateRef}`, expected_digest: `${planDigest(templateRef, params)}:${planSalt}` },
          },
        };
      }
      case "case_commit": {
        const templateRef = String(request.template_ref ?? "");
        const params = (request.params ?? {}) as Record<string, string>;
        const body = JSON.stringify({ template_ref: templateRef, params, policy: request.policy ?? null, preconditions: request.preconditions ?? null });
        const id = String(request.request_id ?? "");
        const prior = seen.get(id);
        if (prior !== undefined) {
          return prior.body === body ? { json: prior.reply } : { json: { error_class: "request_id_reused", error: "request_id already used for a different request" } };
        }
        if (options.commitStale === true) {
          const reply = { outcome: "rejected_as_stale", code: "precondition_failed", changed_records: [{ ref: `plan:${templateRef}`, expected_digest: "sha256:stale", current_digest: "sha256:current" }] };
          seen.set(id, { body, reply });
          return { json: reply };
        }
        if (options.commitRefusal !== undefined) {
          const reply = { error_class: options.commitRefusal.error_class, error: options.commitRefusal.error };
          seen.set(id, { body, reply });
          return { json: reply };
        }
        counter += 1;
        const created: ManagedCase = {
          case_id: `case_managed_${counter}`,
          template_ref: templateRef,
          params,
          created_at: new Date(Date.UTC(2026, 10, 6, 10, counter, 0)).toISOString(),
        };
        cases.push(created);
        const reply = options.commitReplyWithoutCaseId === true ? { ok: true, state: "active", exit_code: 0 } : options.commitAwaitingApproval === true ? { case_id: created.case_id, state: "awaiting_approval", exit_code: 5 } : { case_id: created.case_id, state: "active", exit_code: 0 };
        seen.set(id, { body, reply });
        if (hangLeft > 0) {
          hangLeft -= 1;
          return { hang: true };
        }
        return { json: reply };
      }
      case "case_list":
        return {
          json: {
            cases: cases.map((c) => ({ case_id: c.case_id, case_state: cases.length > 0 && options.commitAwaitingApproval === true ? "awaiting_approval" : "active", summary: c.params.purpose ?? c.template_ref, created_at: c.created_at, closed_at: null })),
            unreadable: [],
          },
        };
      case "case_get_overview": {
        const found = cases.find((c) => c.case_id === request.case_id);
        if (options.overviewErrors === true || found === undefined) return { json: { error: "no such case", error_class: "not_found" } };
        return { json: { case_id: found.case_id, case_state: "active", template_ref: found.template_ref, digest: { ref: `case:${found.case_id}`, expected_digest: "sha256:case" } } };
      }
      case "case_get_horizon": {
        const found = cases.find((c) => c.case_id === request.case_id);
        return found === undefined ? { json: { error: "no such case", error_class: "not_found" } } : { json: { case_id: found.case_id, case_state: "active", items: [] } };
      }
      case "approval_list":
        return { json: { approvals: [], unreadable: null } };
      case "assignment_delegate_admit":
        return { json: assignmentBindings.admit(request as Record<string, any>) };
      case "assignment_binding_get":
        return { json: assignmentBindings.get(request as Record<string, any>) };
      default:
        return { json: { error: `unknown verb ${String(request.verb)}`, error_class: "bad_request" } };
    }
  });
  return { fake, socketPath: fake.socketPath, cases, opened, assignmentBindings, bumpPlanDigest: () => { planSalt += 1; }, stop: () => fake.stop() };
}
