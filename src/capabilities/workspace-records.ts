/**
 * Durable first-run state for the cockpit: the operator's skip choice, the presenting switch,
 * and the legacy local cases recorded before the case keeper replaced the local writer (#227).
 *
 * Legacy cases are read-only forever: this module only reads them (`latestCase`); no production
 * code writes `horizon-cases` any more, and opening a case never writes a local record. Nothing
 * else about onboarding is stored: each step is derived from configuration and from these records.
 */
import type { DurableStore } from "@godspeedai/cognate-events";

/** Legacy local cases: read-only since #227. Rows stay readable under their original keys; no writer remains. */
export const CASE_COLLECTION = "horizon-cases";
export const ONBOARDING_COLLECTION = "horizon-onboarding";
/** The purpose is one line; longer text is refused, never silently cut. */
export const CASE_PURPOSE_MAX = 200;

/** A legacy local case row, in the shape the retired local writer left it. Kept for reading only. */
export interface OpenCase {
  readonly case_ref: string;
  readonly purpose: string;
  readonly opened_at: string;
  /** Who opened the case: the caller that asked, which may be an enrolled device rather than a person. */
  readonly operator: string;
  /**
   * The durable operator a device enrolment is associated with, when the caller was a device.
   * Attribution only: it says who is answerable for the device, never who asked.
   */
  readonly attributed_operator?: string;
  readonly tenant: string;
}

export type PurposeCheck = { readonly ok: true; readonly purpose: string } | { readonly ok: false; readonly code: "empty" | "too_long" };

/** Trim, then require one non-empty line within the limit. The result is what the caller passes on. */
export function checkPurpose(raw: unknown): PurposeCheck {
  const purpose = typeof raw === "string" ? raw.trim() : "";
  if (purpose === "") return { ok: false, code: "empty" };
  if (purpose.length > CASE_PURPOSE_MAX) return { ok: false, code: "too_long" };
  return { ok: true, purpose };
}

/** The most recently opened legacy case for this tenant, or null when none has been opened. */
export async function latestCase(store: DurableStore, tenant: string): Promise<OpenCase | null> {
  let latest: OpenCase | null = null;
  for (const row of await store.listRecords(CASE_COLLECTION, { tenant })) {
    const value = row.value as unknown as OpenCase;
    if (latest === null || value.opened_at > latest.opened_at) latest = value;
  }
  return latest;
}

function onboardingId(tenant: string, operator: string): string {
  return `${tenant}/${operator}`;
}

export async function setOnboardingSkipped(
  store: DurableStore,
  options: { readonly tenant: string; readonly operator: string; readonly skipped: boolean; readonly now: Date },
): Promise<void> {
  const id = onboardingId(options.tenant, options.operator);
  const current = await store.getRecord(ONBOARDING_COLLECTION, id);
  await store.commit({
    appends: [],
    records: [
      {
        collection: ONBOARDING_COLLECTION,
        id,
        expectedVersion: current?.version ?? 0,
        value: { tenant: options.tenant, operator: options.operator, skipped: options.skipped, at: options.now.toISOString() },
      },
    ],
  });
}

export async function onboardingSkipped(store: DurableStore, tenant: string, operator: string): Promise<boolean> {
  const row = await store.getRecord(ONBOARDING_COLLECTION, onboardingId(tenant, operator));
  return row?.value.skipped === true;
}

/** Presenting switch (stage 1): `presenting:<tenant>:<operator>` -> `{on}` in `horizon-ui-state`. */
export const UI_STATE_COLLECTION = "horizon-ui-state";
const presentingId = (tenant: string, operator: string): string => `presenting:${tenant}:${operator}`;

export async function setPresenting(store: DurableStore, options: { readonly tenant: string; readonly operator: string; readonly on: boolean }): Promise<void> {
  const id = presentingId(options.tenant, options.operator);
  const current = await store.getRecord(UI_STATE_COLLECTION, id);
  await store.commit({ appends: [], records: [{ collection: UI_STATE_COLLECTION, id, expectedVersion: current?.version ?? 0, value: { on: options.on } }] });
}

export async function presentingOn(store: DurableStore, tenant: string, operator: string): Promise<boolean> {
  const row = await store.getRecord(UI_STATE_COLLECTION, presentingId(tenant, operator));
  return row?.value.on === true;
}

/**
 * The unified first-run wizard's persisted choices (#148). One row per tenant and operator in the onboarding
 * collection, keyed apart from the skip row. Only the operator's decisions and the completion time are stored;
 * whether a passkey exists or a project is attached is always read from its own owner, never copied here.
 */
export type WizardIdentityMethod = "loopback_passkey" | "headless_bootstrap";
export type WizardProviderChoice = "skip_to_inspect" | "workbench";

export interface WizardState {
  readonly identity: { readonly method: WizardIdentityMethod; readonly tailscale: boolean } | null;
  readonly provider: { readonly choice: WizardProviderChoice } | null;
  readonly project: { readonly name: string; readonly path: string; readonly world_path?: string } | null;
  /** The user decisions taken so far, one entry per decision, in order. */
  readonly decisions: readonly string[];
  readonly completed_at: string | null;
}

export const EMPTY_WIZARD: WizardState = Object.freeze({ identity: null, provider: null, project: null, decisions: [], completed_at: null });

const wizardId = (tenant: string, operator: string): string => `wizard:${tenant}/${operator}`;

export async function readWizard(store: DurableStore, tenant: string, operator: string): Promise<WizardState> {
  const row = await store.getRecord(ONBOARDING_COLLECTION, wizardId(tenant, operator));
  if (row === null || row === undefined) return EMPTY_WIZARD;
  return { ...EMPTY_WIZARD, ...(row.value as unknown as Partial<WizardState>) };
}

export async function writeWizard(
  store: DurableStore,
  options: { readonly tenant: string; readonly operator: string; readonly state: WizardState },
): Promise<void> {
  const id = wizardId(options.tenant, options.operator);
  const current = await store.getRecord(ONBOARDING_COLLECTION, id);
  await store.commit({
    appends: [],
    records: [{ collection: ONBOARDING_COLLECTION, id, expectedVersion: current?.version ?? 0, value: { ...options.state } as never }],
  });
}
