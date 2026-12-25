/**
 * The connection from Horizon to the workshop (Cognate Workbench).
 *
 * `connectTransport` -> `createRemoteRuntimeService` -> `createClient`, the same path the workshop's own tests use.
 * The session key is read from `workshop.key_path` at call time and handed to the transport; it is never logged,
 * stored, exported or put in an error message. The key's expiry comes from the companion `workbench.key.json`
 * (`{sessionId, expiresAt}`), which holds no secret.
 */
import type { HandoffOrigin } from "./workshop-runs.ts";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createClient } from "@godspeedai/cognate-client";
import { createRemoteRuntimeService } from "@godspeedai/cognate-protocol-connect";
import { connectTransport } from "@godspeedai/cognate-protocol-connect-bun";
import type { Json } from "@godspeedai/cognate-events";
import type { Caller, CaseContext, RuntimeService, SeaAssignmentRef } from "@godspeedai/cognate-runtime-api";
import { caseContextIssues, isInvalidCursorError, parseTraceparent } from "@godspeedai/cognate-runtime-api";
import type { WorkshopConfig } from "../config/types.ts";
import type { AssignmentApproval, AssignmentBindingView, DelegateAdmissionRequest, DelegateAdmissionView, Outcome } from "./sea-forge-case.ts";

export const KEY_WARNING_DAYS = 7;

export type KeyState = { readonly state: "missing" } | { readonly state: "empty" } | { readonly state: "unsafe" } | { readonly state: "ok" | "expiring" | "expired"; readonly expiresAt: string | null; readonly days_left: number | null };

type KeyRead = { readonly state: "ok"; readonly key: string } | { readonly state: "missing" | "empty" | "unsafe" };

/**
 * Reads the key file's trimmed contents. The only place the secret is read. A key file that other people on this computer
 * can read (any group or world permission bit) is refused: the key is a password, so the file must be mode 0600.
 */
function readKeyChecked(keyPath: string): KeyRead {
  try {
    if ((statSync(keyPath).mode & 0o077) !== 0) return { state: "unsafe" };
    const key = readFileSync(keyPath, "utf8").trim();
    return key === "" ? { state: "empty" } : { state: "ok", key };
  } catch {
    return { state: "missing" };
  }
}

const readKey = (keyPath: string): string | null => {
  const read = readKeyChecked(keyPath);
  return read.state === "ok" ? read.key : null;
};

/**
 * The workshop key for server-side injection (#141 S5): reads `key_path` at call time under
 * the same 0600 rule as every other workshop call, and returns null when it is missing,
 * empty or readable by others. The /workbench proxy presents this token itself; a browser
 * never sees it and the proxy never logs it.
 */
export function workshopKeyToken(keyPath: string): string | null {
  return readKey(keyPath);
}

/** State of one key file from its companion file only; the key itself is not opened. */
export function keyStateForPath(keyPath: string, now: Date = new Date()): KeyState {
  if (!existsSync(keyPath)) return { state: "missing" };
  const read = readKeyChecked(keyPath);
  if (read.state !== "ok") return { state: read.state };
  let expiresAt: string | null = null;
  try {
    const doc = JSON.parse(readFileSync(`${keyPath}.json`, "utf8")) as { expiresAt?: unknown };
    if (typeof doc.expiresAt === "string") expiresAt = doc.expiresAt;
  } catch {
    // The key exists but its expiry is unknown: shown as ok with no date, never as a guess.
  }
  if (expiresAt === null) return { state: "ok", expiresAt: null, days_left: null };
  const days = Math.floor((Date.parse(expiresAt) - now.getTime()) / 86_400_000);
  if (Number.isNaN(days)) return { state: "ok", expiresAt: null, days_left: null };
  return { state: days < 0 ? "expired" : days <= KEY_WARNING_DAYS ? "expiring" : "ok", expiresAt, days_left: days };
}

/** State of the operator key file, as before. */
export function keyState(config: WorkshopConfig, now: Date = new Date()): KeyState {
  return keyStateForPath(config.key_path, now);
}

/** What the workshop adapter observed on the event stream (#153): the monotonic sequence cursor
 *  (the store position of the last event seen, per Cognate 0.24.0 R1/R2), the request token used
 *  on the most recent stream open, and the terminal-cursor words when the stream ended for good. */
export interface WorkshopStreamSnapshot {
  readonly sequenceCursor: number;
  readonly requestId: string | null;
  readonly terminalWords: string | null;
}

export interface WorkshopStreamTracking {
  snapshot(): WorkshopStreamSnapshot;
}

export interface WorkshopConnection {
  readonly service: RuntimeService;
  readonly client: ReturnType<typeof createClient>;
  /** Stream tracking installed by `connectWorkshop`; absent on a manually assembled connection. */
  readonly streamTracking?: WorkshopStreamTracking;
}

/** A client bound to the workshop, or null when the key is missing, empty or readable by others. The token is supplied lazily to the transport.
 *  The client's event loop runs over the tracking service (#153 R6): no new subscription surface is
 *  added here — the loop already tracks its own resume position, and the wrapper only supplies the
 *  per-open `requestId` token the 0.24.0 API surfaces and records the monotonic cursor it observes. */
export function connectWorkshop(config: WorkshopConfig, caller: Caller, keyPath: string = config.key_path): WorkshopConnection | null {
  if (readKey(keyPath) === null) return null;
  // A client follows Workbench's events on a request of its own for as long as it lives. One per question used up
  // every request this process may have open to one host, and Workbench could not be reached any more.
  const key = JSON.stringify([config.url, keyPath, caller]);
  const kept = connections.get(key);
  if (kept !== undefined && kept.streamTracking?.snapshot().terminalWords === null) return kept;
  kept?.client.close();
  const made = openWorkshop(config, caller, keyPath);
  connections.set(key, made);
  return made;
}

const connections = new Map<string, WorkshopConnection>();

/** Let go of the connections to this Workbench; asking again makes new ones. */
export function closeWorkshop(config: WorkshopConfig): void {
  for (const [key, connection] of connections) {
    if ((JSON.parse(key) as [string])[0] !== config.url) continue;
    connections.delete(key);
    connection.client.close();
  }
}

function openWorkshop(config: WorkshopConfig, caller: Caller, keyPath: string): WorkshopConnection {
  const remote = createRemoteRuntimeService(connectTransport(config.url), () => readKey(keyPath) ?? "");
  const { service, tracking } = trackWorkshopService(remote);
  return { service, client: createClient({ service, caller }), streamTracking: tracking };
}

/** Plain words for a key that cannot be used. Never names the key's contents. */
export function keyWords(state: "missing" | "empty" | "unsafe" | "expired"): string {
  switch (state) {
    case "missing":
      return "Agent work is not connected: there is no access key yet. Make one in the workshop settings.";
    case "empty":
      return "Agent work is not connected: the access key file is empty. Make a new key in the workshop settings.";
    case "unsafe":
      return "Agent work is not connected: the access key file can be read by other people on this computer, so Horizon will not use it. Make it private (only you) and try again.";
    default:
      return "Agent work is not connected: the access key has run out. Make a new one in the workshop settings.";
  }
}

/** An assigned start (#226): only the verified assignment ref crosses to the workshop; no brief,
 *  case context or agent input is supplied by Horizon (the workshop resolves them from SEA). */
export interface AssignedRunStart {
  readonly caller: Caller;
  readonly assignmentRef: SeaAssignmentRef;
  readonly idempotencyKey: string;
  /** The draft's W3C `traceparent` (SEA-Forge#142 R1/R2), passed as the optional `startRun` field. */
  readonly traceparent?: string;
}

/** The smallest client the hand-off needs. A real connection and a test double both fit. */
export interface WorkshopCaller {
  /** `traceparent` is the optional request field: in-process callers pass it there, the
   *  Connect transport wrapper turns it into the W3C header. Absent means nothing is sent. */
  invoke(capability: string, input: Json, options?: { readonly traceparent?: string }): Promise<Json>;
  /** Start work under a verified Case Assignment. Absent on a connection that cannot: the
   *  evaluated path then refuses at its start stage instead of falling back silently. */
  startAssignedRun?(request: AssignedRunStart): Promise<Json>;
  /** Put words to the workshop's own agent, which has no tools for it and can only answer. Answers with the run to look at later. */
  startAsk?(request: { readonly sessionId: string; readonly workspaceId: string; readonly message: string }): Promise<string>;
  /** How a run stands, or null when there is none of that name for this caller. */
  readRun?(runId: string): Promise<{ readonly correlationId: string; readonly status: string; readonly waiting: boolean; readonly text: string; readonly error: string | null } | null>;
  /** The rows of one of the workshop's read models. */
  readRows?(projection: string): Promise<unknown>;
}

export type Access =
  | { readonly kind: "ready"; readonly client: WorkshopCaller }
  | { readonly kind: "not_connected"; readonly why: "not_set_up" | "missing" | "empty" | "unsafe" | "expired"; readonly words: string };

/** Wrap a real connection as the hand-off caller: capability invokes ride the bound client, and an
 *  assigned start rides the runtime service with only the assignment ref (Cognate 0.20.0 routes
 *  `service.startRun` with an `assignmentRef` to the assigned-start RPC; agent/input are the
 *  workshop's resolved facts on that path, never Horizon's). The draft's `traceparent` rides the
 *  optional request field on both, through the transport wrapper, which puts it on the W3C header. */
export function workshopCallerOf(connection: WorkshopConnection, caller?: Caller): WorkshopCaller {
  const client = connection.client as unknown as WorkshopCaller;
  return {
    invoke: (capability, input, options) => client.invoke(capability, input, options),
    ...(caller === undefined ? {} : {
      startAsk: async ({ sessionId, workspaceId, message }) => (await connection.service.startRun(caller, {
        agent: "agent.coding", input: { sessionId, workspaceId, message, mode: "read-only", preset: "words" }, idempotencyKey: sessionId, correlationId: `session:${sessionId}`,
      })).runId,
      readRun: async (runId) => {
        const run = await connection.service.getRun(caller, { runId }).catch((error: unknown) => { if ((error as { code?: string }).code === "not_found") return null; throw error; });
        const text = (run?.output as { text?: unknown } | null | undefined)?.text;
        return run && { correlationId: run.correlationId, status: run.status, waiting: run.waitingOn.length > 0, text: typeof text === "string" ? text : "", error: run.error };
      },
    }),
    ...(caller === undefined ? {} : { readRows: async (name: string) => (await connection.service.readProjection(caller, { name })).rows }),
    startAssignedRun: async (request) => {
      const run = await connection.service.startRun(request.caller, {
        agent: "",
        input: null,
        idempotencyKey: request.idempotencyKey,
        assignmentRef: request.assignmentRef,
        ...(request.traceparent === undefined ? {} : { traceparent: request.traceparent }),
      });
      return run as unknown as Json;
    },
  };
}

/** Whether work can be handed to an agent right now, with the reason in words when it cannot. Nothing is sent. */
export function workshopAccess(config: WorkshopConfig | undefined, caller: Caller, now: Date = new Date()): Access {
  if (config === undefined) return { kind: "not_connected", why: "not_set_up", words: "Agent work is not connected: the workshop is not set up." };
  const state = keyState(config, now);
  if (state.state === "missing" || state.state === "empty" || state.state === "unsafe" || state.state === "expired") return { kind: "not_connected", why: state.state, words: keyWords(state.state) };
  const connection = connectWorkshop(config, caller);
  if (connection === null) return { kind: "not_connected", why: "missing", words: keyWords("missing") };
  return { kind: "ready", client: workshopCallerOf(connection, caller) };
}

/** The provisionable actorId form a delegate principal must take (#226 R3; SEA refuses any other). */
export const DELEGATE_PRINCIPAL_FORM = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * The configured agent-kind delegate caller for evaluated starts, or null when no delegate is
 * configured. The credential itself is operator-minted in the workshop (`identity.session.issue`)
 * and configured by key path/value — Horizon refuses to self-issue it (#226 R4). The tenant is the
 * workshop's `local` tenant, which the assignment admission provider checks the ref against (R5);
 * Horizon's own operator tenant string never crosses this seam.
 */
export function delegateCallerOf(config: WorkshopConfig | undefined): Caller | null {
  const principal = config?.delegate_principal;
  if (principal === undefined || !DELEGATE_PRINCIPAL_FORM.test(principal)) return null;
  return { actor: { id: principal, kind: "agent" }, tenant: "local" };
}

/** The configured AssignmentApproval (domain meaning + five ceilings), or null when not configured.
 *  Context refs are empty at this desk: no retrieved context is attached to a hand-off step. */
export function assignmentApprovalOf(config: WorkshopConfig | undefined): AssignmentApproval | null {
  if (config?.assignment_domain_meaning === undefined || config?.assignment_budget === undefined) return null;
  return {
    domain_meaning: config.assignment_domain_meaning,
    context_refs: [],
    budget: config.assignment_budget.map((entry) => ({ currency: entry.currency, limit: entry.limit, unit: entry.unit })),
  };
}

/** Whether evaluated delegation is configured at all: a delegate principal, its session addressing,
 *  and a complete approval. Without all three the desk keeps today's exploratory path, unchanged. */
export function delegatedHandoffConfigured(config: WorkshopConfig | undefined): boolean {
  return delegateCallerOf(config) !== null && config?.delegate_session_id !== undefined && config.delegate_session_id !== "" && assignmentApprovalOf(config) !== null;
}

/**
 * A workshop connection presenting as the configured delegate (#226 R4): the delegate key file when
 * one is configured (mode 0600, read like the operator key), else the operator key — in which case
 * a live workshop refuses the delegate caller fail-closed, and only in-process test doubles accept
 * the presented principal. Nothing is sent by asking.
 */
export function delegateWorkshopAccess(config: WorkshopConfig | undefined, now: Date = new Date()): Access {
  if (config === undefined) return { kind: "not_connected", why: "not_set_up", words: "Agent work is not connected: the workshop is not set up." };
  const caller = delegateCallerOf(config);
  if (caller === null) return { kind: "not_connected", why: "not_set_up", words: "Delegated agent work is not set up: no delegate agent is configured." };
  const keyPath = config.delegate_key_path ?? config.key_path;
  const state = keyStateForPath(keyPath, now);
  if (state.state === "missing" || state.state === "empty" || state.state === "unsafe" || state.state === "expired") return { kind: "not_connected", why: state.state, words: keyWords(state.state) };
  const connection = connectWorkshop(config, caller, keyPath);
  if (connection === null) return { kind: "not_connected", why: "missing", words: keyWords("missing") };
  return { kind: "ready", client: workshopCallerOf(connection) };
}

export type WorkshopOutcome<T> =
  | { readonly kind: "ok"; readonly value: T }
  /** The workshop answered that this assignment already exists. For a step, that means the step is already assigned. */
  | { readonly kind: "already_assigned"; readonly words: string }
  | { readonly kind: "refused"; readonly words: string }
  | { readonly kind: "unreachable"; readonly why: "down" | "key_rejected" | "slow"; readonly maybe_done: boolean; readonly words: string };

export const DEFAULT_WORKSHOP_TIMEOUT_MS = 15_000;

/** Whether an error is the terminal stream-cursor failure (#153 R3/R7): the 0.24.0 typed
 *  `invalid_cursor` ServiceError, a plain error carrying that code, or the legacy wire form
 *  (Connect `FailedPrecondition` with the `invalid_cursor:` message prefix). */
function isInvalidCursorFailure(error: unknown): boolean {
  if (isInvalidCursorError(error)) return true;
  if ((error as { code?: unknown } | null)?.code === "invalid_cursor") return true;
  const message = error instanceof Error ? error.message : String(error ?? "");
  return message.includes("invalid_cursor:");
}

/** Words for a failed call. The error text is read for its kind only and is never copied into the words (it could echo a key). */
const NEVER_SENT = /unable to connect|ECONNREFUSED|connection ?refused|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|FailedToOpenSocket/i;

export function workshopFailure(error: unknown, options: { readonly write: boolean }): WorkshopOutcome<never> {
  const text = `${(error as { code?: unknown } | null)?.code ?? ""} ${error instanceof Error ? error.message : String(error)}`;
  const tail = options.write ? " Nothing was handed over." : "";
  // #153: a terminal cursor can never be satisfied by retrying, so it is named as itself —
  // never as a timeout or an unreachable workshop, and before the failed_precondition words
  // the legacy wire form would otherwise fall into.
  if (isInvalidCursorFailure(error)) return { kind: "refused", words: `The workshop refused the event-stream cursor (invalid_cursor): the saved position can never be satisfied, so Horizon will not retry it.${tail}` };
  if (/identity already exists/i.test(text)) return { kind: "already_assigned", words: "This step already has an agent assigned. It is not assigned a second time." };
  if (/\b401\b|unauthenticated|unauthori[sz]ed/i.test(text)) {
    return {
      kind: "unreachable",
      why: "key_rejected",
      maybe_done: false,
      words: /expir/i.test(text) ? `Workbench refused the access key because it has run out. Make a new one in Workbench settings.${tail}` : `Workbench no longer accepts the access key (it was turned off or replaced). Make a new one in Workbench settings.${tail}`,
    };
  }
  if (/__slow__/.test(text)) {
    return { kind: "unreachable", why: "slow", maybe_done: options.write, words: options.write ? "Workbench did not answer in time (it may be down or slow). The work may or may not have been handed over. Try again: the same step is never given out twice." : "Workbench did not answer in time (it may be down or slow)." };
  }
  if (/permission_denied|forbidden|\b403\b/i.test(text)) return { kind: "refused", words: `Workbench did not allow this.${tail}` };
  // Workbench answered but would not start the work. Known reasons get their own words; the rest say so plainly.
  if (/configure a model|select a model route/i.test(text)) return { kind: "refused", words: `Workbench has no AI model set up, so the agent cannot start. Choose a model in Workbench settings, then hand the step off again.${tail}` };
  if (/active expert not found/i.test(text)) return { kind: "refused", words: `The agent named in Horizon's settings is not in Workbench (or it was archived). Check the agent in Horizon's settings.${tail}` };
  if (/not the one you were shown|model changed after it was shown/i.test(text)) return { kind: "refused", words: "The agent changed after you looked at the preview. Nothing was started. Look at the preview again." };
  if (/has since been tried again/i.test(text)) return { kind: "refused", words: "This step has since been tried again. Nothing more was started." };
  if (/already been given to an agent/i.test(text)) return { kind: "refused", words: "This step has already been given to an agent. It was not started again." };
  if (/failed_precondition|invalid_argument/i.test(text)) return { kind: "refused", words: `Workbench answered but would not start this work.${tail}` };
  // Only a failure to connect proves nothing was sent. A connection lost afterwards leaves it unknown, like a timeout.
  if (options.write && !NEVER_SENT.test(text)) {
    return { kind: "unreachable", why: "down", maybe_done: true, words: "Workbench stopped answering part way. The work may or may not have been handed over." };
  }
  return { kind: "unreachable", why: "down", maybe_done: false, words: `Workbench is not answering, so agent work cannot be reached.${tail}` };
}

/**
 * Wrap a runtime service so its event streams carry #153 tracking, at the one seam where the
 * 0.24.0 API surfaces both tokens: `events` accepts a caller-supplied `requestId` correlation
 *  token (echoed on the wire envelope, R4) and yields `StoredEvent`s whose store `position` is
 *  the monotonic sequence cursor (R1/R2; the wire envelope itself is stripped by the remote
 *  client). A stream open without a token gets a deterministic one tied to its resume cursor —
 *  the same cursor retried is the same token — and the observed cursor is a high-water mark:
 *  it advances to each event's position and never moves backwards. A terminal `invalid_cursor`
 *  is recorded in the snapshot's words and rethrown unchanged (the client Engine stops its
 *  reconnect loop on it). Unary calls ride through untouched: their deterministic request ids
 *  and idempotency keys are unchanged.
 */
export function trackWorkshopService(service: RuntimeService): { readonly service: RuntimeService; readonly tracking: WorkshopStreamTracking } {
  let sequenceCursor = 0;
  let requestId: string | null = null;
  let terminalWords: string | null = null;
  const tracking: WorkshopStreamTracking = { snapshot: () => ({ sequenceCursor, requestId, terminalWords }) };
  const tracked: RuntimeService = {
    ...service,
    events: (caller, request) => {
      const token = request.requestId ?? `workshop-events:${caller.tenant}:${caller.actor.id}:${request.afterPosition ?? 0}`;
      requestId = token;
      return (async function* () {
        try {
          for await (const event of service.events(caller, { ...request, requestId: token })) {
            if (event.position > sequenceCursor) sequenceCursor = event.position;
            yield event;
          }
        } catch (error) {
          if (isInvalidCursorFailure(error)) {
            const failure = workshopFailure(error, { write: false });
            terminalWords = failure.kind === "ok" ? null : failure.words;
          }
          throw error;
        }
      })();
    },
  };
  return { service: tracked, tracking };
}

/** Runs one workshop call with a time limit. */
export async function guarded<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("__slow__")), timeoutMs);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

export const assignmentId = (caseId: string, stepId: string): string => `assign:${caseId}:${stepId}`;

/** The CEP world-identity grammar (`world:<name>@sha256:<64 hex>`). A local Execution State Digest never matches it. */
export const CEP_WORLD_REF = /^world:[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*@sha256:[0-9a-f]{64}$/;
const SEMANTIC_REF = /^[A-Za-z0-9_.-]+::[A-Za-z0-9_.-]+$/;
const EPISODE_REF = /^episode:[^:@\s]+:[^:@\s]+:[0-9]+@sha256:[0-9a-f]{64}$/;
const ASSIGNMENT_REF = /^assign:[^:\s]+:[^:\s]+:[0-9]+:[0-9]+$/;
const EXPECTATION_REF = /^(question|threshold):.+$/;

/** Why an exploratory or evaluated handoff cannot be forwarded. Every code is a fixed, testable string. */
export type HandoffRefusalCode = "world_ref_not_cep" | "evaluated_without_episode" | "invalid_provenance";

/**
 * The context Horizon derives from its own case and pinned world. `registryChecked` is true only when
 * Horizon actually checked `worldRef` against its pinned world registry (`loadWorld` at boot); the
 * absence of that check is recorded as `asserted`, never implied to be `verified`. `episodeRef` is the
 * trusted Execution Episode binding, required for evaluated work.
 */
export interface CaseHandoff {
  readonly worldRef: string;
  readonly registryChecked: boolean;
  readonly semanticRef: string;
  readonly caseId: string;
  readonly planItemId: string;
  readonly role: string;
  readonly kind: "evaluated" | "exploratory";
  /** Horizon's own step correlation (`assign:<case>:<step>`); preserved for evidence, never a CEP identity. */
  readonly caseStepCorrelation: string;
  /** The operator session's attribution claim: recorded verbatim, never a refusal. */
  readonly assertedBy: string;
  readonly episodeRef?: string;
  readonly assignmentId?: string;
  readonly expectationRefs?: readonly string[];
  readonly executorProvenance?: "program" | "live" | "injected_fault";
}

export type DerivedHandoff =
  | { readonly kind: "ok"; readonly caseContext: CaseContext; readonly assertedBy: string; readonly worldCorroboration: "verified" | "asserted"; readonly caseStepCorrelation: string }
  | { readonly kind: "refused"; readonly code: HandoffRefusalCode; readonly words: string };

const present = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/** The normalized W3C `traceparent` a draft carries, or undefined when absent or malformed. A
 *  missing or bad value is never made into a header, and the transport would ignore it anyway. */
export function forwardedTraceparent(value: unknown): string | undefined {
  return parseTraceparent(value)?.traceparent;
}

/**
 * Build the CEP `CaseContext` Horizon forwards on `expert.converse`, refusing a typed error when
 * evaluated work lacks its trusted Execution Episode binding, when provenance is invalid, or when a
 * local Execution State Digest is presented as a CEP World Reference. Asserted context stays asserted.
 */
export function deriveCaseHandoff(input: CaseHandoff): DerivedHandoff {
  const refuse = (code: HandoffRefusalCode, words: string): DerivedHandoff => ({ kind: "refused", code, words });
  if (!CEP_WORLD_REF.test(String(input.worldRef))) {
    return refuse("world_ref_not_cep", "The world reference is not a CEP world identity (`world:<name>@sha256:<64 hex>`). A local Execution State Digest cannot stand in for the registered world.");
  }
  if (input.kind !== "evaluated" && input.kind !== "exploratory") return refuse("invalid_provenance", "The case kind must be evaluated or exploratory.");
  if (input.kind === "evaluated" && !present(input.episodeRef)) return refuse("evaluated_without_episode", "Evaluated work needs the trusted Execution Episode binding; the context cannot be forwarded without it.");
  if (!present(input.assertedBy)) return refuse("invalid_provenance", "assertedBy must name who asserts the context.");
  if (!present(input.caseStepCorrelation)) return refuse("invalid_provenance", "The Case-Step Correlation is required.");
  if (!SEMANTIC_REF.test(String(input.semanticRef))) return refuse("invalid_provenance", "semanticRef must be namespace::name.");
  if (input.episodeRef !== undefined && !EPISODE_REF.test(input.episodeRef)) return refuse("invalid_provenance", "The Execution Episode binding is malformed.");
  if (input.assignmentId !== undefined && !ASSIGNMENT_REF.test(input.assignmentId)) return refuse("invalid_provenance", "The case assignment reference is malformed.");
  if (input.expectationRefs !== undefined && (!Array.isArray(input.expectationRefs) || !input.expectationRefs.every((ref) => EXPECTATION_REF.test(ref)))) {
    return refuse("invalid_provenance", "Expectation references must be question:/threshold: ids.");
  }
  const caseContext: CaseContext = {
    worldRef: input.worldRef, semanticRef: input.semanticRef, caseId: input.caseId, planItemId: input.planItemId,
    role: input.role, kind: input.kind,
    ...(input.episodeRef !== undefined ? { episodeRef: input.episodeRef } : {}),
    ...(input.assignmentId !== undefined ? { assignmentId: input.assignmentId } : {}),
    ...(input.expectationRefs !== undefined ? { expectationRefs: input.expectationRefs } : {}),
    ...(input.executorProvenance !== undefined ? { executorProvenance: input.executorProvenance } : {}),
  };
  const issues = caseContextIssues(caseContext);
  if (issues.length) return refuse("invalid_provenance", `The case context is not well formed: ${issues.join("; ")}`);
  return { kind: "ok", caseContext, assertedBy: input.assertedBy, worldCorroboration: input.registryChecked ? "verified" : "asserted", caseStepCorrelation: input.caseStepCorrelation };
}

export interface AssignRequest {
  /** The digest of the definition the person was shown; Workbench refuses the start if what would run differs. */
  readonly expectedDefinition?: string;
  readonly caseId: string;
  readonly stepId: string;
  readonly expertId: string;
  readonly workspaceId: string;
  /** What the agent is asked to do, in the step's own words. */
  readonly message: string;
  /** The workshop Task, with an approved criterion, that the work answers to. */
  readonly taskId?: string;
  /** For a review step: the id of the assignment under review. The workshop then starts the reviewer without the author's memory. */
  readonly reviews?: string;
  readonly timeoutMs?: number;
  /** J-HANDOFF-case-context: the validated CEP context and its provenance, forwarded on the same call. */
  readonly caseContext?: CaseContext;
  readonly assertedBy?: string;
  readonly worldCorroboration?: "verified" | "asserted";
  /** Horizon's own Case-Step Correlation, carried for evidence (never a CEP identity). */
  readonly caseStepCorrelation?: string;
  /** The draft's W3C `traceparent` (SEA-Forge#142); absent or malformed sends nothing extra. */
  readonly traceparent?: string;
  readonly origin?: HandoffOrigin;
}

/**
 * Hand one step to a workshop agent (`expert.converse`). The assignment id and the request id are both
 * `assign:<caseId>:<stepId>` (CF7: the workshop does not derive the id from the request id), so sending the same step again
 * replays the first answer, and a different request for the same step is refused as "Assignment identity already exists".
 */
/**
 * Starts an ended Expert step again, naming the try it follows; Workbench refuses if the step is on another one. `requestId` is
 * the confirmation's own: repeating it is the same attempt, answered with what was done the first time.
 */
export async function retryStep(access: Access, request: { readonly assignmentId: string; readonly attempt: number; readonly requestId: string; readonly expectedDefinition: string; readonly timeoutMs?: number }): Promise<WorkshopOutcome<{ readonly attempt: number | null }>> {
  if (access.kind !== "ready") return { kind: "refused", words: access.words };
  try {
    const { timeoutMs, ...input } = request;
    const result = await guarded(access.client.invoke("team.retry", input as unknown as Json), timeoutMs ?? DEFAULT_WORKSHOP_TIMEOUT_MS);
    const attempt = (result as { attempt?: unknown } | null)?.attempt;
    return { kind: "ok", value: { attempt: typeof attempt === "number" ? attempt : null } };
  } catch (error) {
    return workshopFailure(error, { write: true });
  }
}

export async function assign(access: Access, request: AssignRequest): Promise<WorkshopOutcome<{ readonly assignmentId: string }>> {
  if (access.kind !== "ready") return { kind: "refused", words: access.words };
  const id = assignmentId(request.caseId, request.stepId);
  const traceparent = forwardedTraceparent(request.traceparent);
  try {
    const result = await guarded(access.client.invoke("expert.converse", {
      id, requestId: id, expertId: request.expertId, workspaceId: request.workspaceId, message: request.message,
      ...(request.origin ? { origin: request.origin } : {}),
      ...(request.expectedDefinition ? { expectedDefinition: request.expectedDefinition } : {}),
      ...(request.taskId ? { taskId: request.taskId } : {}),
      ...(request.reviews ? { reviews: request.reviews } : {}),
      ...(request.caseContext ? {
        caseContext: request.caseContext,
        ...(request.assertedBy !== undefined ? { assertedBy: request.assertedBy } : {}),
        ...(request.worldCorroboration !== undefined ? { worldCorroboration: request.worldCorroboration } : {}),
        ...(request.caseStepCorrelation !== undefined ? { caseStepCorrelation: request.caseStepCorrelation } : {}),
      } : {}),
    } as unknown as Json, traceparent === undefined ? undefined : { traceparent }), request.timeoutMs ?? DEFAULT_WORKSHOP_TIMEOUT_MS);
    const got = typeof result === "object" && result !== null && !Array.isArray(result) ? (result as { assignmentId?: unknown }).assignmentId : undefined;
    return { kind: "ok", value: { assignmentId: typeof got === "string" ? got : id } };
  } catch (error) {
    return workshopFailure(error, { write: true });
  }
}

// ---- Evaluated delegation (#226 Route A): admit, verify, workshop-admit, assigned start ----
//
// The desk's evaluated path. Order is the ruling (R8): SEA record-only admission at the hand-off
// commit, then Horizon's own binding-read checklist, and only then anything reaches the workshop —
// first `session.caseAssignment.admit` (verify-then-establish, as the configured delegate itself),
// then the assigned start carrying only the assignment ref. Every refusal is typed by stage and
// words, and no workshop call is recorded for a step refused at admission or verification.

/** The margin Horizon requires beyond the link expiry before it will start work from a binding. */
export const BINDING_EXPIRY_MARGIN_MS = 300_000;

export type BindingVerificationCode =
  | "binding_incomplete"
  | "binding_case_mismatch"
  | "assignment_scope_mismatch"
  | "episode_mismatch"
  | "episode_kind_mismatch"
  | "delegate_mismatch"
  | "instruction_mismatch"
  | "binding_expired";

export type BindingVerification =
  | { readonly kind: "ok" }
  | { readonly kind: "refused"; readonly code: BindingVerificationCode; readonly words: string };

const SEA_ASSIGNMENT_SCOPED = /^assign:([^:\s]+):([^:\s]+):([1-9][0-9]*):([1-9][0-9]*)$/;
const HEX64 = /^[0-9a-f]{64}$/;

/**
 * The binding checklist Horizon runs on the joined read before any workshop call (#226 §3):
 * the binding's case is the target case; the Case Assignment id joins case and step; the frozen
 * Execution Episode is the one admission resolved; the episode kind is the intended kind; the
 * link delegate is the configured delegate principal; the brief is the desk's own text; and the
 * link expiry is beyond now + margin. A binding read back different from what admission returned
 * (forged or tampered in between) fails the episode/agreement checks fail-closed.
 */
export function verifyAssignmentBinding(
  view: AssignmentBindingView,
  expected: {
    readonly caseId: string;
    readonly planItemId: string;
    readonly assignmentId: string;
    readonly episodeRef: string;
    readonly kind: "evaluated" | "exploratory";
    readonly delegatePrincipal: string;
    readonly instruction: string;
    readonly now: Date;
    readonly marginMs?: number;
  },
): BindingVerification {
  const refuse = (code: BindingVerificationCode, words: string): BindingVerification => ({ kind: "refused", code, words });
  const binding = view.binding;
  const assignment = binding?.assignment;
  const link = binding?.link;
  if (!binding || !assignment || !link || !HEX64.test(binding.binding_digest)) {
    return refuse("binding_incomplete", "The case assignment record is incomplete, so Horizon cannot check it. Nothing was handed to an agent.");
  }
  if (view.case_id !== expected.caseId || assignment.case_id !== expected.caseId || link.case_id !== expected.caseId) {
    return refuse("binding_case_mismatch", "The case assignment belongs to a different case than the one this step was added to. Nothing was handed to an agent.");
  }
  const parts = SEA_ASSIGNMENT_SCOPED.exec(expected.assignmentId);
  const scopedOk =
    parts !== null &&
    parts[1] === expected.caseId &&
    parts[2] === expected.planItemId &&
    assignment.assignment_id === expected.assignmentId &&
    assignment.step_id === expected.planItemId &&
    assignment.n === Number(parts[3]) &&
    assignment.k === Number(parts[4]) &&
    link.link_id === binding.link_id &&
    link.assignment_id === expected.assignmentId;
  if (!scopedOk) {
    return refuse("assignment_scope_mismatch", "The case assignment does not join this case and step. Nothing was handed to an agent.");
  }
  if (assignment.episode_ref !== expected.episodeRef || link.episode_ref !== expected.episodeRef) {
    return refuse("episode_mismatch", "The case assignment's Execution Episode is not the episode this step froze. Nothing was handed to an agent.");
  }
  if (binding.episode_kind !== expected.kind) {
    return refuse("episode_kind_mismatch", `The case assignment was admitted for ${binding.episode_kind || "an unknown"} work, not ${expected.kind} work. Nothing was handed to an agent.`);
  }
  if (link.delegate !== expected.delegatePrincipal) {
    return refuse("delegate_mismatch", "The case assignment names a different agent than the one configured here. Nothing was handed to an agent.");
  }
  if (assignment.brief.instruction !== expected.instruction) {
    return refuse("instruction_mismatch", "The case assignment's brief is not the step's own words. Nothing was handed to an agent.");
  }
  const expiresAt = Date.parse(link.expires_at);
  const margin = expected.marginMs ?? BINDING_EXPIRY_MARGIN_MS;
  if (!Number.isFinite(expiresAt) || expiresAt <= expected.now.getTime() + margin) {
    return refuse("binding_expired", "The case assignment's link has run out (or runs out too soon), so evaluated work cannot start from it. Nothing was handed to an agent.");
  }
  return { kind: "ok" };
}

export interface DelegatedStepInput {
  readonly caseId: string;
  readonly planItemId: string;
  /** The desk text: the brief's instruction, and the words the binding must carry back. */
  readonly instruction: string;
  readonly assignment: AssignmentApproval;
  readonly delegatePrincipal: string;
  /** The existing Workbench session the assignment is admitted to; Horizon creates no session. */
  readonly delegateSessionId: string;
  /** Optional task the delegate session is already bound to in the workshop. */
  /** The digest of what the person was shown; Workbench refuses if the delegate would now use another model or folder. */
  readonly expectedDefinition?: string;
  readonly delegateTaskId?: string;
  /** The episode counter proposed at admission (SEA validates it against the freeze). */
  readonly episodeNumber?: number;
  /** The delegation instance within the episode (SEA validates it is the next unused `k`). */
  readonly delegationInstance?: number;
  readonly kind?: "evaluated" | "exploratory";
  /** The admission request id (durable locator); an identical retry replays, never re-records. */
  readonly requestId: string;
  /** The draft's W3C `traceparent` (SEA-Forge#142 R2): sent on the workshop admit and the assigned
   *  start, and reused on a retry of the same draft. Absent or malformed sends nothing extra. */
  readonly traceparent?: string;
  readonly timeoutMs?: number;
  readonly origin?: HandoffOrigin;
}

export interface DelegatedStepDeps {
  readonly admit: (request: DelegateAdmissionRequest) => Promise<Outcome<DelegateAdmissionView>>;
  readonly readBinding: (caseId: string, assignmentId: string) => Promise<Outcome<AssignmentBindingView>>;
  readonly access: Access;
  readonly now?: () => Date;
}

export type DelegatedStepStage = "admit" | "verify" | "workshop-admit" | "start";

export type DelegatedStepOutcome =
  /** A request was sent and no answer came: it may have taken effect. */
  | { readonly kind: "unknown"; readonly stage: "admit" | "workshop-admit" | "start"; readonly words: string }
  | {
      readonly kind: "ok";
      readonly value: {
        /** The SEA Case Assignment id (`assign:<case>:<item>:<n>:<k>`). */
        readonly caseAssignmentId: string;
        /** The frozen Execution Episode ref admission resolved. */
        readonly episodeRef: string;
        readonly linkId: string;
        readonly bindingDigest: string;
        /** Horizon's own Case-Step Correlation (`assign:<case>:<step>`), beside the SEA identity. */
        readonly caseStepCorrelation: string;
        /** The workshop run id when the assigned start returned one. */
        readonly runId: string | null;
        /** True when SEA reused the recorded binding instead of writing a new one. */
        readonly reused: boolean;
      };
    }
  | { readonly kind: "refused"; readonly stage: DelegatedStepStage; readonly code: string; readonly words: string };

/**
 * Hand one managed-case step to the configured delegate as evaluated work: admit at SEA
 * (record-only), verify the joined binding read against the desk's own expectations, establish
 * the assignment in the workshop as the delegate itself, then start the assigned run. Refusals
 * name their stage in words; a refusal before the workshop stages records no workshop call.
 */
export async function handOffDelegatedStep(deps: DelegatedStepDeps, input: DelegatedStepInput): Promise<DelegatedStepOutcome> {
  const kind = input.kind ?? "evaluated";
  const n = input.episodeNumber ?? 1;
  const k = input.delegationInstance ?? 1;
  const caseAssignmentId = `assign:${input.caseId}:${input.planItemId}:${n}:${k}`;
  const caseStepCorrelation = assignmentId(input.caseId, input.planItemId);
  const traceparent = forwardedTraceparent(input.traceparent);
  const traceOptions = traceparent === undefined ? undefined : { traceparent };

  const admitted = await deps.admit({
    case_id: input.caseId,
    episode_ref: { case_id: input.caseId, plan_item_id: input.planItemId, n, kind },
    assignment_id: caseAssignmentId,
    assignment: input.assignment,
    instruction: input.instruction,
    delegate_principal: input.delegatePrincipal,
    request_id: input.requestId,
  });
  if (admitted.kind !== "ok") {
    const code = admitted.kind === "refused" ? admitted.error_class : admitted.kind;
    const words = admitted.kind === "refused" ? admitted.words : admitted.words;
    if (admitted.kind === "unreachable" && admitted.maybe_written) return { kind: "unknown", stage: "admit", words };
    return { kind: "refused", stage: "admit", code, words: `Assignment admission refused: ${words}` };
  }
  const admission = admitted.value;
  if (admission.assignment_id !== caseAssignmentId || admission.case_id !== input.caseId || admission.binding.assignment.assignment_id !== caseAssignmentId) {
    return { kind: "refused", stage: "admit", code: "admission_mismatch", words: "Assignment admission refused: the case keeper admitted a different assignment than the one asked for. Nothing was handed to an agent." };
  }

  const read = await deps.readBinding(input.caseId, caseAssignmentId);
  if (read.kind !== "ok") {
    return { kind: "refused", stage: "verify", code: "binding_unreadable", words: `Assignment check: the verified assignment could not be read back. ${read.kind === "refused" ? read.words : read.words} Nothing was handed to an agent.` };
  }
  const verified = verifyAssignmentBinding(read.value, {
    caseId: input.caseId,
    planItemId: input.planItemId,
    assignmentId: caseAssignmentId,
    episodeRef: admission.episode_ref,
    kind,
    delegatePrincipal: input.delegatePrincipal,
    instruction: input.instruction,
    now: (deps.now ?? (() => new Date()))(),
  });
  if (verified.kind === "refused") {
    return { kind: "refused", stage: "verify", code: verified.code, words: `Assignment check: ${verified.words}` };
  }

  const binding = read.value.binding;
  const assignmentRef: SeaAssignmentRef = {
    caseId: input.caseId,
    assignmentId: caseAssignmentId,
    episodeRef: admission.episode_ref,
    linkId: binding.link_id,
  };
  const delegateCaller: Caller = { actor: { id: input.delegatePrincipal, kind: "agent" }, tenant: "local" };

  if (deps.access.kind !== "ready") {
    return { kind: "refused", stage: "workshop-admit", code: "workshop_not_connected", words: `Workshop admission refused: ${deps.access.words}` };
  }
  try {
    await guarded(deps.access.client.invoke("session.caseAssignment.admit", {
      assignmentRef,
      sessionId: input.delegateSessionId,
      ...(input.origin ? { origin: input.origin } : {}),
      ...(input.expectedDefinition ? { expectedDefinition: input.expectedDefinition } : {}),
      ...(input.delegateTaskId !== undefined && input.delegateTaskId !== "" ? { taskId: input.delegateTaskId } : {}),
    } as unknown as Json, traceOptions), input.timeoutMs ?? DEFAULT_WORKSHOP_TIMEOUT_MS);
  } catch (error) {
    const failure = workshopFailure(error, { write: true });
    if (failure.kind === "unreachable" && failure.maybe_done) return { kind: "unknown", stage: "workshop-admit", words: failure.words };
    return { kind: "refused", stage: "workshop-admit", code: failure.kind, words: `Workshop admission refused: ${failure.kind === "ok" ? "the workshop did not admit the assignment" : failure.words}` };
  }

  const startAssignedRun = deps.access.client.startAssignedRun;
  if (startAssignedRun === undefined) {
    return { kind: "refused", stage: "start", code: "start_not_available", words: "Workshop start refused: this workshop connection cannot start assigned work. The assignment was admitted, but no agent was started." };
  }
  let runId: string | null = null;
  try {
    const started = await guarded(startAssignedRun({ caller: delegateCaller, assignmentRef, idempotencyKey: caseAssignmentId, ...(traceparent === undefined ? {} : { traceparent }) }), input.timeoutMs ?? DEFAULT_WORKSHOP_TIMEOUT_MS);
    const got = typeof started === "object" && started !== null && !Array.isArray(started) ? (started as { runId?: unknown }).runId : undefined;
    runId = typeof got === "string" ? got : null;
  } catch (error) {
    const failure = workshopFailure(error, { write: true });
    if (failure.kind === "unreachable" && failure.maybe_done) return { kind: "unknown", stage: "start", words: failure.words };
    return { kind: "refused", stage: "start", code: failure.kind, words: `Workshop start refused: ${failure.kind === "ok" ? "the workshop did not start the assigned work" : failure.words}` };
  }

  return {
    kind: "ok",
    value: {
      caseAssignmentId,
      episodeRef: admission.episode_ref,
      linkId: binding.link_id,
      bindingDigest: binding.binding_digest,
      caseStepCorrelation,
      runId,
      reused: admission.reused,
    },
  };
}
