// The chain from a goal to what was kept, checked by the contract every GodSpeed system shares (CEP,
// GODSPEED-PROFILES-v1 §3.3). Workbench works a chain out; Horizon shows it to someone who decides on it, so it checks
// for itself that the chain says what its records say. The cases in test/fixtures/work-chain are CEP's own.
import { createHash } from "node:crypto";

export const CHAIN = ["goal", "rules", "work", "evidence", "kept"] as const;
export type ChainState = "holds" | "broken" | "open";
/** Whose definitions each part is read by. */
export const OWNERS: Readonly<Record<(typeof CHAIN)[number], string>> = { goal: "domainforge", rules: "sea-forge", work: "realitytrace", evidence: "cep", kept: "cognate" };

interface Ref { readonly ref: string; readonly authority_ref?: string; readonly withheld?: unknown; readonly rests_on?: string }
export interface Stage { readonly stage: string; readonly meaning_owner: string; readonly state: ChainState; readonly words: string; readonly missing: readonly string[]; readonly refs: readonly Ref[]; readonly digest: string }
export interface SharedChain {
  readonly work_ref: string; readonly state: ChainState; readonly stops_at?: string; readonly stages: readonly Stage[];
  readonly authorities: readonly { readonly authority_ref: string; readonly state: string; readonly ended_at?: string }[];
  readonly effects: readonly { readonly effect_ref: string; readonly authority_ref: string; readonly state: string; readonly committed_at?: string }[];
}

/** Keys in order, absent ones left out: the text the digests are made of. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => canonical(v === undefined ? null : v)).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
const digest = (value: unknown): string => `sha256:${createHash("sha256").update(canonical(value)).digest("hex")}`;
/** Each part's fingerprint covers the part and the one before it; the first follows the work's name. */
export const workDigest = (ref: string): string => digest({ work_ref: ref });
export const stageDigest = (above: string, stage: Omit<Stage, "digest">): string => digest({ previous: above, stage });
const twice = (names: readonly string[]): boolean => new Set(names).size !== names.length;

/** What the chain says that its own records do not bear out. Empty when it may be shown as it is. */
export function chainFaults(chain: SharedChain): string[] {
  const { stages, authorities, effects } = chain, faults: string[] = [];
  if (stages.length !== CHAIN.length || CHAIN.some((part, i) => stages[i]!.stage !== part || stages[i]!.meaning_owner !== OWNERS[part])) return ["Its five parts are not the ones it must have."];

  // What came over the wire only claims this shape, and a reference that names nothing is none.
  const named = (r: unknown): boolean => typeof r === "object" && r !== null && typeof (r as Ref).ref === "string" && (r as Ref).ref.trim() !== "";
  if (!stages.every((s) => Array.isArray(s.refs) && s.refs.every(named))) return ["One of its references names no record."];

  let above = workDigest(chain.work_ref);
  for (const { digest: said, ...stage } of stages) {
    if (said !== stageDigest(above, stage)) faults.push(`The fingerprint of its ${stage.stage} does not match.`);
    above = said;
    if (stage.state !== "holds") continue;
    if (stage.missing.length) faults.push(`Its ${stage.stage} holds while something is missing.`);
    if (!stage.refs.length) faults.push(`Its ${stage.stage} holds and names no record.`);
    if (stage.refs.some((r) => r.withheld !== undefined)) faults.push(`Its ${stage.stage} holds on a record that is withheld.`);
  }
  const stops = stages.find((s) => s.state === "broken") ?? stages.find((s) => s.state === "open");
  if (chain.state !== (stops?.state ?? "holds") || chain.stops_at !== stops?.stage) faults.push("It says something else than its parts.");

  const known = new Map(authorities.map((a) => [a.authority_ref, a])), ended = (ref: string): boolean => ["revoked", "expired"].includes(known.get(ref)?.state ?? "");
  if (authorities.some((a) => ended(a.authority_ref) && a.ended_at === undefined)) faults.push("Authority ended, and it does not say when.");
  if (twice(authorities.map((a) => a.authority_ref)) || twice(effects.map((e) => e.effect_ref))) faults.push("It lists something twice.");
  for (const { authority_ref: under, withheld } of stages.flatMap((s) => s.refs)) {
    if (under === undefined) continue;
    if (!known.has(under)) faults.push("A record is under authority that it does not name.");
    else if (ended(under) && withheld === undefined) faults.push("A record is still shown although the authority for it has ended.");
  }
  for (const e of effects) {
    const end = known.get(e.authority_ref)?.ended_at;
    if (!known.has(e.authority_ref)) faults.push("Something was done under authority that it does not name.");
    if (e.state === "committed" && e.committed_at === undefined) faults.push("Something was done, and it does not say when.");
    if (ended(e.authority_ref) && e.state === "pending") faults.push("Something is still to happen although the authority for it has ended.");
    if (ended(e.authority_ref) && e.state === "committed" && e.committed_at !== undefined && end !== undefined && e.committed_at >= end) faults.push("Something was done after the authority for it had ended.");
  }
  if (stages[2]!.state === "holds" && effects.some((e) => e.state === "pending" || e.state === "unknown")) faults.push("Its work holds while something is not settled.");

  const kept = stages[4]!;
  if (kept.state === "holds" && (kept.refs.some((r) => r.rests_on !== stages[3]!.digest) || stages.slice(0, 4).some((s) => s.state !== "holds"))) faults.push("What was kept rests on other evidence.");
  return faults;
}
