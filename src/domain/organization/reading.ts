/**
 * A reading: what a reader (a rule-based one here, or an AI worker) thinks the documents say. It is a proposal and
 * never the model. Whoever wrote it, two things are worked out again here and not believed: whether each quote really
 * stands in the clause it cites, and so whether a statement is declared, inferred or unknown.
 */
import { dutyKey, groupBy, squash, stem, words, type Clause } from "./clauses.ts";
import { oneComparison } from "./manifest.ts";

export type Basis = "declared" | "inferred" | "unknown";
export type StepKind = "intake" | "work" | "review" | "decision" | "settlement";
export const STEP_KINDS: readonly StepKind[] = ["intake", "work", "review", "decision", "settlement"];
export interface Cite { readonly clause: string; readonly quote: string }
interface Cited { readonly cites: readonly Cite[] }
export interface UnitRead extends Cited { readonly name: string }
export interface RoleRead extends Cited { readonly name: string; readonly unit: string | null }
export interface StepRead extends Cited {
  readonly id: string;
  readonly role: string | null;
  /** The duty in the document's own words, without who and when. */
  readonly does: string;
  /** What the step produces; becomes the resource that flows. */
  readonly result: string;
  readonly kind: StepKind;
  readonly after: readonly string[];
  readonly reviews: string | null;
  readonly when: string | null;
  readonly requires_person: boolean;
  readonly within_minutes: number | null;
  readonly evidence: string | null;
  /** What the reader had to assume to place this step, in words; null when the documents say it. */
  readonly assumed: string | null;
}
export interface RuleRead extends Cited { readonly id: string; readonly says: string; readonly separates: readonly [string, string] | null }
export interface MeasureRead extends Cited { readonly name: string; readonly says: string }
export interface Reading {
  readonly units: readonly UnitRead[];
  readonly roles: readonly RoleRead[];
  readonly steps: readonly StepRead[];
  readonly rules: readonly RuleRead[];
  readonly measures: readonly MeasureRead[];
}
export interface Grounded<T> { readonly value: T; readonly basis: Basis; readonly held: readonly Cite[]; readonly refused: readonly Cite[] }

const fold = (text: string): string => squash(text).toLowerCase().replace(/[“”]/g, '"').replace(/[‘’]/g, "'");

/** Whether one quote says the duty: every word of it that carries meaning stands there, in some form, and the clause does not forbid it. */
function says(duty: string, held: readonly Cite[], clauses: ReadonlyMap<string, Clause>): boolean {
  const wanted = words(duty).map(stem);
  return wanted.length > 0 && held.some((c) => { const there = new Set(words(c.quote).map(stem)); return wanted.every((w) => there.has(w)) && !/\b(shall not|must not|may not)\b/i.test(clauses.get(c.clause)!.text); });
}
/** Declared: a real quote that also names what is claimed, and says the duty when there is one. Inferred: a real quote that does not. Unknown: no real quote. */
export function ground<T extends Cited>(value: T, clauses: ReadonlyMap<string, Clause>, mustName: readonly (string | null)[], duty: string | null = null): Grounded<T> {
  const held: Cite[] = [], refused: Cite[] = [];
  for (const cite of value.cites) {
    const clause = clauses.get(cite.clause), quote = fold(cite.quote);
    (clause && quote.length >= 3 && fold(clause.text).includes(quote) ? held : refused).push(cite);
  }
  const said = held.map((c) => fold(clauses.get(c.clause)!.text)).join("\n");
  const names = mustName.filter((n): n is string => n !== null).every((n) => said.includes(fold(n))) && (duty === null || says(duty, held, clauses));
  return { value, held, refused, basis: held.length === 0 ? "unknown" : names ? "declared" : "inferred" };
}

/** A rule that keeps two roles apart also says that both exist. Any the reader left out of its list is added, resting on that rule. */
export function withRolesFromRules(reading: Reading, same: (name: string) => string): Reading {
  const known = new Set([...reading.roles.map((r) => r.name), ...reading.steps.flatMap((s) => (s.role ? [s.role] : []))].map(same)), added: RoleRead[] = [];
  for (const rule of reading.rules) for (const name of rule.separates ?? []) if (!known.has(same(name))) { known.add(same(name)); added.push({ name, unit: null, cites: rule.cites }); }
  return added.length === 0 ? reading : { ...reading, roles: [...reading.roles, ...added] };
}

export interface Question {
  readonly id: string;
  readonly kind: "contradiction" | "condition" | "nobody" | "undefined-role" | "vague" | "boundary" | "not-established" | "no-work" | "undefined-word" | "assumed";
  readonly about: string;
  readonly words: string;
  readonly cites: readonly Cite[];
  /** The model cannot be approved while this is open. */
  readonly blocks: boolean;
  readonly options: readonly Option[];
}
export interface Option { readonly label: string; readonly change: Change }
export type Change =
  | { readonly do: "assign"; readonly step: string; readonly role: string }
  | { readonly do: "limit"; readonly step: string; readonly minutes: number | null }
  | { readonly do: "when"; readonly step: string; readonly when: string | null }
  | { readonly do: "say"; readonly step: string; readonly does: string }
  | { readonly do: "drop-step"; readonly step: string }
  | { readonly do: "accept"; readonly step: string }
  | { readonly do: "place-role"; readonly role: string; readonly unit: string }
  | { readonly do: "note" };

const VAGUE = /\b(as appropriate|as needed|where necessary|when necessary|in a timely manner|timely|promptly|adequate(?:ly)?|reasonable|sufficient(?:ly)?|if possible|as soon as possible)\b/i;
/** The single comparisons in a condition that asks several things. */
const partsOf = (when: string): readonly string[] => {
  const m = /^\s*([A-Za-z]\w*)\s*(!=|<=|>=|=|<|>)\s*(.+)$/.exec(when);
  return m ? m[3]!.split(/\s+(?:or|and)\s+|,\s*/i).map((v) => (/[=<>]/.test(v) ? v.trim() : `${m[1]} ${m[2]} ${v.trim()}`)).filter(oneComparison) : [];
};
/** The entry whose own quote says its duty speaks for the step. */
const spokenFor = (same: readonly StepRead[], clauses: ReadonlyMap<string, Clause>): StepRead | undefined => same.find((s) => ground(s, clauses, [], s.does).basis === "declared");
const conditionKey = (when: string | null): string => (when === null ? "" : when.replace(/\s+/g, "").toLowerCase());
const quoteAll = (clause: Clause): Cite => ({ clause: clause.id, quote: clause.text });
export const span = (minutes: number): string =>
  minutes % 1440 === 0 ? `${minutes / 1440} day${minutes === 1440 ? "" : "s"}` : minutes % 60 === 0 ? `${minutes / 60} hour${minutes === 60 ? "" : "s"}` : `${minutes} minutes`;

/** What an expert of the organization has to settle. Works on any reading, whoever wrote it. */
export function questionsOf(reading: Reading, clauses: readonly Clause[]): readonly Question[] {
  const out: Question[] = [], byId = new Map(clauses.map((c) => [c.id, c]));
  const add = (q: Omit<Question, "id">): void => void out.push({ ...q, id: `${q.kind}:${q.about}` });
  const cited = (cites: readonly Cite[]): readonly Cite[] => cites.filter((c) => byId.has(c.clause));

  const groups = groupBy(reading.steps, (s) => s.id);
  for (const [id, same] of groups) {
    const who = [...new Set(same.flatMap((s) => (s.role ? [s.role] : [])))];
    const cites = cited(same.flatMap((s) => s.cites));
    if (who.length > 1)
      add({ kind: "contradiction", about: `${id}.role`, blocks: true, cites, words: `The documents disagree about who does “${same[0]!.does}”: ${who.join(", or ")}.`, options: who.map((role) => ({ label: role, change: { do: "assign", step: id, role } })) });
    if (who.length === 0)
      add({ kind: "nobody", about: id, blocks: true, cites, words: `The documents ask for “${same[0]!.does}” but name nobody who does it.`, options: [...reading.roles.slice(0, 5).map((r): Option => ({ label: r.name, change: { do: "assign", step: id, role: r.name } })), { label: "It is not done here", change: { do: "drop-step", step: id } }] });
    const limits = [...new Set(same.flatMap((s) => (s.within_minutes === null ? [] : [s.within_minutes])))].sort((a, b) => a - b);
    if (limits.length > 1)
      add({ kind: "contradiction", about: `${id}.limit`, blocks: true, cites, words: `The documents give different time limits for “${same[0]!.does}”: ${limits.map(span).join(", and ")}.`, options: limits.map((m) => ({ label: `Within ${span(m)}`, change: { do: "limit", step: id, minutes: m } })) });
    const wordings = [...new Map(same.map((s) => [dutyKey(s.does), s.does])).values()];
    if (wordings.length > 1)
      add({ kind: "contradiction", about: `${id}.does`, blocks: true, cites, words: `One step is worded in different ways: “${wordings.join("”, and “")}”. Say which it is.`, options: wordings.slice(0, 5).map((does) => ({ label: does, change: { do: "say", step: id, does } })) });
    const whens = [...new Map(same.map((s) => [conditionKey(s.when), s.when])).values()], unread = whens.some((w) => w !== null && !oneComparison(w));
    if (whens.length > 1 || unread) {
      const choices = [...new Set(whens.flatMap((w) => (w === null ? [] : oneComparison(w) ? [w] : partsOf(w))))].slice(0, 4);
      const said = whens.map((w) => (w === null ? "in every case" : `when “${w}”`)).join(", and ");
      add({ kind: "condition", about: `${id}.when`, blocks: true, cites, words: `“${same[0]!.does}” applies ${said}. A step can ask one thing about a case, so say which it is.`, options: [...choices.map((when): Option => ({ label: `Only when ${when}`, change: { do: "when", step: id, when } })), { label: "In every case", change: { do: "when", step: id, when: null } }, ...(choices.length ? [] : [{ label: "Leave the step out", change: { do: "drop-step" as const, step: id } }])] });
    }
    if (!spokenFor(same, byId))
      add({ kind: "not-established", about: id, blocks: true, cites: cites.filter((c) => ground({ cites: [c] }, byId, []).held.length > 0), words: `No document says “${same[0]!.does}”. The reader proposed it.`, options: [{ label: "Yes, we do this", change: { do: "accept", step: id } }, { label: "Leave it out", change: { do: "drop-step", step: id } }] });
  }
  for (const s of reading.steps)
    if (s.assumed) add({ kind: "assumed", about: s.id, blocks: false, cites: cited(s.cites), words: s.assumed, options: [{ label: "That is right", change: { do: "accept", step: s.id } }, { label: "Leave the step out", change: { do: "drop-step", step: s.id } }] });
  const placed = new Set(reading.roles.filter((r) => r.unit !== null).map((r) => r.name)), busy = new Set(reading.steps.map((s) => s.role));
  for (const role of new Set(reading.steps.flatMap((s) => (s.role ? [s.role] : []))))
    if (!placed.has(role))
      add({ kind: "undefined-role", about: role, blocks: false, cites: cited(reading.steps.filter((s) => s.role === role).flatMap((s) => s.cites)).slice(0, 2), words: `${role} has duties, but no document says which part of the organization it belongs to.`, options: reading.units.slice(0, 5).map((u) => ({ label: u.name, change: { do: "place-role", role, unit: u.name } })) });
  for (const role of reading.roles)
    if (!busy.has(role.name)) add({ kind: "no-work", about: role.name, blocks: false, cites: cited(role.cites), words: `${role.name} exists, but no document gives it anything to do.`, options: [{ label: "That is right", change: { do: "note" } }] });
  for (const clause of clauses) {
    const vague = VAGUE.exec(clause.text);
    if (vague && /\b(shall|must|will|should)\b/i.test(clause.text))
      add({ kind: "vague", about: clause.id, blocks: false, cites: [quoteAll(clause)], words: `“${vague[0]}” cannot be checked. Nobody could tell whether this was met.`, options: [{ label: "Keep it as guidance", change: { do: "note" } }] });
  }
  for (const doc of new Set(clauses.map((c) => c.doc)))
    if (reading.steps.some((s) => s.cites.some((c) => c.clause.startsWith(`${doc}#`))) && !clauses.some((c) => c.doc === doc && /\b(scope|applies to)\b/i.test(`${c.heading} ${c.text}`)))
      add({ kind: "boundary", about: doc, blocks: false, cites: [], words: `${doc} does not say where it applies.`, options: [{ label: "It covers this organization", change: { do: "note" } }] });
  const defined = new Set(clauses.flatMap((c) => [...c.text.matchAll(/\(([A-Z]{2,6})\)/g)].map((m) => m[1]!)));
  const seen = new Map<string, Clause>();
  for (const c of clauses) for (const m of c.text.matchAll(/\b([A-Z]{3,6})\b/g)) if (!defined.has(m[1]!) && !c.doc.includes(m[1]!) && !seen.has(m[1]!)) seen.set(m[1]!, c);
  for (const [word, clause] of seen) add({ kind: "undefined-word", about: word, blocks: false, cites: [quoteAll(clause)], words: `“${word}” is used but never explained.`, options: [{ label: "Everybody here knows it", change: { do: "note" } }] });
  return out;
}

export interface Ruling { readonly question: string; readonly option: string; readonly change: Change; readonly by: string; readonly at: string }
export interface SettledStep extends StepRead { readonly basis: Basis; readonly sources: readonly string[] }
export interface Settled { readonly units: readonly string[]; readonly roles: readonly { readonly name: string; readonly unit: string | null }[]; readonly steps: readonly SettledStep[]; readonly rules: readonly (RuleRead & { readonly basis: Basis; readonly sources: readonly string[] })[]; readonly measures: readonly MeasureRead[] }

/** The reading with a person's rulings applied. A ruling is a source of its own: it is cited as `RULING#…`, never as a document. */
export function settle(reading: Reading, clauses: readonly Clause[], rulings: readonly Ruling[]): Settled {
  const byId = new Map(clauses.map((c) => [c.id, c])), of = (step: string) => rulings.filter((r) => "step" in r.change && r.change.step === step);
  const dropped = new Set(rulings.flatMap((r) => (r.change.do === "drop-step" ? [r.change.step] : [])));
  const steps = [...groupBy(reading.steps, (s) => s.id)].filter(([id]) => !dropped.has(id)).map(([id, same]): SettledStep => {
    const ruled = of(id), assigned = ruled.findLast((r) => r.change.do === "assign")?.change, limit = ruled.findLast((r) => r.change.do === "limit")?.change, when = ruled.findLast((r) => r.change.do === "when")?.change;
    // A clause that asks for the step without naming anybody does not contradict one that names somebody.
    const named = [...new Set(same.flatMap((s) => (s.role ? [s.role] : [])))];
    const role = assigned?.do === "assign" ? assigned.role : named.length === 1 ? named[0]! : null;
    const worded = ruled.findLast((r) => r.change.do === "say")?.change;
    const grounded = same.map((s) => ({ ...ground(s, byId, [s.role], s.does), names: s.role !== null })), telling = grounded.some((g) => g.names) ? grounded.filter((g) => g.names) : grounded, held = grounded.flatMap((g) => g.held.map((c) => c.clause));
    const first = <K extends keyof StepRead>(key: K): StepRead[K] => (same.find((s) => s[key] !== null && s[key] !== false && !(Array.isArray(s[key]) && (s[key] as readonly unknown[]).length === 0)) ?? same[0]!)[key];
    const guessed = same.some((s) => s.assumed !== null);
    const basis: Basis = ruled.length > 0 ? "declared" : guessed && held.length > 0 ? "inferred" : telling.some((g) => g.basis === "declared") ? "declared" : grounded.some((g) => g.basis !== "unknown") ? "inferred" : "unknown";
    return {
      ...same[0]!, role, basis, does: worded?.do === "say" ? worded.does : (spokenFor(same, byId) ?? same[0]!).does,
      after: [...new Set(same.flatMap((s) => s.after))].filter((a) => !dropped.has(a) && a !== id),
      reviews: first("reviews"), when: when?.do === "when" ? when.when : first("when"), requires_person: same.some((s) => s.requires_person), evidence: first("evidence"),
      within_minutes: limit?.do === "limit" ? limit.minutes : first("within_minutes"),
      kind: same.find((s) => s.kind !== "work")?.kind ?? "work",
      cites: same.flatMap((s) => s.cites),
      sources: [...new Set([...held, ...ruled.map((r) => `RULING#${r.question}`)])],
    };
  });
  const roles = new Map<string, string | null>(reading.roles.map((r) => [r.name, r.unit]));
  for (const s of steps) if (s.role && !roles.has(s.role)) roles.set(s.role, null);
  for (const r of rulings) if (r.change.do === "place-role") roles.set(r.change.role, r.change.unit);
  return {
    units: [...new Set([...reading.units.map((u) => u.name), ...[...roles.values()].flatMap((u) => (u ? [u] : []))])],
    roles: [...roles].map(([name, unit]) => ({ name, unit })),
    steps,
    rules: reading.rules.map((r) => { const g = ground(r, byId, r.separates ? [...r.separates] : []); return { ...r, basis: g.basis, sources: g.held.map((c) => c.clause) }; }),
    measures: reading.measures,
  };
}
