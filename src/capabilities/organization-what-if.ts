/**
 * What would happen if a standing responsibility were changed, or if one of two went first. Worked out from what is set down
 * and what was seen so far, and from nothing else: it asks nobody and changes nothing. What cannot be told is said.
 */
import type { Duty, Resource } from "./organization-work.ts";

export type IfChange =
  | { readonly kind: "pause" } | { readonly kind: "end" }
  /** At most so many cases a day. */ | { readonly kind: "daily"; readonly perDay: number }
  /** This one before the other, where both need the same. */ | { readonly kind: "first"; readonly over: string };
export interface IfLine {
  /** `set`: follows from what was approved. `seen`: counted in what happened. `guess`: the past carried forward. */
  readonly basis: "set" | "seen" | "guess"; readonly words: string; /** Whose team it is about, when it is another one. */ readonly team?: string;
}
export interface TeamConsequence {
  readonly institutionId: string;
  readonly team: string;
  readonly standing: "hypothetical";
  readonly summary: string;
  readonly waits: boolean | null;
}
export interface IfAnswer {
  readonly change: IfChange;
  readonly title: string;
  readonly standing: "hypothetical";
  readonly lines: readonly IfLine[];
  readonly unknown: readonly string[];
  readonly teamConsequences?: readonly TeamConsequence[];
}

const DAY = 86_400_000;
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const running = (d: Duty): boolean => d.status === "active" || d.status === "paused";

/** How often it started a case so far: needs more than one, and time between them, to say anything. */
function pace(d: Duty): { readonly perDay: number; readonly days: number; readonly cases: number; readonly busiest: number } | null {
  const at = d.episodes.map((e) => Date.parse(e.at)).filter(Number.isFinite).sort((a, b) => a - b), days = at.length < 2 ? 0 : (at.at(-1)! - at[0]!) / DAY;
  const each = new Map<string, number>();
  for (const e of d.episodes) each.set(e.at.slice(0, 10), (each.get(e.at.slice(0, 10)) ?? 0) + 1);
  return days < 1 ? null : { perDay: (at.length - 1) / days, days, cases: at.length, busiest: Math.max(...each.values()) };
}
const often = (perDay: number): string => (perDay >= 1 ? `about ${plural(Math.round(perDay), "case")} a day` : `about one case every ${plural(Math.round(1 / perDay), "day")}`);

/** Those that wait for this team's cases, need the same thing, or count on what this one does. */
function dependants(d: Duty, all: readonly Duty[]): { readonly waits: readonly Duty[]; readonly counts: readonly { readonly on: Duty; readonly subject: string; readonly expects: string }[]; readonly shares: readonly { readonly by: Duty; readonly resource: string }[] } {
  const others = all.filter((o) => o.mandateId !== d.mandateId && running(o)), does = new Set((d.terms.effects ?? []).map((e) => e.subject)), needs = new Set(d.terms.claims.map((c) => c.resource));
  return {
    waits: others.filter((o) => o.institutionId !== d.institutionId && o.terms.watches.some((w) => w.kind === "event" && w.source === `institution:${d.institutionId}`)),
    counts: others.flatMap((on) => (on.terms.relies ?? []).filter((r) => does.has(r.subject)).map((r) => ({ on, subject: r.subject, expects: r.expects }))),
    shares: others.flatMap((by) => by.terms.claims.filter((c) => needs.has(c.resource)).map((c) => ({ by, resource: c.resource }))),
  };
}

export function whatIf(given: Duty, change: IfChange, listed: readonly Duty[], resources: readonly Resource[]): IfAnswer | null {
  // What was only tried out or worked out is no history: nothing below gets to see it.
  const happened = (x: Duty): Duty => ({ ...x, episodes: x.episodes.filter((e) => e.status !== "supposed") }), d = happened(given), all = listed.map(happened);
  const lines: IfLine[] = [], unknown: string[] = [], p = pace(d), { waits, counts, shares } = dependants(d, all), open = d.episodes.filter((e) => e.status === "open").length;
  const add = (basis: IfLine["basis"], words: string, team?: string): void => void lines.push({ basis, words, ...(team === undefined ? {} : { team }) });
  if (change.kind === "pause" || change.kind === "end") {
    const end = change.kind === "end";
    if (d.status === "paused" && !end) return { change, title: "If it were paused", standing: "hypothetical", lines: [{ basis: "seen", words: "Nothing would change: it is paused already." }], unknown };
    add("set", end ? "It would start no more cases, and could not go on again. You could set up the same one anew." : "It would start no new case until you let it go on.");
    if (open) add("seen", `${plural(open, "case")} already open would stay open.`);
    if (p) add("guess", `It has started ${often(p.perDay)}. That work would not be started.`); else unknown.push("How much work would be left undone: it has not run long enough to tell.");
    for (const w of waits) add("set", `“${w.terms.title}” starts when a case of ${d.institution} ends, so it would start less often or not at all.`, w.institution);
    for (const c of counts) add("set", `“${c.on.terms.title}” counts on ${c.subject.replace(/[-_.]/g, " ")} being ${c.expects}, which this one looks after.`, c.on.institution);
    for (const c of d.terms.claims) {
      const held = resources.find((r) => r.resource === c.resource), waiting = shares.filter((s) => s.resource === c.resource && s.by.state === "held");
      if (waiting.length) add("set", `${c.amount} of ${c.resource} would come free once its open cases end, and ${waiting.map((s) => `“${s.by.terms.title}”`).join(" and ")} ${waiting.length === 1 ? "is" : "are"} waiting for it.`, waiting[0]!.by.institution);
      else if (held && held.used > 0 && open) add("set", `${c.amount} of ${c.resource} would come free once its open cases end.`);
    }
    const same = all.filter((o) => o.mandateId !== d.mandateId && o.status === "active" && o.institutionId === d.institutionId && o.terms.serves.name === d.terms.serves.name);
    add("set", same.length ? `${same.map((s) => `“${s.terms.title}”`).join(" and ")} would still serve the same purpose.` : "No other responsibility of this team serves the same purpose, so nobody would look after it.");
  } else if (change.kind === "daily") {
    if (change.perDay === d.terms.limits.perDay) return { change, title: `If it could start ${plural(change.perDay, "case")} a day`, standing: "hypothetical", lines: [{ basis: "seen", words: "Nothing would change: that is its limit now." }], unknown };
    add("set", `It could start ${plural(change.perDay, "case")} a day instead of ${d.terms.limits.perDay}.`);
    if (p) {
      const each = new Map<string, number>();
      for (const e of d.episodes) each.set(e.at.slice(0, 10), (each.get(e.at.slice(0, 10)) ?? 0) + 1);
      const over = [...each.values()].filter((n) => n > change.perDay), held = over.reduce((n, x) => n + x - change.perDay, 0);
      add("seen", held > 0 ? `On ${plural(over.length, "day")} so far it started more than that. ${plural(held, "case")} would have waited.` : `It has never started more than ${p.busiest} in one day, so no case so far would have waited.`);
    } else unknown.push("Whether cases would wait: it has not run long enough to tell.");
    if (change.perDay > d.terms.limits.perDay) for (const s of shares) add("set", `“${s.by.terms.title}” needs ${s.resource} too, and could wait for it more often.`, s.by.institution);
  } else {
    const other = all.find((o) => o.mandateId === change.over), both = other && d.terms.claims.filter((c) => other.terms.claims.some((x) => x.resource === c.resource));
    if (!other || other.mandateId === d.mandateId) return null;
    // Every shared thing has to be enough, not only the first: any one that runs short makes the other wait.
    const shared = (both ?? []).map((c) => ({ c, limit: resources.find((r) => r.resource === c.resource), wants: other.terms.claims.find((x) => x.resource === c.resource)!.amount }));
    const using = shared.flatMap(({ c, limit }) => (limit ? [`${c.amount} of ${limit.amount} of ${limit.resource}`] : []));
    add("set", `“${d.terms.title}” would start its next case as soon as it is due${using.length ? `, using ${using.join(" and ")}` : ""}.`, d.institution);
    if (shared.some(({ c, limit, wants }) => limit && c.amount + wants > limit.amount)) add("set", `“${other.terms.title}” would wait until that case ends.`, other.institution);
    else if (shared.length && shared.every((x) => x.limit)) add("set", `There is enough for “${other.terms.title}” as well, so it would not wait.`, other.institution);
    else unknown.push(shared.length ? "Whether the other one would have to wait: not everything they share is counted here." : "Whether the other one would have to wait: they share nothing that is counted here.");
    const waiting = pace(other);
    if (waiting) add("guess", `“${other.terms.title}” has started ${often(waiting.perDay)}, so about that much would be put off for each day it waits.`, other.institution);
    else unknown.push(`How much “${other.terms.title}” would be held up: it has not run long enough to tell.`);
  }
  if (d.used > 0 && d.episodes.length > 0 && change.kind === "daily") {
    // What a case costs goes by every case that was worked on: what was tried out has used up some of it, too.
    const each = d.used / given.episodes.length, left = Math.max(0, d.allowed - d.used), rate = Math.min(change.perDay, p?.perDay ?? change.perDay);
    if (rate > 0) add("guess", `At what a case has used so far, its AI allowance would last ${plural(Math.max(1, Math.round(left / each / rate)), "more day", "more days")}.`);
  }
  if (d.terms.effects === undefined) unknown.push("What else it changes for others: that was not written down when it was set up.");
  let teamConsequences: TeamConsequence[] | undefined;
  if (change.kind === "first") {
    const other = all.find((o) => o.mandateId === change.over);
    if (other) {
      const both = d.terms.claims.filter((c) => other.terms.claims.some((x) => x.resource === c.resource));
      const shared = both.map((c) => ({ c, limit: resources.find((r) => r.resource === c.resource), wants: other.terms.claims.find((x) => x.resource === c.resource)!.amount }));
      const otherWaits: boolean | null = shared.some(({ c, limit, wants }) => limit && c.amount + wants > limit.amount)
        ? true
        : shared.length && shared.every((x) => x.limit)
          ? false
          : null;
      const clashEffects = (d.terms.effects ?? []).some(
        (e) =>
          (other.terms.relies ?? []).some((r) => r.subject === e.subject && (e.change === "set" ? r.expects !== String(e.value) : e.change !== "keep")) ||
          (other.terms.effects ?? []).some(
            (oe) => oe.subject === e.subject && (oe.change !== e.change || (e.change === "set" && oe.change === "set" && e.value !== oe.value)),
          ),
      );
      teamConsequences = [
        {
          institutionId: d.institutionId,
          team: d.institution,
          standing: "hypothetical",
          waits: false,
          summary: `“${d.terms.title}” proceeds first as scheduled.`,
        },
        {
          institutionId: other.institutionId,
          team: other.institution,
          standing: "hypothetical",
          waits: otherWaits,
          summary:
            otherWaits === true
              ? `“${other.terms.title}” waits until “${d.terms.title}” finishes its case.`
              : otherWaits === null
                ? clashEffects
                  ? `Whether “${other.terms.title}” waits for capacity cannot be determined, and it faces an effect/reliance conflict with “${d.terms.title}”.`
                  : `Whether “${other.terms.title}” waits for shared capacity cannot be determined.`
                : clashEffects
                  ? `“${other.terms.title}” proceeds without waiting for capacity, but faces an effect/reliance conflict with “${d.terms.title}”.`
                  : `“${other.terms.title}” proceeds without waiting for shared capacity.`,
        },
      ];
      if (clashEffects && otherWaits !== true) {
        add(
          "set",
          otherWaits === null
            ? `“${other.terms.title}” faces an effect/reliance conflict with “${d.terms.title}”.`
            : `“${other.terms.title}” proceeds without waiting for capacity, but faces an effect/reliance conflict with “${d.terms.title}”.`,
          other.institution,
        );
      }
    }
  }
  return { change, title: change.kind === "pause" ? "If it were paused" : change.kind === "end" ? "If it ended" : change.kind === "daily" ? `If it could start ${plural(change.perDay, "case")} a day` : `If “${d.terms.title}” went first`, standing: "hypothetical", lines, unknown, ...(teamConsequences ? { teamConsequences } : {}) };
}
