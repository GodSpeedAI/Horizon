/**
 * Test-only seeding for legacy `horizon-cases` rows (#227).
 *
 * This helper is the sole `horizon-cases` writer left in the codebase after the
 * production `openCase()` writer was retired: it writes committed-fixture rows
 * straight to the store, exactly as the old local writer left them on disk, so
 * the labelled legacy read path can be exercised without re-authorising anything.
 * Production code must never import this module.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DurableStore, Json } from "@godspeedai/cognate-events";
import { CASE_COLLECTION, type OpenCase } from "../../src/capabilities/workspace-records.ts";

export interface LegacyCaseFixture {
  readonly collection: string;
  readonly records: readonly { readonly id: string; readonly value: OpenCase }[];
}

export const LEGACY_CASE_REF = "case:11111111-1111-4111-8111-111111111111";
export const LEGACY_CASE_REF_2 = "case:22222222-2222-4222-8222-222222222222";

export function legacyCaseFixture(): LegacyCaseFixture {
  const raw = JSON.parse(readFileSync(join(import.meta.dir, "..", "fixtures", "convergence-legacy-case.json"), "utf8")) as LegacyCaseFixture;
  if (raw.collection !== CASE_COLLECTION) throw new Error(`legacy fixture collection must be ${CASE_COLLECTION}, got ${raw.collection}`);
  if (!Array.isArray(raw.records) || raw.records.length === 0) throw new Error("legacy fixture must carry at least one record");
  for (const record of raw.records) {
    const value = record.value as unknown as Record<string, unknown>;
    if (record.id !== value.case_ref) throw new Error(`legacy fixture id ${record.id} must equal its case_ref`);
    if (typeof value.case_ref !== "string" || !value.case_ref.startsWith("case:")) throw new Error("legacy fixture case_ref must be a case: key");
    for (const key of ["purpose", "opened_at", "operator", "tenant"] as const) {
      if (typeof value[key] !== "string" || (value[key] as string) === "") throw new Error(`legacy fixture record ${record.id} is missing ${key}`);
    }
  }
  return raw;
}

export interface SeedLegacyOptions {
  readonly tenant: string;
  /** Overrides the fixture operator (and only the operator) so the row belongs to the test desk's caller. */
  readonly operator?: string;
}

const seededValue = (record: LegacyCaseFixture["records"][number], options: SeedLegacyOptions): OpenCase => ({
  ...record.value,
  tenant: options.tenant,
  ...(options.operator === undefined ? {} : { operator: options.operator }),
});

const seedRecords = async (store: DurableStore, records: LegacyCaseFixture["records"], options: SeedLegacyOptions): Promise<readonly OpenCase[]> => {
  const values = records.map((record) => seededValue(record, options));
  await store.commit({
    appends: [],
    records: values.map((value) => ({
      collection: CASE_COLLECTION,
      id: value.case_ref,
      expectedVersion: 0,
      value: value as unknown as { readonly [key: string]: Json },
    })),
  });
  return values;
};

/** Seed every fixture row, in fixture order. Returns the rows as written. */
export async function seedLegacyCases(store: DurableStore, options: SeedLegacyOptions): Promise<readonly OpenCase[]> {
  return seedRecords(store, legacyCaseFixture().records, options);
}

/** Seed the first (representative) fixture row only, as the pre-retirement tests did with one `openCase` call. */
export async function seedLegacyCase(store: DurableStore, options: SeedLegacyOptions): Promise<OpenCase> {
  const seeded = await seedRecords(store, legacyCaseFixture().records.slice(0, 1), options);
  return seeded[0]!;
}
