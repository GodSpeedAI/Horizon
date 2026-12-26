/**
 * Structural checks by trying every case: each value a condition can tell apart, and every order in which steps can
 * finish. This is a complete search of a small model, not a proof about the organization, and it says how far it looked.
 */
import { comparison, holds, sameAs, type Comparison, type Facts, type Institution } from "./manifest.ts";

export interface Finding { readonly code: "STUCK" | "UNCHECKED_DECISION" | "NEVER_HAPPENS" | "ONE_PERSON_BOTH_SIDES" | "EARLY_SETTLEMENT"; readonly step: string; readonly facts: Facts; readonly words: string }
export interface StructureResult { readonly evidence_class: "searched"; readonly complete: boolean; readonly states: number; readonly situations: number; readonly findings: readonly Finding[] }
const LIMIT = 200_000;

/** The values a fact must take to tell every condition on it apart: each one named, one no condition names, and one in each gap between limits. */
function valuesOf(asked: readonly Comparison[]): readonly (string | number)[] {
  const named = new Map(asked.filter((c) => c.op === "=" || c.op === "!=").map((c) => [sameAs(c.want), c.number ?? c.want]));
  const limits = asked.some((c) => c.op !== "=" && c.op !== "!=") ? [...new Set(asked.flatMap((c) => (c.number === null ? [] : [c.number])))].sort((a, b) => a - b) : [];
  const out = new Map<string | number, string | number>(named);
  for (const [n, t] of limits.entries()) for (const v of [n === 0 ? t - 1 : (limits[n - 1]! + t) / 2, t, ...(n === limits.length - 1 ? [t + 1] : [])]) out.set(v, v);
  if (named.size && (limits.length === 0 || [...named.values()].some((v) => typeof v === "string"))) {
    let other = "anything else";
    for (let n = 2; out.has(other); n++) other = `anything else ${n}`;
    out.set(other, other);
  }
  return [...out.values()];
}
/** Every combination, one at a time, so that a model with very many is never held all at once. */
function* situations(institution: Institution): Generator<Facts> {
  const asked = new Map<string, Comparison[]>();
  for (const { when } of institution.interactions) {
    const c = when ? comparison(when) : null;
    if (c) asked.set(c.fact, [...(asked.get(c.fact) ?? []), c]);
  }
  const axes = [...asked].map(([fact, all]) => [fact, valuesOf(all)] as const).filter(([, values]) => values.length > 0);
  const at = axes.map(() => 0);
  for (;;) {
    yield Object.fromEntries(axes.map(([fact, values], n) => [fact, values[at[n]!]!]));
    let n = axes.length - 1;
    while (n >= 0 && ++at[n]! === axes[n]![1].length) at[n--] = 0;
    if (n < 0) return;
  }
}

export function searchStructure(institution: Institution, holders: Readonly<Record<string, string>> = {}): StructureResult {
  const steps = institution.interactions, bit = new Map(steps.map((s, n) => [s.id, 1n << BigInt(n)])), all = (1n << BigInt(steps.length)) - 1n;
  const findings = new Map<string, Finding>(), happens = new Set<string>();
  const found = (f: Finding): void => { const key = `${f.code} ${f.step}`; if (!findings.has(key)) findings.set(key, f); };
  let states = 0, tried = 0, complete = true;
  for (const facts of situations(institution)) {
    if (states >= LIMIT) complete = false;
    if (!complete) break;
    tried++;
    const active = steps.filter((s) => holds(s.when, facts) !== false), on = new Set(active.map((s) => s.id));
    active.forEach((s) => happens.add(s.id));
    const start = steps.reduce((mask, s) => (on.has(s.id) ? mask : mask | bit.get(s.id)!), 0n);
    for (const s of active)
      if (s.kind === "decision" && !active.some((r) => r.reviews === s.id))
        found({ code: "UNCHECKED_DECISION", step: s.id, facts, words: `When ${describe(facts)}, nobody checks the decision in ${s.id}.` });
    const seen = new Set<bigint>([start]), todo = [start];
    while (todo.length) {
      const mask = todo.pop()!;
      if (++states > LIMIT) { complete = false; break; }
      const open = active.filter((s) => !(mask & bit.get(s.id)!) && s.after.every((a) => bit.has(a) && mask & bit.get(a)!));
      if (open.length === 0 && mask !== all) for (const s of active.filter((x) => !(mask & bit.get(x.id)!))) found({ code: "STUCK", step: s.id, facts, words: `When ${describe(facts)}, ${s.id} can never start, so the case never ends.` });
      for (const s of open) {
        if (s.kind === "settlement") {
          const unchecked = active.find((r) => r.reviews !== null && r.id !== s.id && !(mask & bit.get(r.id)!));
          if (unchecked) found({ code: "EARLY_SETTLEMENT", step: s.id, facts, words: `When ${describe(facts)}, the case can be closed in ${s.id} before ${unchecked.id} has checked anything.` });
        }
        const then = mask | bit.get(s.id)!;
        if (!seen.has(then)) { seen.add(then); todo.push(then); }
      }
    }
  }
  // A step not met yet may be met in a situation that was not tried.
  if (complete) for (const s of steps) if (!happens.has(s.id)) found({ code: "NEVER_HAPPENS", step: s.id, facts: {}, words: `No situation ever leads to ${s.id}.` });
  for (const role of institution.roles) for (const other of role.independent_of)
    if (role.name < other && holders[role.name] && holders[role.name] === holders[other]) found({ code: "ONE_PERSON_BOTH_SIDES", step: `${role.name}, ${other}`, facts: {}, words: `${holders[role.name]} would be both ${role.name} and ${other}, which must stay apart.` });
  return { evidence_class: "searched", complete, states, situations: tried, findings: [...findings.values()] };
}
const describe = (facts: Facts): string => Object.entries(facts).map(([k, v]) => `${k.replace(/_/g, " ")} is ${v}`).join(" and ") || "any case arrives";
