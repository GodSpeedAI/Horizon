/** The first scenario for an organization. Every number in it is an assumption and says so; the person changes what they know. */
import type { Institution } from "../../../domain/organization/manifest.ts";
import type { Scenario } from "../../../domain/organization/simulate.ts";

const USUAL = { intake: [5, 10, 20], work: [20, 45, 120], decision: [15, 30, 90], review: [10, 20, 45], settlement: [5, 10, 20] } as const;
type Chances = Record<string, number>;
/**
 * The values of each fact that the conditions of all these arrangements can tell apart, and one that none of them names,
 * likely as not until somebody knows better. Values are compared the way a condition compares them.
 */
export function factsAsked(institutions: readonly Institution[]): Record<string, Chances> {
  const asked = new Map<string, { named: Map<string, string>; edges: number[] }>();
  for (const { when } of institutions.flatMap((i) => i.interactions)) {
    const m = when ? /^\s*(\w+)\s*(!=|<=|>=|=|<|>)\s*(.+?)\s*$/.exec(when) : null;
    if (!m) continue;
    const want = m[3]!.replace(/^(["'])(.*)\1$/, "$2").trim(), of = asked.get(m[1]!) ?? { named: new Map<string, string>(), edges: [] };
    if (m[2] === "=" || m[2] === "!=") of.named.set(same(want), want);
    else if (Number.isFinite(Number(want))) of.edges.push(Number(want) - 1, Number(want) + 1);
    asked.set(m[1]!, of);
  }
  return Object.fromEntries([...asked].map(([fact, { named, edges }]) => {
    if (!edges.length) {
      let other = "other";
      for (let n = 2; named.has(same(other)); n++) other = `other ${n}`;
      const share = 1 / (named.size + 3);
      return [fact, filled([...named.values()], () => share, other)];
    }
    // With numbers on both sides of every limit, only an edge that is itself named leaves no value outside the names.
    const eq = new Set(named.keys());
    for (const n of edges) named.set(same(String(n)), String(n));
    if (edges.every((n) => eq.has(same(String(n))))) named.set("", String(Math.max(...edges) + 1));
    const all = [...named.values()];
    return [fact, filled(all.slice(0, -1), () => 1 / all.length, all.at(-1)!)];
  }));
}
const same = (value: string): string => (value.trim() !== "" && Number.isFinite(Number(value)) ? String(Number(value)) : value.toLowerCase());
/** The last value takes what is left, so the chances add up to 1. */
function filled(values: readonly string[], chance: (v: string) => number, last: string): Chances {
  const out = Object.fromEntries(values.map((v) => [v, chance(v)]));
  return { ...out, [last]: Math.max(0, 1 - Object.values(out).reduce((a, b) => a + b, 0)) };
}
/** One value made more or less likely; the others keep their proportions and take the rest. */
export function shared(chances: Readonly<Chances>, value: string, chance: number): Chances {
  const others = Object.keys(chances).filter((v) => v !== value), before = others.reduce((a, v) => a + chances[v]!, 0), p = others.length ? Math.min(1, Math.max(0, chance)) : 1;
  return Object.fromEntries(Object.keys(chances).map((v) => [v, v === value ? p : (1 - p) * (before > 0 ? chances[v]! / before : 1 / others.length)]));
}
/** What a person already chose stays. A value that is new gets its usual share, and the earlier ones make room for it. */
function merged(asked: Record<string, Chances>, kept: Scenario["facts"] = {}): Scenario["facts"] {
  return { ...asked, ...Object.fromEntries(Object.entries(kept).map(([fact, chances]) => {
    const known = new Set(Object.keys(chances).map(same)), fresh = Object.entries(asked[fact] ?? {}).filter(([v]) => !known.has(same(v)) && !/^other( \d+)?$/.test(v));
    if (!fresh.length) return [fact, chances];
    const room = 1 - Math.min(0.9, fresh.reduce((a, [, p]) => a + p, 0)), all = [...fresh, ...Object.entries(chances).map(([v, p]) => [v, p * room] as const)], total = all.reduce((a, [, p]) => a + p, 0);
    return [fact, Object.fromEntries(all.map(([v, p]) => [v, p / total]))];
  })) };
}
export function firstScenario(institution: Institution, others: readonly Institution[], kept?: Scenario): Scenario {
  const all = [institution, ...others], steps: Scenario["steps"] = Object.fromEntries(all.flatMap((i) => i.interactions).map((s) => [s.id, kept?.steps[s.id] ?? { minutes: [...USUAL[s.kind]] as [number, number, number], ...(s.reviews ? { notices: 0.8 } : s.kind === "decision" ? { wrong: 0.1 } : {}) }]));
  const people = Object.fromEntries(all.flatMap((i) => i.roles).map((r) => [r.name, kept?.people[r.name] ?? 1]));
  return { id: `s-${institution.namespace}`.slice(0, 60), title: "Ordinary weeks", seed: 1, runs: 20, minutes: 28_800, arrivals: { kind: "random", every_minutes: 240 }, assumptions: [], ...kept, facts: merged(factsAsked(all), kept?.facts), steps, people };
}
export const withAssumptions = (s: Scenario): Scenario => ({ ...s, assumptions: [
  { what: "How long each step takes, how often it goes wrong and how often a check notices", value: `${Object.keys(s.steps).length} steps`, basis: "assumed", source: "Typed in on this desk" },
  { what: "How many people hold each role", value: `${Object.values(s.people).reduce((a, b) => a + b, 0)} people`, basis: "assumed", source: "Typed in on this desk" },
  { what: "Working hours, no breaks or holidays", value: "480 minutes a day", basis: "assumed", source: "Built into the simulation" },
] });
