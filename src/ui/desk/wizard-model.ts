/**
 * The first-run wizard as data (#148). Three steps, at most five decisions: how you sign in (the method and the optional
 * Tailscale switch), what model setup to use (only "skip to inspect" exists here), and which folder to attach. The case that
 * ends the journey is the fifth. Steps are derived from what their owners hold, so nothing here can claim a success the
 * passkey ledger, the project registry or the case keeper does not show.
 */
import type { WizardIdentityMethod, WizardProviderChoice, WizardState } from "../../capabilities/workspace-records.ts";

export type WizardStepId = "identity" | "provider" | "project";

export interface WizardGap {
  readonly step: WizardStepId;
  readonly words: string;
}

export interface WizardStepView {
  readonly id: WizardStepId;
  readonly label: string;
  readonly done: boolean;
  readonly detail: string;
}

export interface WizardWorkbenchProvider {
  readonly label: string;
  readonly count: number;
}

export interface WizardView {
  readonly visible: boolean;
  readonly complete: boolean;
  readonly current: WizardStepId | null;
  readonly steps: readonly WizardStepView[];
  readonly gaps: readonly WizardGap[];
  /** Decisions taken so far, including the optional Tailscale switch. At most MAX_DECISIONS across the whole journey. */
  readonly decisionsTaken: number;
  readonly identityMethod: WizardIdentityMethod | null;
  readonly tailscale: boolean | null;
  /** True when the host was started with a public address, so the Tailscale choice has taken effect. */
  readonly tailscaleLive: boolean;
  readonly providerChoice: WizardProviderChoice | null;
  /** Live permitted provider summary from paired Workbench, or null when disconnected / unconfigured. */
  readonly workbenchProvider: WizardWorkbenchProvider | null;
  readonly project: { readonly name: string; readonly path: string; readonly world_path?: string } | null;
  /** The folder offered as the default, so attaching it is one decision. */
  readonly suggestedPath: string;
  readonly worldRef: string;
  /** The fixed code of the last refused step (from the address), or null. */
  readonly error: string | null;
}

/** Identity (method, Tailscale), provider, project, and the first case: five. */
export const MAX_DECISIONS = 5;

export function wizardOf(input: {
  readonly state: WizardState;
  /** A live operator passkey exists in the ledger. */
  readonly operatorPasskey: boolean;
  readonly skipped: boolean;
  readonly publicUrl: string | null;
  readonly workbenchProvider?: WizardWorkbenchProvider | null;
  readonly error?: string | null;
  readonly suggestedPath: string;
  readonly worldRef: string;
}): WizardView {
  const { state } = input;
  const workbenchProvider = input.workbenchProvider ?? null;
  const complete = state.completed_at !== null;
  const identityDone = state.identity !== null && input.operatorPasskey;
  const providerDone = state.provider !== null;
  const projectDone = state.project !== null;
  const identityDetail =
    state.identity === null
      ? "Choose how this desktop signs you in."
      : input.operatorPasskey
        ? "An operator passkey is enrolled."
        : state.identity.method === "loopback_passkey"
          ? "Enrol a passkey in this browser. It is not enrolled yet."
          : "Run the bootstrap command on the host and open its link. No passkey is enrolled yet.";
  const providerDetail = providerDone
    ? state.provider!.choice === "workbench"
      ? `Connected via Workbench${workbenchProvider ? ` (${workbenchProvider.label})` : ""}.`
      : "Skipped: Horizon will inspect without a model provider."
    : workbenchProvider !== null
      ? `Workbench is paired (${workbenchProvider.label}). Use it or skip to inspect.`
      : "Horizon has no model provider setup of its own. Skip to inspect.";
  const projectDetail = projectDone
    ? state.project!.world_path
      ? `Attached ${state.project!.name} (baseline world: ${state.project!.world_path}).`
      : `Attached ${state.project!.name}.`
    : "Attach the folder this desk works on (a baseline .sea/world.sea is created if none exists).";
  const steps: WizardStepView[] = [
    { id: "identity", label: "Identity and access", done: identityDone, detail: identityDetail },
    {
      id: "provider",
      label: "Model provider",
      done: providerDone,
      detail: providerDetail,
    },
    {
      id: "project",
      label: "Project and baseline world",
      done: projectDone,
      detail: projectDetail,
    },
  ];
  const first = steps.find((step) => !step.done) ?? null;
  const gaps: WizardGap[] = [];
  if (workbenchProvider === null) {
    gaps.push({ step: "provider", words: "Horizon has no model provider or harness setup of its own; only skip to inspect is available. Provider setup lives in Workbench." });
  }
  if (state.identity?.tailscale === true && input.publicUrl === null) {
    gaps.push({ step: "identity", words: "Tailscale was requested, but this host has no public address set (HORIZON_REMOTE_PUBLIC_URL), so nothing is exposed." });
  }
  return Object.freeze({
    visible: !complete && !input.skipped,
    complete,
    current: complete ? null : (first?.id ?? null),
    steps: Object.freeze(steps),
    gaps: Object.freeze(gaps),
    decisionsTaken: state.decisions.length,
    identityMethod: state.identity?.method ?? null,
    tailscale: state.identity === null ? null : state.identity.tailscale,
    tailscaleLive: input.publicUrl !== null,
    providerChoice: state.provider?.choice ?? null,
    workbenchProvider,
    project: state.project,
    suggestedPath: input.suggestedPath,
    worldRef: input.worldRef,
    error: input.error ?? null,
  });
}
