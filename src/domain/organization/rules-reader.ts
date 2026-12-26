/**
 * The rule-based reader. It reads the plain normative style procedures are written in ("The Inspector shall measure the
 * part within 4 hours.") and responsibility tables. It never guesses: a sentence it cannot read is left for a person or
 * an AI reader, and is counted, so nobody mistakes a short model for a complete one.
 */
import { dutyKey, squash, stem, words, type Clause } from "./clauses.ts";
import type { MeasureRead, Reading, RoleRead, RuleRead, StepKind, StepRead, UnitRead } from "./reading.ts";

const NORM = "(?:shall not|must not|may not|shall|must|will|may|is responsible for|are responsible for)";
const ROLE = "(?:[A-Z][A-Za-z]+(?: [A-Z][A-Za-z]+){0,3})";
const SENTENCE = new RegExp(`^(?:(?:If|When|Where) (.+?), )?(?:[Tt]he |[Aa]n? |[Ee]ach |[Ee]very )?(${ROLE}) (${NORM}) (.+?)\\.?$`);
const PASSIVE = /^(?:(?:If|When|Where) (.+?), )?((?:[Tt]he |[Aa]ny |[Ee]very |[Aa]ll |[Aa]n? )?[a-zA-Z][a-z A-Z-]+?) (?:shall|must) be ([a-z]+(?:ed|en|wn|pt|ade))\b(.*?)\.?$/;
const LIMIT = /\bwithin (\d+|one|two|three|four|five|eight|ten) (?:working |business )?(minute|hour|day)s?\b/i;
/** The same words without groups, so that splitting on them keeps none of them. */
const CLOCK = new RegExp(LIMIT.source.replaceAll(/\((?!\?)/g, "(?:"), "i");
const NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, eight: 8, ten: 10 };
const UNIT_MINUTES: Record<string, number> = { minute: 1, hour: 60, day: 1440 };
const REVIEWS = /^(review|verify|check|approve|confirm|validate|audit|evaluate)s?\b/i, DECIDES = /^(decide|determine|dispose|select|authori[sz]e|choose)s?\b/i, SETTLES = /^(publish|close|settle|release|sign off)s?\b/i, TAKES_IN = /^(register|report|receive|submit|open|raise|log|request)s?\b/i;
/** A duty's short name: its verb and object. A second, different duty that would get the same name is numbered. */
export const stepId = (does: string): string => words(does).slice(0, 3).map((w) => w.toLowerCase()).join("-").slice(0, 40).replace(/-+$/, "") || "step";
const unused = (base: string, taken: ReadonlySet<string>): string => { let id = base; for (let n = 2; taken.has(id); n++) id = `${base.slice(0, 39 - String(n).length)}-${n}`; return id; };
const pascal = (text: string): string => words(text).slice(0, 4).map((w) => w[0]!.toUpperCase() + w.slice(1).toLowerCase()).join("");
export const minutesIn = (text: string): number | null => { const m = LIMIT.exec(text); return m ? (Number(m[1]) || NUMBERS[m[1]!.toLowerCase()]!) * UNIT_MINUTES[m[2]!.toLowerCase()]! : null; };
/** "the risk is high" and "the cost is above 5000" become one comparison; anything else stays unread. */
export function conditionIn(text: string | undefined): string | null {
  if (!text) return null;
  const m = /^(?:the |a |an )?([a-z][a-z ]*?) (?:is|are|was) (not |above |over |more than |below |under |less than |at least |at most )?([\w.]+)(?: [a-z]+)?$/i.exec(text.trim());
  if (!m) return null;
  const op = { "": "=", not: "!=", above: ">", over: ">", "more than": ">", below: "<", under: "<", "less than": "<", "at least": ">=", "at most": "<=" }[(m[2] ?? "").trim().toLowerCase()];
  return op ? `${m[1]!.trim().toLowerCase().replace(/ +/g, "_")} ${op} ${m[3]!.toLowerCase()}` : null;
}
/** A condition as one comparison, or else the words as they stand, to be asked about. Never nothing: that would mean every case. */
const conditionOf = (text: string | undefined): string | null => (text ? conditionIn(text) ?? squash(text) : null);
const NO_CONDITION = /^(?:-+|—|–|n\/?a|none|always|any(?: case)?|all(?: cases)?)$/i, ONLY_A_LIMIT = new RegExp(`^(?:within )?(?:\\d+|one|two|three|four|five|eight|ten) (?:working |business )?(?:minute|hour|day)s?$`, "i");
const kindOf = (does: string): StepKind => (REVIEWS.test(does) ? "review" : DECIDES.test(does) ? "decision" : SETTLES.test(does) ? "settlement" : TAKES_IN.test(does) ? "intake" : "work");
const column = (clause: Clause, ...names: string[]): string | undefined => { for (const [key, value] of Object.entries(clause.cells ?? {})) if (names.some((n) => key === n || key.startsWith(`${n} `))) return value || undefined; return undefined; };

export interface RulesReading { readonly reading: Reading; readonly unread: readonly string[] }

export function readByRules(clauses: readonly Clause[]): RulesReading {
  const units = new Map<string, UnitRead>(), roles = new Map<string, RoleRead>(), steps: StepRead[] = [], rules: RuleRead[] = [], measures: MeasureRead[] = [], unread: string[] = [];
  const cite = (c: Clause) => [{ clause: c.id, quote: c.text }];
  const role = (name: string, unit: string | null, c: Clause): void => {
    const known = roles.get(name);
    if (!known || (known.unit === null && unit)) roles.set(name, { name, unit, cites: [...(known?.cites ?? []), ...cite(c)] });
    if (unit && !units.has(unit)) units.set(unit, { name: unit, cites: cite(c) });
  };
  // Tables first, so sentences can tell a role from any other capitalised words.
  for (const c of clauses) {
    if (!c.cells) continue;
    const name = column(c, "role", "position", "job title"), unit = column(c, "unit", "department", "team", "function");
    if (name) role(name, unit ?? null, c);
    const measure = column(c, "measure", "metric", "kpi");
    if (measure) measures.push({ name: pascal(measure), says: c.text, cites: cite(c) });
  }
  const known = (name: string): string | null => [...roles.keys()].find((r) => r.toLowerCase() === name.toLowerCase()) ?? null;
  const push = (c: Clause, who: string | null, does: string, when: string | null, extra: Partial<StepRead> = {}): void => {
    const limit = minutesIn(does), evidence = /\b(?:and records?|recording|with|using) (.+?)(?: within .+)?$/i.exec(does)?.[1] ?? null;
    const person = /\bin person\b|\bpersonally\b|\bshall not be delegated\b/i.test(does);
    const duty = does.split(/ (?:and|with|using|after|once|before) /i)[0]!.split(CLOCK).join("").split(/\b(?:in person|personally)\b/i).join(" ").replace(/ {2,}/g, " ").trim();
    const twin = steps.find((s) => dutyKey(s.does) === dutyKey(duty));
    steps.push({ id: twin?.id ?? unused(stepId(duty), new Set(steps.map((s) => s.id))), role: who, does: twin?.does ?? duty, result: twin?.result ?? (pascal(words(duty).slice(1).join(" ")) || pascal(duty)), kind: kindOf(duty), after: [], reviews: null, when, requires_person: person, within_minutes: limit, evidence, assumed: null, cites: cite(c), ...extra });
  };
  for (const c of clauses) {
    if (c.cells) {
      const decision = column(c, "decision", "action", "activity", "approval"), who = column(c, "authority", "approver", "decided by", "responsible", "role");
      if (decision && who) {
        // A "limit" cell may hold a time allowed rather than a condition.
        const cell = column(c, "condition", "when", "limit")?.trim(), said = cell && !NO_CONDITION.test(cell) ? cell : undefined, limit = said && ONLY_A_LIMIT.test(said) ? minutesIn(`within ${said.replace(/^within /i, "")}`) : null;
        push(c, known(who) ?? who, decision[0]!.toLowerCase() + decision.slice(1), limit === null ? conditionOf(said) : null, { ...(/\bperson\b/i.test(column(c, "held by") ?? "") ? { requires_person: true } : {}), ...(limit === null ? {} : { within_minutes: limit }) });
      }
      continue;
    }
    // "After the case is closed, the Clerk shall …": the opening says when, and is read with the order of the steps.
    const m = SENTENCE.exec(c.text.replace(/^(?:after|once) [^,]+, *(\w)/i, (_, first: string) => first.toUpperCase())), who = m && !/^(It|This|That|They|There|These|Those|We|You|He|She|Who|What|All|Each|No|Nobody|Anyone|Work|Evidence)$/.test(m[2]!) ? known(m[2]!) ?? (/ /.test(m[2]!) || roles.size === 0 ? m[2]! : null) : null;
    if (m && who) {
      role(who, null, c);
      if (/not$/.test(m[3]!)) {
        const other = [...roles.keys()].find((r) => r !== who && c.text.toLowerCase().includes(r.toLowerCase()));
        rules.push({ id: `rule-${stepId(`${who} ${m[4]!}`)}`, says: c.text, separates: other ? [who, other] : null, cites: cite(c) });
      } else push(c, who, m[4]!, conditionOf(m[1]));
      continue;
    }
    const passive = PASSIVE.exec(c.text), by = passive ? /\bby (?:the )?(.+?)(?: within .+)?$/.exec(passive[4]!)?.[1] : undefined;
    if (passive) {
      const verb = passive[3]!.replace(/(?:ied)$/, "y").replace(/([^aeiou])\1ed$/, "$1").replace(/(at|iz|is|os|ov|id|ur|as|ev|uc|er(?=red))ed$/, "$1e").replace(/ed$/, "");
      push(c, by ? known(by) ?? by : null, `${verb} ${passive[2]!.replace(/^(?:the|any|every|all|an?) /i, "").replace(/^[A-Z](?=[a-z])/, (l) => l.toLowerCase())}${/ within .+$/.exec(passive[4]!)?.[0] ?? ""}`, conditionOf(passive[1]));
      continue;
    }
    if (/\b(shall|must|will)\b/.test(c.text)) unread.push(c.id);
  }
  return { reading: { units: [...units.values()], roles: [...roles.values()], steps: order(steps, clauses), rules, measures }, unread };
}

/** Order as the documents give it: "after …", "the approved …", else the order of the clauses in one document. A guess is said to be one. */
function order(steps: readonly StepRead[], clauses: readonly Clause[]): StepRead[] {
  const text = new Map(clauses.map((c) => [c.id, c]));
  const stems = (s: StepRead): string[] => words(s.does).slice(0, 4).map(stem);
  /** The step a phrase speaks of: it shares the verb and the thing, such as "the disposition is approved" or "the approved disposition". */
  const named = (phrase: string, not: string): string | null => {
    const wanted = new Set(words(phrase).map(stem));
    const best = steps.filter((s) => s.id !== not).map((s) => ({ id: s.id, n: stems(s).filter((w) => wanted.has(w)).length, verb: wanted.has(stems(s)[0] ?? "") })).filter((s) => s.n > 1 && s.verb).sort((a, b) => b.n - a.n)[0];
    return best?.id ?? null;
  };
  const last = new Map<string, StepRead>(), inDoc = new Set<string>();
  return steps.map((s) => {
    const clause = text.get(s.cites[0]!.clause)!, key = `${clause.doc}/${s.id}`, again = inDoc.has(key);
    inDoc.add(key);
    const phrases = [...clause.text.matchAll(/\b(?:after|once) (?:the )?([^,.]+?)(?:,| within |\.|$)/gi)].map((m) => m[1]!);
    const thing = s.does.replace(/^\S+ /, "");
    const said = [...phrases, ...(clause.cells ? [] : [thing])].flatMap((p) => { const id = named(p, s.id); return id ? [id] : []; });
    const before = last.get(clause.doc);
    if (!clause.cells && !again) last.set(clause.doc, s);
    const after = said.length > 0 ? said : clause.cells || again || !before || before.id === s.id ? [] : [before.id];
    if (s.kind !== "review") return { ...s, after: [...new Set(after)] };
    // What is reviewed: the step that produced the thing named, else the step before, and then it is only assumed.
    const noun = stem(words(thing).at(-1) ?? ""), maker = steps.find((o) => o.id !== s.id && o.kind !== "review" && stem(words(o.does).at(-1) ?? "") === noun)?.id ?? null;
    const guess = maker ?? (before && before.kind !== "review" ? before.id : null);
    if (!guess) return { ...s, after, kind: "work" as const };
    return { ...s, after: [...new Set([...after.filter((x) => x !== guess), guess])], reviews: guess, assumed: maker ? null : `The document does not say what is checked in “${s.does}”. It was taken to be “${steps.find((o) => o.id === guess)!.does}”.` };
  });
}
