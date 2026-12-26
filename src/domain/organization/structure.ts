/**
 * Structural checks by trying every case: each value a condition can tell apart, and every order in which steps can
 * finish. This is a complete search of a small model, not a proof about the organization, and it says how far it looked.
 */
import { holds, type Facts, type Institution } from "./manifest.ts";

export interface Finding { readonly code: "STUCK" | "UNCHECKED_DECISION" | "NEVER_HAPPENS" | "ONE_PERSON_BOTH_SIDES" | "EARLY_SETTLEMENT"; readonly step: string; readonly facts: Facts; readonly words: string }
export interface StructureResult { readonly evidence_class: "searched"; readonly complete: boolean; readonly states: number; readonly situations: number; readonly findings: readonly Finding[] }
const LIMIT = 200_000;

/** One value on each side of every condition, so no situation the model can tell apart is left out. */
export function situations(institution: Institution): readonly Facts[] {
  const values = new Map<string, Set<string | number>>();
  for (const { when } of institution.interactions) {
    const m = when ? /^\s*(\w+)\s*(!=|<=|>=|=|<|>)\s*(.+?)\s*$/.exec(when) : null;
    if (!m) continue;
    const set = values.get(m[1]!) ?? new Set(), n = Number(m[3]);
    if (m[2] === "=" || m[2] === "!=") { set.add(m[3]!); set.add("anything else"); } else for (const v of [n - 1, n, n + 1]) set.add(v);
    values.set(m[1]!, set);
  }
  return [...values].reduce<Facts[]>((all, [fact, set]) => all.flatMap((f) => [...set].map((v) => ({ ...f, [fact]: v }))), [{}]);
}

export function searchStructure(institution: Institution, holders: Readonly<Record<string, string>> = {}): StructureResult {
  const steps = institution.interactions, bit = new Map(steps.map((s, n) => [s.id, 1n << BigInt(n)])), all = (1n << BigInt(steps.length)) - 1n;
  const findings = new Map<string, Finding>(), happens = new Set<string>(), worlds = situations(institution);
  const found = (f: Finding): void => { const key = `${f.code} ${f.step}`; if (!findings.has(key)) findings.set(key, f); };
  let states = 0, complete = true;
  for (const facts of worlds) {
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
  for (const s of steps) if (!happens.has(s.id)) found({ code: "NEVER_HAPPENS", step: s.id, facts: {}, words: `No situation ever leads to ${s.id}.` });
  for (const role of institution.roles) for (const other of role.independent_of)
    if (role.name < other && holders[role.name] && holders[role.name] === holders[other]) found({ code: "ONE_PERSON_BOTH_SIDES", step: `${role.name}, ${other}`, facts: {}, words: `${holders[role.name]} would be both ${role.name} and ${other}, which must stay apart.` });
  return { evidence_class: "searched", complete, states, situations: worlds.length, findings: [...findings.values()] };
}
const describe = (facts: Facts): string => Object.entries(facts).map(([k, v]) => `${k.replace(/_/g, " ")} is ${v}`).join(" and ") || "any case arrives";
