/** The first scenario for an organization. Every number in it is an assumption and says so; the person changes what they know. */
import type { Institution } from "../../../domain/organization/manifest.ts";
import type { Scenario } from "../../../domain/organization/simulate.ts";

const USUAL = { intake: [5, 10, 20], work: [20, 45, 120], decision: [15, 30, 90], review: [10, 20, 45], settlement: [5, 10, 20] } as const;
/** A fact named in a condition gets one value on each side, evenly likely until somebody knows better. */
export function factsAsked(institutions: readonly Institution[]): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const { when } of institutions.flatMap((i) => i.interactions)) {
    const m = when ? /^\s*(\w+)\s*(!=|<=|>=|=|<|>)\s*(.+?)\s*$/.exec(when) : null;
    if (!m || out[m[1]!]) continue;
    out[m[1]!] = m[2] === "=" || m[2] === "!=" ? { [m[3]!]: 0.25, other: 0.75 } : { [String(Number(m[3]) - 1)]: 0.5, [String(Number(m[3]) + 1)]: 0.5 };
  }
  return out;
}
export function firstScenario(institution: Institution, others: readonly Institution[], kept?: Scenario): Scenario {
  const all = [institution, ...others], steps: Scenario["steps"] = Object.fromEntries(all.flatMap((i) => i.interactions).map((s) => [s.id, kept?.steps[s.id] ?? { minutes: [...USUAL[s.kind]] as [number, number, number], ...(s.reviews ? { notices: 0.8 } : s.kind === "decision" ? { wrong: 0.1 } : {}) }]));
  const people = Object.fromEntries(all.flatMap((i) => i.roles).map((r) => [r.name, kept?.people[r.name] ?? 1]));
  return { id: `s-${institution.namespace}`.slice(0, 60), title: "Ordinary weeks", seed: 1, runs: 20, minutes: 28_800, arrivals: { kind: "random", every_minutes: 240 }, assumptions: [], ...kept, facts: { ...factsAsked(all), ...kept?.facts }, steps, people };
}
export const withAssumptions = (s: Scenario): Scenario => ({ ...s, assumptions: [
  { what: "How long each step takes, how often it goes wrong and how often a check notices", value: `${Object.keys(s.steps).length} steps`, basis: "assumed", source: "Typed in on this desk" },
  { what: "How many people hold each role", value: `${Object.values(s.people).reduce((a, b) => a + b, 0)} people`, basis: "assumed", source: "Typed in on this desk" },
  { what: "Working hours, no breaks or holidays", value: "480 minutes a day", basis: "assumed", source: "Built into the simulation" },
] });
