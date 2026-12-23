/**
 * The case keeper client (SFWP over the SEA-Forge Unix socket), built on `seaForgeCall`.
 *
 * Every method returns a typed outcome and never throws for an expected state. The outcome carries the words a
 * person should read ("The case keeper is not running..."), so a screen can say the honest thing without guessing:
 *
 * - `ok`: the case keeper answered and the answer had the shape asked for.
 * - `stale`: the case keeper refused because the record changed since the preview (`rejected_as_stale`). Nothing was written.
 * - `refused`: the case keeper answered with an error. Nothing was written.
 * - `unreachable`: no usable answer. For a write, `maybe_written` says the write may have landed; sending the same
 *   `request_id` again replays the first result instead of writing twice.
 *
 * A preview code is the `RecordDigest[]` a card was built from. Digests are read from the case keeper, never computed here
 * (docs/reference/sfwp-protocol-reference.md section 5.2).
 */
import { seaForgeCall } from "./sea-forge-wire.ts";
import type { SeaForgeActor } from "./sea-forge-config.ts";
import { redact } from "./redact.ts";

/** The policy file the cell writes (ignite) and the case keeper must be told to read; its own default name is different. */
export const CELL_POLICY = "policy.yaml";

export interface RecordDigest {
  readonly ref: string;
  readonly expected_digest: string;
}
export interface Preconditions {
  readonly policy_bundle_digest?: string;
  readonly records: readonly RecordDigest[];
}

export interface CaseKeeper {
  readonly socketPath: string;
  readonly service: SeaForgeActor;
  /** The person on whose behalf a write is made (the operator). Reads go as the service, except
   *  `assignment_binding_get`, which presents the operator: SEA serves that read only to the
   *  link's delegate or delegator, and Horizon admitted the binding as that operator. */
  readonly operator?: SeaForgeActor;
  readonly timeoutMs?: number;
}

export type UnreachableWhy = "socket_missing" | "connection_refused" | "timeout" | "garbled" | "closed" | "other";

export interface ChangedRecord {
  readonly ref: string;
  readonly expected_digest: string;
  readonly current_digest: string | null;
}

export type Outcome<T> =
  | { readonly kind: "ok"; readonly value: T }
  | { readonly kind: "stale"; readonly changed: readonly ChangedRecord[]; readonly words: string }
  | { readonly kind: "refused"; readonly error_class: string; readonly words: string; /** The case keeper's own words, error class and message, for a Details disclosure; never in `words`. */ readonly details: string; /** The case keeper's own message, with anything that looks like a secret removed. */ readonly reason: string | null }
  | { readonly kind: "unreachable"; readonly why: UnreachableWhy; readonly maybe_written: boolean; readonly words: string };

export const STALE_WORDS = "This changed after you looked at it, so nothing was done. Look at the new version and decide again.";

function whyOf(error: Error): UnreachableWhy {
  const message = `${error.message} ${(error as { code?: string }).code ?? ""}`;
  if (/ENOENT|no such file/i.test(message)) return "socket_missing";
  if (/ECONNREFUSED|refused|EACCES|ENOTSOCK/i.test(message)) return "connection_refused";
  if (/in time|timed out|timeout/i.test(message)) return "timeout";
  if (/invalid JSON/i.test(message)) return "garbled";
  if (/closed the connection/i.test(message)) return "closed";
  return "other";
}

function unreachableWords(why: UnreachableWhy, write: boolean): string {
  const tail = write
    ? why === "timeout" || why === "closed" || why === "other"
      ? " The change may or may not have been made. Try again: the same request is never applied twice."
      : " Nothing was changed."
    : " Nothing is shown from before, so this part is blank until it answers.";
  switch (why) {
    case "socket_missing":
      return `The case keeper is not running (its socket is missing).${tail}`;
    case "connection_refused":
      return `The case keeper is not accepting connections.${tail}`;
    case "timeout":
      return `The case keeper did not answer in time.${tail}`;
    case "garbled":
      return `The case keeper sent an answer Horizon could not read.${tail}`;
    case "closed":
      return `The case keeper hung up before it finished answering.${tail}`;
    default:
      return `The case keeper could not be reached.${tail}`;
  }
}

/** The case keeper's own words for a refusal, shortened, with anything that looks like a token or key taken out. */
export function reasonOf(reply: Record<string, unknown>): string | null {
  const parts: string[] = [];
  for (const key of ["error", "message"]) if (typeof reply[key] === "string") parts.push(reply[key] as string);
  if (Array.isArray(reply.errors)) parts.push(...reply.errors.filter((e): e is string => typeof e === "string"));
  // One shared masking helper for every message built from outside output; long opaque strings go too.
  const text = redact(parts.filter((p, i) => p.trim() !== "" && parts.indexOf(p) === i).join("; "))
    .replace(/(?<![A-Za-z0-9_\/.+=-])[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_\/.+=-])/g, "[hidden]")
    .replace(/\s+/g, " ")
    .trim();
  return text === "" ? null : text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

/** The raw words behind a refusal, for a "Details" disclosure. Null for any answer that is not a refusal. */
export function detailsOf(outcome: Outcome<unknown>): string | null {
  return outcome.kind === "refused" ? outcome.details : null;
}

function refusedWords(errorClass: string, reason: string | null): string {
  return refusedBase(errorClass, reason);
}

function refusedDetails(errorClass: string, reason: string | null): string {
  return reason === null ? errorClass : `${errorClass}: ${reason}`;
}

/** Refusals a person meets, in their own words, with what they can do. */
const KNOWN_REFUSALS: readonly (readonly [RegExp, string])[] = [
  [/(requires|applies to) a Field Case/i, "only a Field Case can take this. Do the step yourself."],
  [/depends on|unknown dependency/i, "it depends on a step that is not in the case. Add that step first."],
  [/\b(case|item|step)\b[^.;]*\b(already )?(completed|terminated|terminal|closed)\b|\bnot active\b/i, "the case or step is already finished. Add a new step, or open a new case."],
  [/\b(case not found|unknown case|no such case)\b/i, "the case keeper no longer has this case. Choose another open case."],
];

/** The keeper's reason when it can be shown to a person: translated, or already plain words with no codes or paths. */
function keeperSays(reason: string | null): string | null {
  if (reason === null) return null;
  const known = KNOWN_REFUSALS.find(([pattern]) => pattern.test(reason));
  if (known !== undefined) return known[1];
  const plain = reason.trim().replace(/[.\s]+$/, "");
  if (plain.length > 160 || plain.split(/\s+/).length < 3 || /[_{}\[\]\/\\:;<>=]|os error|\[hidden\]|\[removed\]/.test(plain)) return null;
  return `${plain}.`;
}

function refusedBase(errorClass: string, reason: string | null = null): string {
  if (errorClass === "authority_denied" || /does not grant/i.test(reason ?? "")) return "The rules for this setup do not allow this. Nothing was changed.";
  if (errorClass === "missing_config_error" || /missing_config_error/.test(reason ?? "")) return "The case keeper's rules file is missing. Nothing was changed.";
  switch (errorClass) {
    case "missing_config_error":
      return "The case keeper's rules file is missing. Nothing was changed.";
    case "request_id_reused":
      return "That request number was already used for a different request, so the case keeper refused it. Nothing was changed.";
    case "invalid_decision":
      return "The case keeper does not know that decision. Nothing was changed.";
    case "durable_locator_required":
      return "The request had no request number, so the case keeper refused it. Nothing was changed.";
    default: {
      const said = keeperSays(reason);
      return said === null ? "The case keeper refused this. Nothing was changed." : `The case keeper refused this: ${said} Nothing was changed.`;
    }
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function digestOf(value: unknown): RecordDigest | null {
  return isRecord(value) && typeof value.ref === "string" && typeof value.expected_digest === "string" ? { ref: value.ref, expected_digest: value.expected_digest } : null;
}

async function call<T>(keeper: CaseKeeper, request: Record<string, unknown>, write: boolean, read: (reply: Record<string, unknown>) => T | null, passOkFalse = false): Promise<Outcome<T>> {
  let reply: unknown;
  try {
    reply = await seaForgeCall(keeper.socketPath, { ...request, actor: keeper.service, ...(write && keeper.operator ? { on_behalf_of: keeper.operator } : {}) }, keeper.timeoutMs ?? 5_000);
  } catch (error) {
    const why = whyOf(error instanceof Error ? error : new Error(String(error)));
    return { kind: "unreachable", why, maybe_written: write && (why === "timeout" || why === "closed" || why === "other"), words: unreachableWords(why, write) };
  }
  if (!isRecord(reply)) return { kind: "unreachable", why: "garbled", maybe_written: false, words: unreachableWords("garbled", write) };
  if (reply.outcome === "rejected_as_stale") {
    const changed = (Array.isArray(reply.changed_records) ? reply.changed_records : []).flatMap((entry): ChangedRecord[] =>
      isRecord(entry) && typeof entry.ref === "string" ? [{ ref: entry.ref, expected_digest: String(entry.expected_digest ?? ""), current_digest: typeof entry.current_digest === "string" ? entry.current_digest : null }] : [],
    );
    return { kind: "stale", changed, words: STALE_WORDS };
  }
  // A preflight that says `ok: false` is a valid preview with errors, not a refusal: the errors are the point.
  // The episode-gate verbs (`assignment_delegate_admit`, `assignment_binding_get`) refuse in their own
  // shape instead: `{outcome: "refused", code, message}` — the code is the error class.
  const refusedShape = (reply.ok === false && !passOkFalse) || typeof reply.error === "string" || typeof reply.error_class === "string" || reply.outcome === "refused";
  if (refusedShape) {
    const errorClass = typeof reply.error_class === "string" ? reply.error_class : typeof reply.code === "string" ? reply.code : "error";
    const reason = reasonOf(reply);
    return { kind: "refused", error_class: errorClass, words: refusedWords(errorClass, reason), details: refusedDetails(errorClass, reason), reason };
  }
  const value = read(reply);
  // Valid JSON of the wrong shape is not an answer: say so rather than show an empty list.
  if (value === null) return { kind: "unreachable", why: "garbled", maybe_written: write, words: unreachableWords("garbled", write) };
  return { kind: "ok", value };
}

export interface PlanItemLine {
  readonly plan_item_id: string;
  readonly name: string;
  readonly item_kind: string;
}
export interface PreflightValue {
  readonly ok: boolean;
  readonly template_ref: string;
  readonly errors: readonly string[];
  readonly items: readonly PlanItemLine[];
  readonly precondition: RecordDigest | null;
  /** Pins the whole plan a commit would create (ref `plan:<template_ref>`). Null when the plan could not be built. */
  readonly plan_precondition: RecordDigest | null;
}

export function preflight(keeper: CaseKeeper, template_ref: string, params: Readonly<Record<string, string>> = {}): Promise<Outcome<PreflightValue>> {
  return call(keeper, { verb: "case_preflight", template_ref, params }, false, (reply) => {
    if (typeof reply.ok !== "boolean" || typeof reply.template_ref !== "string" || !Array.isArray(reply.items)) return null;
    return {
      ok: reply.ok,
      template_ref: reply.template_ref,
      errors: Array.isArray(reply.errors) ? reply.errors.map(String) : [],
      items: reply.items.flatMap((item): PlanItemLine[] => (isRecord(item) && typeof item.plan_item_id === "string" ? [{ plan_item_id: item.plan_item_id, name: String(item.name ?? ""), item_kind: String(item.item_kind ?? "") }] : [])),
      precondition: digestOf(reply.precondition),
      plan_precondition: digestOf(reply.plan_precondition),
    };
  }, true);
}

export function commit(
  keeper: CaseKeeper,
  request: { readonly template_ref: string; readonly params?: Readonly<Record<string, string>>; readonly request_id: string; readonly preconditions: Preconditions },
): Promise<Outcome<Record<string, unknown>>> {
  // `policy` is always the cell's own file, never the keeper's default name (R4): the desk cell writes
  // `policy.yaml` at ignite, and a case opened under another policy would be judged by the wrong rules.
  return call(keeper, { verb: "case_commit", template_ref: request.template_ref, params: request.params ?? {}, policy: CELL_POLICY, request_id: request.request_id, preconditions: request.preconditions }, true, (reply) => reply);
}

export type DecisionChoice = "approve" | "reject";

export function decide(
  keeper: CaseKeeper,
  request: { readonly case_id: string; readonly approval_id: string; readonly decision: DecisionChoice; readonly note?: string; readonly request_id: string; readonly preconditions: Preconditions },
): Promise<Outcome<Record<string, unknown>>> {
  return call(
    keeper,
    { verb: "approval_decide", case_id: request.case_id, approval_id: request.approval_id, decision: request.decision, policy: CELL_POLICY, ...(request.note ? { note: request.note } : {}), request_id: request.request_id, preconditions: request.preconditions },
    true,
    (reply) => reply,
  );
}

export interface AddItemValue {
  readonly dry_run: boolean;
  readonly case_id: string;
  readonly plan_item_id: string;
  readonly proposed_by: string;
  /** A dry run only: the digest to carry into the real call. */
  readonly plan_precondition: RecordDigest | null;
}

/** `dry_run: true` previews the add and commits nothing; the real call needs `request_id` and, ideally, the preview's digest. */
export function addItem(
  keeper: CaseKeeper,
  request: { readonly case_id: string; readonly item: Readonly<Record<string, unknown>>; readonly request_id?: string; readonly external_ref?: { readonly kind: string; readonly id: string; readonly url?: string }; readonly dry_run: boolean; readonly preconditions?: Preconditions },
): Promise<Outcome<AddItemValue>> {
  const item = request.external_ref ? { ...request.item, external_ref: request.external_ref } : request.item;
  // The case keeper records the proposer inside the step, so the preview is made for the same operator as the real add.
  // Otherwise the preview's version code never matches and every confirm is refused as out of date.
  const forOperator = request.dry_run && keeper.operator ? { on_behalf_of: keeper.operator } : {};
  return call(
    keeper,
    { verb: "case_add_item", ...forOperator, case_id: request.case_id, item, ...(request.request_id ? { request_id: request.request_id } : {}), dry_run: request.dry_run, policy: CELL_POLICY, ...(request.preconditions ? { preconditions: request.preconditions } : {}) },
    !request.dry_run,
    (reply) =>
      typeof reply.case_id === "string" && typeof reply.plan_item_id === "string"
        ? { dry_run: reply.dry_run === true, case_id: reply.case_id, plan_item_id: reply.plan_item_id, proposed_by: String(reply.proposed_by ?? ""), plan_precondition: digestOf(reply.plan_precondition) }
        : null,
  );
}

export interface CaseLine {
  readonly case_id: string;
  readonly case_state: string;
  readonly summary: string;
  readonly created_at: string;
  readonly closed_at: string | null;
}
export interface CaseListValue {
  readonly cases: readonly CaseLine[];
  /** Case folders that exist but could not be read. Counted, never hidden. */
  readonly unreadable: readonly string[];
}

export function listCases(keeper: CaseKeeper): Promise<Outcome<CaseListValue>> {
  return call(keeper, { verb: "case_list" }, false, (reply) => {
    if (!Array.isArray(reply.cases)) return null;
    const cases = reply.cases.flatMap((entry): CaseLine[] =>
      isRecord(entry) && typeof entry.case_id === "string" && typeof entry.case_state === "string"
        ? [{ case_id: entry.case_id, case_state: entry.case_state, summary: String(entry.summary ?? ""), created_at: String(entry.created_at ?? ""), closed_at: typeof entry.closed_at === "string" ? entry.closed_at : null }]
        : [],
    );
    // A case row that does not have the expected shape is an unreadable case, not an absent one.
    const malformed = reply.cases.length - cases.length;
    const unreadable = [...(Array.isArray(reply.unreadable) ? reply.unreadable.map(String) : []), ...Array.from({ length: malformed }, () => "(unreadable case row)")];
    return { cases, unreadable };
  });
}

export interface HorizonStep {
  readonly plan_item_id: string;
  readonly name: string;
  readonly item_kind: string;
  readonly execution: string;
  readonly settlement: string;
  readonly last_event_at: string | null;
  /** Run ids that carried episodes of this item, in first-seen order (#225: the settlement
   *  reader closes over these; a reference identity alone cannot pick a run). */
  readonly run_ids: readonly string[];
  /** The frozen Execution Episode ref, when the keeper record carries it (#226). */
  readonly episode_ref?: string;
  /** The SEA Case Assignment id for this step (`assign:<case>:<item>:<n>:<k>`), when recorded (#226).
   *  Distinct from Horizon-local Expert Assignment ids (`assign:<case>:<step>`). */
  readonly assignment_id?: string;
}

/** The steps of one case, each with where it stands (`case_get_horizon`). */
/** The case keeper files an event of the case itself under this id and lists it with a step's runs. It names no run. */
const CASE_EVENT_RUN_ID = "case";

export function caseSteps(keeper: CaseKeeper, case_id: string): Promise<Outcome<{ readonly case_state: string; readonly steps: readonly HorizonStep[] }>> {
  return call(keeper, { verb: "case_get_horizon", case_id }, false, (reply) => {
    if (typeof reply.case_state !== "string" || !Array.isArray(reply.items)) return null;
    const steps = reply.items.flatMap((item): HorizonStep[] =>
      isRecord(item) && typeof item.plan_item_id === "string"
        ? [{ plan_item_id: item.plan_item_id, name: String(item.name ?? item.plan_item_id), item_kind: String(item.item_kind ?? ""), execution: String(item.execution ?? ""), settlement: String(item.settlement ?? ""), last_event_at: typeof item.last_event_at === "string" ? item.last_event_at : null, run_ids: Array.isArray(item.run_ids) ? item.run_ids.filter((id): id is string => typeof id === "string" && id !== CASE_EVENT_RUN_ID) : [], ...(typeof item.episode_ref === "string" && item.episode_ref !== "" ? { episode_ref: item.episode_ref } : {}), ...(typeof item.assignment_id === "string" && item.assignment_id !== "" ? { assignment_id: item.assignment_id } : {}) }]
        : [],
    );
    return { case_state: reply.case_state, steps };
  });
}

/**
 * Mark a human step done, with the person's reason, for the version of the case they looked at: the case keeper compares
 * it under the case's lock and refuses as stale if anything happened since. The request id makes a retry replay, never double.
 */
export function humanTaskComplete(keeper: CaseKeeper, request: { readonly case_id: string; readonly item_id: string; readonly justification: string; readonly request_id: string; readonly preconditions: Preconditions }): Promise<Outcome<Record<string, unknown>>> {
  return call(keeper, { verb: "human_task_complete", case_id: request.case_id, item_id: request.item_id, justification: request.justification, policy: CELL_POLICY, request_id: request.request_id, preconditions: request.preconditions }, true, (reply) => reply);
}

/** The `case:<id>` digest a decision preview pins ("nothing happened to this case since I looked"). */
export function caseDigest(keeper: CaseKeeper, case_id: string): Promise<Outcome<{ readonly digest: RecordDigest | null; readonly case_state: string; readonly template_ref: string | null }>> {
  return call(keeper, { verb: "case_get_overview", case_id }, false, (reply) =>
    typeof reply.case_state === "string" ? { digest: digestOf(reply.digest), case_state: reply.case_state, template_ref: typeof reply.template_ref === "string" && reply.template_ref !== "" ? reply.template_ref : null } : null,
  );
}

export interface TemplateParameterLine {
  /** The wire `type` of the parameter ("string" for every parameter the desk passes). */
  readonly type: string;
  readonly required: boolean;
  readonly default?: string;
}

export interface TemplateLine {
  readonly template_ref: string;
  readonly description: string | null;
  /** Parameter name -> definition, as the template declares it. Absent on an older keeper: no parameters. */
  readonly parameters: Readonly<Record<string, TemplateParameterLine>>;
}

function parametersOf(value: unknown): Readonly<Record<string, TemplateParameterLine>> {
  if (!isRecord(value)) return {};
  const out: Record<string, TemplateParameterLine> = {};
  for (const [name, def] of Object.entries(value)) {
    if (!isRecord(def)) continue;
    out[name] = {
      type: typeof def.type === "string" ? def.type : typeof def.param_type === "string" ? def.param_type : "string",
      required: def.required === true,
      ...(typeof def.default === "string" ? { default: def.default } : {}),
    };
  }
  return out;
}

/** The templates cases can start from, each with its own description and declared parameters (`case_entry_options`). */
export function entryOptions(keeper: CaseKeeper): Promise<Outcome<{ readonly templates: readonly TemplateLine[] }>> {
  return call(keeper, { verb: "case_entry_options" }, false, (reply) => {
    if (!Array.isArray(reply.templates)) return null;
    return { templates: reply.templates.flatMap((t): TemplateLine[] => (isRecord(t) && typeof t.template_ref === "string" ? [{ template_ref: t.template_ref, description: typeof t.description === "string" && t.description.trim() !== "" ? t.description.trim() : null, parameters: parametersOf(t.parameters) }] : [])) };
  });
}

/**
 * Start a case's waiting steps (`case_advance`). A step added to a case stays pending until the case is advanced. The request id
 * names one attempt (see `request-id.ts`); `policy` and `timeout` take the case keeper's defaults.
 */
export function advance(keeper: CaseKeeper, case_id: string, request_id: string): Promise<Outcome<Record<string, unknown>>> {
  return call(keeper, { verb: "case_advance", case_id, policy: CELL_POLICY, request_id }, true, (reply) => reply);
}

export interface PendingApproval {
  readonly approval_id: string;
  readonly case_id: string;
  readonly plan_item_id: string;
  readonly requested_at: string;
  readonly expires_at: string;
  readonly expired: boolean;
  /** The `approval:<id>` digest a decision preview pins. Absent when the record could not be resolved. */
  readonly digest: RecordDigest | null;
}

export function approvalList(keeper: CaseKeeper, case_id?: string): Promise<Outcome<{ readonly approvals: readonly PendingApproval[]; readonly unreadable: string | null }>> {
  return call(keeper, { verb: "approval_list", ...(case_id ? { case_id } : {}) }, false, (reply) => {
    if (!Array.isArray(reply.approvals)) return null;
    const approvals = reply.approvals.flatMap((row): PendingApproval[] =>
      isRecord(row) && typeof row.approval_id === "string" && typeof row.case_id === "string"
        ? [{ approval_id: row.approval_id, case_id: row.case_id, plan_item_id: String(row.plan_item_id ?? ""), requested_at: String(row.requested_at ?? ""), expires_at: String(row.expires_at ?? ""), expired: row.expired === true, digest: digestOf(row.digest) }]
        : [],
    );
    return { approvals, unreadable: typeof reply.unreadable === "string" ? reply.unreadable : null };
  });
}

// ---- Run records and the full case overview (#225 read path; verbs `run_get`, `run_list`) ----
//
// These are reads only. The settlement inspector resolves pinned references through them and
// never starts work from an inspector path.

export interface RecordRefView {
  readonly owner: string;
  readonly kind: string;
  readonly identity: string;
  readonly revision: string;
}

export interface DigestView {
  readonly algorithm: string;
  readonly encoding: string;
  readonly sha256: string;
  readonly source: RecordRefView | null;
}

/** The keeper's criterion decision view (`cge.criterion-decision.v1`, projected by `run_get`).
 *  `criterion_digest`/`observation_digest`/`observation_repo` are captured only when the record
 *  honestly carries them (absent on SEA main today); the settlement builder mints refs from
 *  them only when present and well-formed. Verified-assignment material is read through
 *  `assignmentBindingGet` below (#226), never through this view. */
export interface CriterionDecisionView {
  readonly decision_id: string;
  readonly outcome: string;
  readonly reasons: readonly string[];
  readonly exclusions: readonly string[];
  readonly task: RecordRefView;
  readonly contract: RecordRefView;
  readonly criterion: RecordRefView;
  readonly attempt_id: string;
  readonly measured_material: { readonly identity: string; readonly revision: string; readonly digest: DigestView };
  readonly instrument_digest: DigestView;
  readonly observation: RecordRefView;
  readonly matching_showing: RecordRefView | null;
  readonly operation_receipts: readonly string[];
  readonly criterion_digest?: string;
  readonly observation_digest?: string;
  readonly observation_repo?: string;
}

export interface EvidenceRowView {
  readonly evidence_id: string;
  readonly kind: string;
  readonly uri: string;
  readonly sha256: string | null;
  readonly source_event_id: string;
}

export interface RunRecordView {
  readonly run_id: string;
  readonly case_id: string | null;
  readonly plan_item_id: string | null;
  readonly execution: string;
  readonly settlement: string;
  /** The authoritative criterion decision, or null when the run has none: distinctly no
   *  decision, never a fabricated one. */
  readonly criterion_decision: CriterionDecisionView | null;
  readonly evidence: readonly EvidenceRowView[];
}

export interface RunSummaryView {
  readonly run_id: string;
  readonly case_id: string | null;
  readonly plan_item_id: string | null;
  readonly execution: string;
  readonly settlement: string;
  readonly criterion_outcome: string | null;
}

function refOf(value: unknown): RecordRefView | null {
  return isRecord(value) && typeof value.identity === "string" && typeof value.revision === "string"
    ? { owner: String(value.owner ?? ""), kind: String(value.kind ?? ""), identity: value.identity, revision: value.revision }
    : null;
}

function digestViewOf(value: unknown): DigestView | null {
  if (!isRecord(value) || typeof value.sha256 !== "string") return null;
  return { algorithm: String(value.algorithm ?? ""), encoding: String(value.encoding ?? ""), sha256: value.sha256, source: refOf(value.source) };
}

const stringListOf = (value: unknown): readonly string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);

/** Parse one criterion decision. `undefined` = absent, `null` = present but malformed. */
function decisionOf(value: unknown): CriterionDecisionView | null | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value) || typeof value.decision_id !== "string" || typeof value.outcome !== "string" || typeof value.attempt_id !== "string") return null;
  const task = refOf(value.task);
  const contract = refOf(value.contract);
  const criterion = refOf(value.criterion);
  const observation = refOf(value.observation);
  if (!task || !contract || !criterion || !observation) return null;
  if (!isRecord(value.measured_material) || typeof value.measured_material.identity !== "string" || typeof value.measured_material.revision !== "string") return null;
  const materialDigest = digestViewOf(value.measured_material.digest);
  const instrumentDigest = digestViewOf(value.instrument_digest);
  if (!materialDigest || !instrumentDigest) return null;
  return {
    decision_id: value.decision_id,
    outcome: value.outcome,
    reasons: stringListOf(value.reasons),
    exclusions: stringListOf(value.exclusions),
    task,
    contract,
    criterion,
    attempt_id: value.attempt_id,
    measured_material: { identity: value.measured_material.identity, revision: value.measured_material.revision, digest: materialDigest },
    instrument_digest: instrumentDigest,
    observation,
    matching_showing: refOf(value.matching_showing),
    operation_receipts: stringListOf(value.operation_receipts),
    ...(typeof value.criterion_digest === "string" ? { criterion_digest: value.criterion_digest } : {}),
    ...(typeof value.observation_digest === "string" ? { observation_digest: value.observation_digest } : {}),
    ...(typeof value.observation_repo === "string" ? { observation_repo: value.observation_repo } : typeof value.repo_id === "string" ? { observation_repo: value.repo_id } : {}),
  };
}

/** One run's linked record (`run_get`): execution, settlement and the criterion decision stay
 *  separate facts. A present-but-malformed decision is garbled, never silently dropped. */
export function runGet(keeper: CaseKeeper, run_id: string): Promise<Outcome<RunRecordView>> {
  return call(keeper, { verb: "run_get", run_id }, false, (reply) => {
    if (typeof reply.run_id !== "string") return null;
    const decision = decisionOf(reply.criterion_decision);
    if (decision === null) return null;
    const evidence = (Array.isArray(reply.evidence) ? reply.evidence : []).flatMap((row): EvidenceRowView[] =>
      isRecord(row) && typeof row.evidence_id === "string" && typeof row.uri === "string"
        ? [{ evidence_id: row.evidence_id, kind: String(row.kind ?? ""), uri: row.uri, sha256: typeof row.sha256 === "string" ? row.sha256 : null, source_event_id: String(row.source_event_id ?? "") }]
        : [],
    );
    return {
      run_id: reply.run_id,
      case_id: typeof reply.case_id === "string" ? reply.case_id : null,
      plan_item_id: typeof reply.plan_item_id === "string" ? reply.plan_item_id : null,
      execution: String(reply.execution ?? ""),
      settlement: String(reply.settlement ?? ""),
      criterion_decision: decision ?? null,
      evidence,
    };
  });
}

/** The runs a case claims, or every run when no case is named (`run_list`). */
export function runList(keeper: CaseKeeper, case_id?: string): Promise<Outcome<{ readonly runs: readonly RunSummaryView[]; readonly unreadable: readonly string[] }>> {
  return call(keeper, { verb: "run_list", ...(case_id ? { case_id } : {}) }, false, (reply) => {
    if (!Array.isArray(reply.runs)) return null;
    const runs = reply.runs.flatMap((row): RunSummaryView[] =>
      isRecord(row) && typeof row.run_id === "string"
        ? [{ run_id: row.run_id, case_id: typeof row.case_id === "string" ? row.case_id : null, plan_item_id: typeof row.plan_item_id === "string" ? row.plan_item_id : null, execution: String(row.execution ?? ""), settlement: String(row.settlement ?? ""), criterion_outcome: typeof row.criterion_outcome === "string" ? row.criterion_outcome : null }]
        : [],
    );
    return { runs, unreadable: stringListOf(reply.unreadable) };
  });
}

export interface CaseOverviewView {
  readonly case_id: string;
  readonly case_state: string;
  readonly summary: string;
  readonly created_at: string;
  readonly closed_at: string | null;
  readonly close_reason: string | null;
  readonly plan_ref: string | null;
  readonly template_ref: string | null;
  readonly item_count: number;
  readonly stages: readonly string[];
  readonly settlements: readonly { readonly run_id: string; readonly status: string; readonly basis: readonly string[]; readonly review_required: boolean; readonly settled_at: string }[];
  readonly run_ids: readonly string[];
  readonly digest: RecordDigest | null;
}

/** The full case overview (`case_get_overview`), alongside the lossy `caseDigest` above. */
export function caseOverview(keeper: CaseKeeper, case_id: string): Promise<Outcome<CaseOverviewView>> {
  return call(keeper, { verb: "case_get_overview", case_id }, false, (reply) => {
    if (typeof reply.case_id !== "string" || typeof reply.case_state !== "string") return null;
    const settlements = (Array.isArray(reply.settlements) ? reply.settlements : []).flatMap(
      (row): CaseOverviewView["settlements"] =>
        isRecord(row) && typeof row.run_id === "string" && typeof row.status === "string"
          ? [{ run_id: row.run_id, status: row.status, basis: stringListOf(row.basis), review_required: row.review_required === true, settled_at: String(row.settled_at ?? "") }]
          : [],
    );
    return {
      case_id: reply.case_id,
      case_state: reply.case_state,
      summary: String(reply.summary ?? ""),
      created_at: String(reply.created_at ?? ""),
      closed_at: typeof reply.closed_at === "string" ? reply.closed_at : null,
      close_reason: typeof reply.close_reason === "string" ? reply.close_reason : null,
      plan_ref: typeof reply.plan_ref === "string" && reply.plan_ref !== "" ? reply.plan_ref : null,
      template_ref: typeof reply.template_ref === "string" && reply.template_ref !== "" ? reply.template_ref : null,
      item_count: typeof reply.item_count === "number" ? reply.item_count : 0,
      stages: stringListOf(reply.stages),
      settlements,
      run_ids: stringListOf(reply.run_ids),
      digest: digestOf(reply.digest),
    };
  });
}

// ---- Record-only delegate admission and the joined binding read (#226 Route A, L1->L3) ----
//
// `assignment_delegate_admit` executes nothing: SEA validates the approval, freezes the episode and
// writes the link, the admitted run record and the binding (same digest composition as `delegate`).
// The delegator recorded on the link is the canonical admission caller — for Horizon writes that is
// the operator presented via `on_behalf_of` (see `call`). `assignment_binding_get` then serves the
// joined binding to exactly the link's delegate or delegator; anyone else gets the hidden answer.

export interface BudgetEntry {
  readonly currency: string;
  readonly limit: number | "unknown";
  readonly unit: string;
}

export interface AssignmentContextRef {
  readonly ref: string;
  readonly trust: string;
}

/** What an admission request carries as `assignment` (`AssignmentApproval`, assignment-binding.v1):
 *  an explicit domain meaning, retrieved context labelled untrusted, and exactly the five SOP 5.1
 *  currency ceilings. Never defaulted here. */
export interface AssignmentApproval {
  readonly domain_meaning: string;
  readonly context_refs: readonly AssignmentContextRef[];
  readonly budget: readonly BudgetEntry[];
}

export interface EpisodeRefKey {
  readonly case_id: string;
  readonly plan_item_id: string;
  readonly n: number;
  readonly kind: "evaluated" | "exploratory";
}

/** An `assignment_delegate_admit` request (assignment-binding.v1 `AdmissionRequest`, SFWP actor aside).
 *  Every field is required; `request_id` is the durable locator an identical retry replays under. */
export interface DelegateAdmissionRequest {
  readonly case_id: string;
  readonly episode_ref: EpisodeRefKey;
  readonly assignment_id: string;
  readonly assignment: AssignmentApproval;
  readonly instruction: string;
  /** The Workbench agent principal the admitted link names as `delegate`, verbatim, in provisionable
   *  actorId form (`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`); any other form is refused before a write. */
  readonly delegate_principal: string;
  readonly request_id: string;
}

export interface AssignmentBriefView {
  readonly instruction: string;
  readonly adoptable_problem: string;
  readonly domain_meaning: string;
  readonly context_refs: readonly AssignmentContextRef[];
}

export interface AssignmentView {
  readonly assignment_id: string;
  readonly case_id: string;
  readonly step_id: string;
  readonly n: number;
  readonly k: number;
  /** The frozen Execution Episode ref (`episode:<case>:<item>:<n>@sha256:<digest>`), server-resolved. */
  readonly episode_ref: string;
  readonly brief: AssignmentBriefView;
  readonly budget: readonly BudgetEntry[];
  readonly issued_at?: string;
}

export interface AssignmentLinkView {
  readonly link_id: string;
  readonly case_id: string;
  readonly episode_ref: string;
  readonly assignment_id: string;
  readonly delegator: string;
  readonly delegate: string;
  readonly issued_at: string;
  readonly expires_at: string;
  readonly gateway_actor?: string | null;
}

/** The recorded binding. Admission returns the raw record; the binding read returns the same record
 *  joined with the current `link` and `run` (present only on the read). */
export interface AssignmentBindingRecord {
  readonly version: number;
  readonly assignment: AssignmentView;
  readonly link_id: string;
  readonly run_id: string;
  readonly world_ref: string;
  readonly episode_kind: string;
  readonly binding_digest: string;
  readonly recorded_at?: string;
  readonly link?: AssignmentLinkView;
  readonly run?: Readonly<Record<string, unknown>> | null;
}

export interface DelegateAdmissionView {
  readonly outcome: string;
  readonly case_id: string;
  readonly assignment_id: string;
  /** The frozen episode ref the server resolved, never a caller string. */
  readonly episode_ref: string;
  readonly binding: AssignmentBindingRecord;
  readonly link_id: string;
  readonly run_id: string;
  readonly binding_digest: string;
  /** True when this admission matched the recorded binding and wrote nothing. */
  readonly reused: boolean;
}

/** The joined binding read (`assignment_binding_get`): case, episode, assignment, link and run. */
export interface AssignmentBindingView {
  readonly case_id: string;
  readonly binding: AssignmentBindingRecord;
}

function budgetOf(value: unknown): readonly BudgetEntry[] {
  return (Array.isArray(value) ? value : []).flatMap((entry): BudgetEntry[] =>
    isRecord(entry) && typeof entry.currency === "string" && typeof entry.unit === "string" && (typeof entry.limit === "number" || entry.limit === "unknown")
      ? [{ currency: entry.currency, limit: entry.limit, unit: entry.unit }]
      : [],
  );
}

function contextRefsOf(value: unknown): readonly AssignmentContextRef[] {
  return (Array.isArray(value) ? value : []).flatMap((entry): AssignmentContextRef[] =>
    isRecord(entry) && typeof entry.ref === "string" ? [{ ref: entry.ref, trust: String(entry.trust ?? "") }] : [],
  );
}

function assignmentOf(value: unknown): AssignmentView | null {
  if (!isRecord(value) || typeof value.assignment_id !== "string" || typeof value.episode_ref !== "string") return null;
  const brief = value.brief;
  if (!isRecord(brief) || typeof brief.instruction !== "string") return null;
  return {
    assignment_id: value.assignment_id,
    case_id: String(value.case_id ?? ""),
    step_id: String(value.step_id ?? ""),
    n: typeof value.n === "number" ? value.n : 0,
    k: typeof value.k === "number" ? value.k : 0,
    episode_ref: value.episode_ref,
    brief: {
      instruction: brief.instruction,
      adoptable_problem: String(brief.adoptable_problem ?? ""),
      domain_meaning: String(brief.domain_meaning ?? ""),
      context_refs: contextRefsOf(brief.context_refs),
    },
    budget: budgetOf(value.budget),
    ...(typeof value.issued_at === "string" ? { issued_at: value.issued_at } : {}),
  };
}

function linkOf(value: unknown): AssignmentLinkView | null | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value) || typeof value.link_id !== "string" || typeof value.delegate !== "string" || typeof value.expires_at !== "string") return null;
  return {
    link_id: value.link_id,
    case_id: String(value.case_id ?? ""),
    episode_ref: String(value.episode_ref ?? ""),
    assignment_id: String(value.assignment_id ?? ""),
    delegator: String(value.delegator ?? ""),
    delegate: value.delegate,
    issued_at: String(value.issued_at ?? ""),
    expires_at: value.expires_at,
    gateway_actor: typeof value.gateway_actor === "string" ? value.gateway_actor : null,
  };
}

/** Parse one recorded binding (raw on admission, joined on the read). `null` = present but malformed. */
function bindingOf(value: unknown): AssignmentBindingRecord | null {
  if (!isRecord(value)) return null;
  const assignment = assignmentOf(value.assignment);
  if (!assignment || typeof value.link_id !== "string" || typeof value.run_id !== "string" || typeof value.binding_digest !== "string") return null;
  const link = linkOf(value.link);
  if (link === null) return null;
  return {
    version: typeof value.version === "number" ? value.version : 0,
    assignment,
    link_id: value.link_id,
    run_id: value.run_id,
    world_ref: String(value.world_ref ?? ""),
    episode_kind: String(value.episode_kind ?? ""),
    binding_digest: value.binding_digest,
    ...(typeof value.recorded_at === "string" ? { recorded_at: value.recorded_at } : {}),
    ...(link !== undefined ? { link } : {}),
    ...(isRecord(value.run) ? { run: value.run } : {}),
  };
}

/**
 * Admit a delegation without executing anything (`assignment_delegate_admit`). A write: replays under
 * its `request_id`, and a re-admission with the identical approval and principal reuses the binding.
 */
export function assignmentDelegateAdmit(keeper: CaseKeeper, request: DelegateAdmissionRequest): Promise<Outcome<DelegateAdmissionView>> {
  return call(
    keeper,
    {
      verb: "assignment_delegate_admit",
      case_id: request.case_id,
      episode_ref: request.episode_ref,
      assignment_id: request.assignment_id,
      assignment: request.assignment,
      instruction: request.instruction,
      delegate_principal: request.delegate_principal,
      request_id: request.request_id,
    },
    true,
    (reply) => {
      if (reply.outcome !== "admitted" || typeof reply.case_id !== "string" || typeof reply.assignment_id !== "string" || typeof reply.episode_ref !== "string" || typeof reply.link_id !== "string" || typeof reply.run_id !== "string" || typeof reply.binding_digest !== "string") return null;
      const binding = bindingOf(reply.binding);
      if (binding === null) return null;
      return {
        outcome: reply.outcome,
        case_id: reply.case_id,
        assignment_id: reply.assignment_id,
        episode_ref: reply.episode_ref,
        binding,
        link_id: reply.link_id,
        run_id: reply.run_id,
        binding_digest: reply.binding_digest,
        reused: reply.reused === true,
      };
    },
  );
}

/** The joined binding for one Case Assignment (`assignment_binding_get`, a read: no `request_id`).
 *  Unlike other reads this one presents the operator as `on_behalf_of`, matching the admission
 *  that recorded them as delegator: SEA serves the binding only to the link's delegate or
 *  delegator (the effective actor), so a service-only read would be hidden and the hand-off
 *  would stop after admission. Limited to this verb; every other read keeps the service. */
export function assignmentBindingGet(keeper: CaseKeeper, case_id: string, assignment_id: string): Promise<Outcome<AssignmentBindingView>> {
  const forOperator = keeper.operator ? { on_behalf_of: keeper.operator } : {};
  return call(keeper, { verb: "assignment_binding_get", ...forOperator, case_id, assignment_id }, false, (reply) => {
    if (typeof reply.case_id !== "string") return null;
    const binding = bindingOf(reply.binding);
    return binding === null ? null : { case_id: reply.case_id, binding };
  });
}

/** A short code for what a preview was built from: the same records give the same code, any change gives another. */
export async function previewCode(parts: readonly (string | RecordDigest)[]): Promise<string> {
  const text = parts.map((part) => (typeof part === "string" ? part : `${part.ref}=${part.expected_digest}`)).join("\n");
  const bytes = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
}
