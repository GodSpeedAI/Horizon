/** What DomainForge's institution projection says about a world (`domainforge-institution/v1`). Read here, never written. */
import type { Basis, StepKind } from "./reading.ts";

export interface Interaction {
  readonly id: string; readonly semantic_ref: string; readonly declaration_key: string; readonly resource: string; readonly from: string; readonly to: string;
  readonly performed_by: string | null; readonly kind: StepKind; readonly after: readonly string[]; readonly reviews: string | null; readonly when: string | null;
  readonly requires_person: boolean; readonly within_minutes: number | null; readonly evidence: string | null; readonly basis: Basis; readonly source: readonly string[];
}
export interface ManifestRole { readonly name: string; readonly semantic_ref: string; readonly units: readonly string[]; readonly performs: readonly string[]; readonly reviews: readonly string[]; readonly independent_of: readonly string[]; readonly may_be: readonly string[] }
export interface Gap { readonly code: string; readonly element: string; readonly meaning: string; readonly blocks: boolean }
export interface Institution {
  readonly schema_version: "domainforge-institution/v1"; readonly status: "proposed"; readonly namespace: string; readonly world_ref: string;
  readonly units: readonly { readonly name: string; readonly semantic_ref: string; readonly roles: readonly string[] }[];
  readonly roles: readonly ManifestRole[]; readonly interactions: readonly Interaction[];
  readonly policies: readonly { readonly name: string; readonly rationale: string | null; readonly tags: readonly string[]; readonly separates: readonly [string, string] | null }[];
  readonly measures: readonly { readonly name: string; readonly semantic_ref: string }[]; readonly gaps: readonly Gap[];
  readonly actors?: readonly Record<string, unknown>[];
  readonly relations?: readonly { readonly name: string; readonly semantic_ref: string; readonly declaration_key: string; readonly from: string; readonly to: string; readonly kind: string; readonly via: string | null }[];
  readonly resources?: readonly { readonly name: string; readonly unit: string; readonly semantic_ref: string; readonly declaration_key: string }[];
  readonly capacities?: readonly Record<string, unknown>[];
  readonly duties?: readonly Record<string, unknown>[];
  readonly commitments?: readonly Record<string, unknown>[];
  readonly evidence_rules?: readonly Record<string, unknown>[];
}
export interface EventMap {
  readonly schema_version: "domainforge-event-map/v1"; readonly namespace: string; readonly world_ref: string;
  readonly operations: readonly { readonly operation: string; readonly semantic_ref: string; readonly declaration_key: string; readonly role: string | null; readonly source: readonly string[] }[];
  readonly concepts: readonly { readonly semantic_ref: string; readonly declaration_key: string; readonly kind: string }[];
}

export type Facts = Readonly<Record<string, string | number | boolean>>;
const decimal = (text: string): number | null => (/^[+-]?\d+(\.\d+)?$/.test(text) ? Number(text) : null);
/** The one form a condition may take. The value is one word or a text in quotes; `risk = low and urgent` asks two things. */
const CONDITION = /^\s*([A-Za-z]\w*)\s*(!=|<=|>=|=|<|>)\s*("[^"'=<>!]*[^"'=<>!\s][^"'=<>!]*"|'[^"'=<>!]*[^"'=<>!\s][^"'=<>!]*'|[^\s"'=<>!]+)\s*$/;
export const oneComparison = (when: string): boolean => CONDITION.test(when);
export interface Comparison { readonly fact: string; readonly op: string; readonly want: string; readonly number: number | null }
export function comparison(when: string): Comparison | null {
  const m = CONDITION.exec(when);
  if (!m) return null;
  const want = m[3]!.replace(/^(["'])(.*)\1$/, "$2").trim();
  return { fact: m[1]!, op: m[2]!, want, number: decimal(want) };
}
/** What two equal values share: the number, or the words in lower case. */
export const sameAs = (value: string): number | string => decimal(value) ?? value.toLowerCase();
/**
 * Whether a step applies to a case, as DomainForge defines it (its institution projection, "What a condition means"). The
 * shared fixture under test/fixtures/institution-conformance holds every component to the same answers. A fact that is
 * missing or blank gives `unknown`, never false.
 */
export function holds(when: string | null, facts: Facts): boolean | "unknown" {
  if (when === null) return true;
  const c = comparison(when);
  if (!c) return "unknown";
  const fact = Object.hasOwn(facts, c.fact) ? facts[c.fact] : "", have = String(fact).trim(), a = typeof fact === "number" ? fact : decimal(have), b = c.number;
  if (have === "") return "unknown";
  if (c.op === "=" || c.op === "!=") return (a !== null && b !== null ? a === b : have.toLowerCase() === c.want.toLowerCase()) === (c.op === "=");
  if (a === null || b === null) return "unknown";
  return c.op === "<" ? a < b : c.op === ">" ? a > b : c.op === "<=" ? a <= b : a >= b;
}

export interface Difference { readonly about: string; readonly what: "added" | "removed" | "changed"; readonly words: string }
/** What a change means, step by step, rather than which lines moved. */
export function differences(before: Institution, after: Institution): readonly Difference[] {
  const out: Difference[] = [], old = new Map(before.interactions.map((i) => [i.id, i])), now = new Map(after.interactions.map((i) => [i.id, i]));
  const show = (v: unknown): string => (v === null || v === undefined || (Array.isArray(v) && v.length === 0) ? "nothing" : Array.isArray(v) ? v.join(", ") : String(v));
  const FIELDS = { performed_by: "done by", after: "waits for", reviews: "checks", when: "applies when", requires_person: "needs a person", within_minutes: "minutes allowed", kind: "kind" } as const;
  for (const [id, i] of now) {
    const was = old.get(id);
    if (!was) { out.push({ about: id, what: "added", words: `${id} is new, done by ${i.performed_by ?? "nobody"}.` }); continue; }
    for (const [field, label] of Object.entries(FIELDS) as [keyof typeof FIELDS, string][])
      if (JSON.stringify(was[field]) !== JSON.stringify(i[field])) out.push({ about: id, what: "changed", words: `${id}, ${label}: ${show(was[field])} → ${show(i[field])}.` });
  }
  for (const id of old.keys()) if (!now.has(id)) out.push({ about: id, what: "removed", words: `${id} is gone.` });
  const code = (g: Gap) => `${g.code} ${g.element}`, had = new Set(before.gaps.map(code));
  for (const g of after.gaps) if (!had.has(code(g)) && g.code !== "STEP_INFERRED") out.push({ about: g.element, what: g.blocks ? "added" : "changed", words: g.meaning });
  return out;
}
