/** What the live journeys in organization-federation.ts have to show. Kept apart from the script so it can be tested. */
import type { AttentionItem } from "../src/capabilities/organization-work.ts";

/** The change the journey adopts and measures, and whose it was. Only a proposal that passed is the model's. */
export function measuredChange<T extends { readonly branch?: string | null | undefined; readonly verdict?: string | null | undefined }>(proposed: string | null, improvements: readonly T[]): { readonly found: T; readonly by: "model" | "computed" } {
  const theirs = proposed === null ? undefined : improvements.find((i) => i.branch === proposed && i.verdict === "better");
  return theirs ? { found: theirs, by: "model" } : { found: improvements.at(-1)!, by: "computed" };
}

export interface TeamAtWork {
  readonly name: string; readonly dutyActive: boolean;
  /** The cases it already had when the journey began; none of them counts. */
  readonly before: readonly string[];
  readonly cases: readonly { readonly caseId: string; readonly status: string; readonly steps: readonly { readonly substrate: string; readonly status: string }[] }[];
}
/** JRN-G: what has not yet been shown. Empty means all of it has. With a model, "worked" means a model did a step. */
export function stillMissing(seen: { readonly teams: readonly TeamAtWork[]; readonly waiting: number; readonly outside: string; readonly model: boolean }): string[] {
  const missing: string[] = [], now = seen.teams.map((t) => ({ ...t, cases: t.cases.filter((c) => !t.before.includes(c.caseId)) })), all = now.flatMap((t) => t.cases);
  if (now.length < 4) missing.push("four standing duties");
  for (const t of now) {
    if (!t.dutyActive) missing.push(`${t.name}: no active duty`);
    if (!t.cases.some((c) => c.steps.some((s) => s.status === "done" && (seen.model ? s.substrate === "expert" : s.substrate !== "person" && s.substrate !== "institution")))) missing.push(`${t.name}: no ${seen.model ? "model" : "one"} worked a case opened now`);
  }
  if (!all.some((c) => c.steps.some((s) => s.substrate === "institution" && s.status === "done"))) missing.push("no matter crossed teams");
  if (!all.some((c) => c.status === "done" && !c.steps.some((s) => s.substrate === "person" && s.status === "done"))) missing.push("nothing was settled without the person");
  if (seen.waiting === 0) missing.push("nothing needs the person");
  if (!seen.outside) missing.push("no act outside authority was refused");
  return missing;
}

/** What operations looks at before it says anything. An event that can end up with operations has to carry it, or its work stops there. */
export const OPERATIONS_NEEDS = ["used_percent", "severity"] as const;
type Measured = Readonly<Record<(typeof OPERATIONS_NEEDS)[number], string | number>>;
const MEASURED: Measured = { used_percent: 45, severity: "low" };

/** The teams that have been seen to work. Work that a review sends back is open again, and that it was done stays true. */
export function everWorked(worked: Set<string>, missing: readonly string[], teams: readonly TeamAtWork[]): string[] {
  const idle = (name: string): ((m: string) => boolean) => (m) => m.startsWith(`${name}: no `) && m.endsWith("worked a case opened now");
  for (const { name } of teams) if (!missing.some(idle(name))) worked.add(name);
  return missing.filter((m) => ![...worked].some((name) => idle(name)(m)));
}

/** JRN-C: each team is told only what it would see itself. What the two have in common is for them to find. */
export const JOURNEY_C = {
  product: {
    title: "Keep pages quick to open", direction: "Find what makes a page slow and propose one small change. Look at the organization before you answer.", event: "page.slow", measured: MEASURED,
    note: "Opening the organization page takes two seconds with thirty teams. The time goes before the first byte, in one call made once for every team.",
  },
  improvement: {
    title: "Keep what is stored small", direction: "Find what is kept and never read, and propose one small change. Look at the organization before you answer.", event: "record.grew", measured: MEASURED,
    note: "The record grew by nine thousand organization.read entries today. Nobody reads them. One is written for each team while a request is answered.",
  },
} as const;

/** An open matter as Workbench keeps it: whom it is between, and which duty said what about it. */
export interface Matter { readonly id: string; readonly subject?: string; readonly between: readonly { readonly id: string }[]; readonly talk?: readonly { readonly by: string }[] }
/** One of the two teams, and the duties it has now. A matter names either. */
export interface Side { readonly team: string; readonly duties: readonly string[] }
/**
 * The one decision a person is asked for after two teams have talked: who goes first, a duty of the one or a duty of the other.
 * Workbench also asks when one team reports it alone, or repeats itself. So both duties have to be on record as having spoken about it.
 * Every open matter between the two counts, also one that they still talk about or that names a whole team. More than one is no single
 * decision, which is an error and not a reason to wait.
 */
export function oneDecision<T extends Pick<AttentionItem, "id" | "kind" | "choices">>(items: readonly T[], before: readonly string[], sides: readonly [Side, Side], matters: readonly Matter[]): T | undefined {
  const of = (side: Side, m: Matter) => m.between.some((p) => p.id === side.team || side.duties.includes(p.id));
  const between = matters.filter((m) => !before.includes(m.id) && sides.every((side) => of(side, m)));
  if (between.length > 1) throw new Error(`the two teams opened ${between.length} matters instead of one: ${between.map((m) => m.subject ?? m.id).join("; ")}`);
  const [matter] = between;
  const spoke = matter && sides.every((side) => matter.between.some((p) => side.duties.includes(p.id) && matter.talk?.some((t) => t.by === p.id)));
  return spoke ? items.find((i) => i.kind === "conflict" && i.id === `conflict:${matter.id}` && ["first", "after"].every((c) => i.choices.some((x) => x.id === c))) : undefined;
}

/** Workbench takes at most 200 characters in one fact. A longer report goes whole, in `name`, `name_2` and so on. */
export function inFacts(name: string, text: string): Record<string, string> {
  const parts: string[] = [];
  for (let rest = text; rest;) {
    const head = rest.slice(0, 200), cut = rest.length <= 200 ? head.length : Math.max(head.lastIndexOf(" "), head.lastIndexOf(","), head.lastIndexOf(";")) + 1 || head.length;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  return Object.fromEntries(parts.map((part, n) => [n === 0 ? name : `${name}_${n + 1}`, part]));
}

/** The newest case that was given this fact: how a journey finds the one its own event opened. */
export function caseTold<T extends { readonly facts: Readonly<Record<string, unknown>> }>(cases: readonly T[], fact: string): T | undefined {
  return cases.filter((c) => Object.hasOwn(c.facts, fact)).at(-1);
}
