import type { VerifierTemplate } from "../domain/expectation.ts";
import type { SetupName } from "./setup.ts";
import type { CapacityAllowance, PaymentEntry } from "../domain/payment.ts";

export type DeploymentProfile = "local_operator" | "shared_remote";

export interface IdentityConfig {
  readonly source: "os_session" | "identity_provider";
  readonly operator_prefix: string;
  readonly agent_prefix: string;
  /**
   * The local human operator's durable ref (`actor:<id>`), the principal every local session and
   * approval is attributed to. Configured here, overridable at startup by HORIZON_OPERATOR_REF.
   * Never derived from the OS account, so it survives a change of service account or UID.
   */
  readonly operator_ref: string;
  readonly identity_provider?: string;
}

export interface SecretsConfig {
  readonly mode: "per_launch";
  readonly path: string;
}

export interface TransportConfig {
  readonly connect: "loopback";
  readonly http: "loopback";
  readonly gui: "loopback";
}

export interface ContextKernelConfig {
  /** argv for the Context Kernel stdio server, e.g. `["context-kernal", "serve", ...]`. */
  readonly command: readonly string[];
  /** Corpus the debugger queries. An opaque id, never a path. */
  readonly corpus_id: string;
}

/**
 * Case economics (HC-06): an optional, read-only binding to a RealityTrace store that holds agent events.
 * It is NOT the obligation store: that one has its own data home. Absent means the view says how to enable it.
 */
export interface EconomicsConfig {
  /** The `realitytrace` binary. Only `repo list`, `ledger export`, `projections export` and `ledger verify` are ever run. */
  readonly realitytrace_bin: string;
  /** XDG_DATA_HOME of the store to read (the agent tap's). Absent: RealityTrace's own default location. */
  readonly data_home?: string;
  readonly state_home?: string;
}

/** One record store Horizon reads (`[[records.sources]]`). `personal` has no paths: RealityTrace's own default location, read-only. */
export interface RecordSource {
  readonly name: string;
  readonly kind: "personal" | "workshop" | "horizon";
  readonly data_home?: string;
  readonly state_home?: string;
}

export interface RecordsConfig {
  readonly sources: readonly RecordSource[];
}

/** One SOP 5.1 currency ceiling of a configured assignment approval (#226): the currency, its limit
 *  (a number, or `"unknown"` for an unmeasured currency — never 0), and its fixed unit. */
export interface AssignmentBudgetEntryConfig {
  readonly currency: "time" | "attention" | "money" | "risk" | "recovery";
  readonly limit: number | "unknown";
  readonly unit: string;
}

/** Where the workshop (Cognate Workbench) listens and where its Horizon key file lives. */
export interface WorkshopConfig {
  readonly url: string;
  readonly key_path: string;
  /** False switches saving notes with a Workbench source off. What was saved stays readable. Default: on. */
  readonly source_notes?: boolean;
  /** The workshop agent that is given handed-off steps. Absent: steps can be handed off but not given to an agent. */
  readonly expert_id?: string;
  readonly workspace_id?: string;
  /**
   * The Workbench agent principal delegated steps are admitted for (#226 Route A): a provisionable
   * actorId (`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`), presented by an operator-minted agent-kind
   * Workbench session. Horizon never issues this session itself. Absent: no evaluated delegation;
   * handed-off steps keep the exploratory expert path.
   */
  readonly delegate_principal?: string;
  /** The existing Workbench session delegated starts are admitted to (`session.caseAssignment.admit`
   *  target). Horizon does not create Workbench sessions; the session is the operator's. */
  readonly delegate_session_id?: string;
  /** The task the delegate session is already bound to in the Workbench, when one is addressed.
   *  Presented to the workshop admit only; the binding must already exist there. */
  readonly delegate_task_id?: string;
  /** The workshop Task an ordinary agent hand-off answers to. The operator approved its criterion there;
   *  the workshop refuses a case hand-off that names no such Task. Absent: the desk offers no agent. */
  readonly task_id?: string;
  /** The operator-minted agent-kind delegate session's key file (mode 0600), read like `key_path`.
   *  Absent: the operator `key_path` is used and the delegate caller is presented in-process only —
   *  a live workshop will refuse it, fail-closed. */
  readonly delegate_key_path?: string;
  /** The domain meaning of the AssignmentApproval composed at admission (#226 R6), shown in the
   *  hand-off preview. Explicit operator configuration, never derived or defaulted. */
  readonly assignment_domain_meaning?: string;
  /** The five currency ceilings of that approval: exactly one entry per SOP 5.1 currency. */
  readonly assignment_budget?: readonly AssignmentBudgetEntryConfig[];
}

export interface UiConfig {
  readonly timezone: string;
}

export interface HorizonConfig {
  readonly deployment_profile: DeploymentProfile;
  readonly bind_host: string;
  readonly port: number;
  readonly world_alias: string;
  readonly world_ref: string;
  readonly runtime_store: string;
  readonly research_command: readonly string[];
  /**
   * Absent when no Context Kernel is bound. Absence is `absent`, never `unavailable`: Horizon must
   * not report "the server is down" about a server nobody configured (REQ-STACK-005).
   */
  readonly context_kernel?: ContextKernelConfig;
  readonly identity: IdentityConfig;
  readonly secrets: SecretsConfig;
  readonly transports: TransportConfig;
  /** HORIZON-001 1.1.0: operator-owned capability bindings for operations beyond the structural moves. */
  readonly operations: readonly OperationBindingConfig[];
  /** REQ-NAV-009: allowances per (currency, unit); absent means no capacity is configured. */
  readonly capacity: readonly CapacityAllowance[];
  /** REQ-NAV-011/012: how verifiers are confined and how late a closure may be recorded. Absent: no settlement. */
  readonly settlement?: SettlementConfig;
  /** HC-06: where case economics are read from. Absent: the economics view shows an honest "not configured". */
  readonly economics?: EconomicsConfig;
  /** Operator-to-SEA-Forge-actor mapping for remote and desktop sessions. Absent: the single-operator development default. */
  readonly operators?: OperatorsConfig;
  /** Setup stage 0: the record stores Horizon reads. Absent: none configured. */
  readonly records?: RecordsConfig;
  readonly workshop?: WorkshopConfig;
  readonly ui?: UiConfig;
}

/**
 * Which SEA-Forge actor each durable operator acts as. The only source of a session's SEA-Forge actor:
 * never a request field, header or cookie. Validated at startup against the identity store.
 */
export interface OperatorsConfig {
  /** The durable operator the cockpit's own (desktop) session approves pairing for. */
  readonly desktop_operator?: string;
  /** Actors the gateway may present `on_behalf_of`; every mapped actor must be listed. */
  readonly delegable_actors?: readonly string[];
  /** Durable operator id to SEA-Forge actor id. */
  readonly actors: Readonly<Record<string, string>>;
}

/** One operation's reviewed, versioned capability binding (SPEC-CR-002 §1, §4). */
export interface OperationBindingConfig {
  readonly operation_ref: string;
  readonly label: string;
  readonly reversibility: "read_only" | "reversible" | "compensable" | "irreversible" | "unknown";
  /** `required` makes even a read_only operation require operational settlement. */
  readonly settlement?: "required";
  /** Declared bounds (and optional predictions); coverage is judged by the payment gate, not at load. */
  readonly payment: readonly PaymentEntry[];
  readonly verifier?: VerifierTemplate;
  /** Where each pinned artifact lives on this host, by artifact name. */
  readonly verifier_paths: Readonly<Record<string, string>>;
}

export interface SettlementConfig {
  /** The confinement prefix every verifier runs under (e.g. an attested bubblewrap with a read-only view, no network). */
  readonly launcher: readonly string[];
  readonly close_grace_s: number;
  /**
   * Directory holding the verifier's read-only snapshot of the store (`app.sqlite` inside it). The launcher mounts
   * this, not the live store's directory. Absent: `verifier-snapshot` beside the live store's directory.
   */
  readonly snapshot_dir?: string;
}

export interface LoadedConfig {
  readonly config: HorizonConfig;
  readonly operator: {
    readonly principal: { readonly id: string; readonly kind: "user" };
    readonly tenant: string;
    /** The operator ref the configuration file names, before HORIZON_OPERATOR_REF overrides it (the one operator the config names). */
    readonly configuredRef: string;
  };
  readonly launchSecret: string;
  readonly secretPath: string;
  /** The agent door's key: stable across starts, read from `agentKeyPath`. */
  readonly agentKey: string;
  readonly agentKeyPath: string;
  /** The agents' registry, beside agent.key: each agent's key id, name and the hash of its key. Never a key. */
  readonly agentRegistryPath: string;
  /** `HORIZON_SETUP`; undefined when unset (Horizon behaves as before). */
  readonly setup?: SetupName;
}
