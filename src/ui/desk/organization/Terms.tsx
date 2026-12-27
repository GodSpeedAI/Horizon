/** @jsxImportSource react */
/** A standing responsibility said as a promise a person can read: the same words for a proposal, a change and one at work. */
import type { ReactNode } from "react";
import type { Change, Duty, Terms, Watch } from "../../../capabilities/organization-work.ts";
import { personName, readable } from "./words.ts";

export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const DAY = 86_400_000;
export const day = (iso: string): string => { const at = new Date(iso); return Number.isNaN(+at) ? iso : at.toLocaleDateString(undefined, { dateStyle: "medium" }); };
/** A moment the way a person says it: today, yesterday and tomorrow by name, the rest by date. */
export function when(iso: string, now = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(+at)) return iso;
  const midnight = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(), days = Math.round((midnight(at) - midnight(now)) / DAY), time = at.toLocaleTimeString(undefined, { timeStyle: "short" });
  return days === 0 ? `today at ${time}` : days === 1 ? `tomorrow at ${time}` : days === -1 ? `yesterday at ${time}` : at.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
const spoken = (name: string): string => name.replace(/[._/:-]+/g, " ").trim();
export function watchWords(w: Watch, teamName: (id: string) => string): string {
  if (w.kind === "repository") return `The folder changes (looked at every ${w.everyMinutes} minutes)`;
  if (w.kind === "calendar") {
    const r = w.recurrence;
    return r.kind === "once" ? `Once, ${when(r.at)}` : r.kind === "daily" ? `Every day at ${r.time}` : `Every ${r.weekdays.map((d) => DAYS[d]).join(", ")} at ${r.time}`;
  }
  if (w.source.startsWith("institution:")) return `A case of ${teamName(w.source.slice("institution:".length))} is ${w.type}`;
  return `“${spoken(w.type)}” is reported by ${spoken(w.source)}${w.when ? `, when ${w.when}` : ""}`;
}
/** Why a case was opened, for somebody who never saw how a report is named. What another team was told comes in quotes, and the closing one is left over here. */
export const whyWords = (why: string): string => {
  const plain = why.replace(/^New commit /, "The folder changed: ").trim(), event = /^([\w.:/-]+) from ([\w.:/-]+)["”]?(.*)$/s.exec(plain);
  return event ? `${spoken(event[1]!)[0]!.toUpperCase()}${spoken(event[1]!).slice(1)}, reported by ${spoken(event[2]!)}${event[3]!.replace(/_/g, " ")}` : plain;
};
export const shareUsed = (used: number, allowed: number): string => { const part = allowed > 0 ? (used / allowed) * 100 : 0; return used === 0 ? "None used yet" : part < 1 ? "Less than 1% used" : `${Math.round(part)}% used`; };
export const limitWords = (t: Pick<Terms, "limits">): string => `${t.limits.open === 1 ? "One case" : `${t.limits.open} cases`} at a time, at most ${t.limits.perDay} a day`;

export type Tone = "calm" | "good" | "wait" | "bad";
export function stateWords(d: Pick<Duty, "state" | "next" | "wait"> & { readonly paused: { readonly words: string } | null }): string {
  if (d.state === "proposed") return "Proposed";
  if (d.state === "ended") return "Ended";
  if (d.state === "working") return "Working";
  if (d.state === "paused") return `Paused: ${d.paused?.words ?? "waiting for you"}`;
  if (d.state === "held") {
    const w = d.wait;
    return !w ? "Held back: today's limit or the cases already open" : w.kind === "unset" ? `Held back: nobody has said how much ${w.resource} there is` : w.kind === "too-little" ? `Held back: it needs ${w.amount} of ${w.resource}, more than there is` : `Held back: waiting its turn for ${w.resource}`;
  }
  return d.next ? `Asleep until ${when(d.next)}` : "Asleep until something happens";
}

type Row = readonly [string, ReactNode];
/** What a team may do to itself without asking, in the order Workbench names it. */
const ALLOWED: Readonly<Record<string, string>> = { "duty.revise": "make this smaller", "duty.retire": "end this", "routine.change": "change how it does it", "team.form": "set up a team for a while", "team.dissolve": "end such a team", "case.open": "open a case", "organization.overview": "look at the whole organization" };
export function Promised({ terms: t, owner, teamName, more = [] }: { readonly terms: Partial<Terms>; readonly owner?: string | undefined; readonly teamName: (id: string) => string; readonly more?: readonly Row[] }): ReactNode {
  const rows: Row[] = [
    ...(t.direction ? [["Looks after", t.direction] as const] : []),
    ...(Array.isArray(t.watches) && t.watches.every((w) => typeof w === "object") && t.watches.length ? [["Starts a case when", t.watches.map((w) => watchWords(w, teamName)).join("; ")] as const] : []),
    ...(Array.isArray(t.doneWhen) && t.doneWhen.length ? [["Went well when", t.doneWhen.join("; ")] as const] : []),
    ...(t.owner ? [["Answers for it", owner ?? personName(t.owner)] as const] : []),
    ...(t.limits?.open && t.limits.perDay ? [["Limits", `${limitWords({ limits: t.limits })}${t.expiresAt ? `, until ${day(t.expiresAt)}` : ""}${t.failuresBeforePause ? `. It pauses itself after ${t.failuresBeforePause} that go wrong` : ""}`] as const] : []),
    ...(t.serves ? [["Serves", readable(t.serves.name)] as const] : []),
    ...(Array.isArray(t.claims) && t.claims.length ? [["Needs", t.claims.map((c) => `${c.amount} of ${spoken(c.resource)}`).join(", ")] as const] : []),
    ...(t.intervene ? [["Asks you first when", spoken(t.intervene.replace(/_/g, " "))] as const] : []),
    ...(t.endWhen ? [["Is over when", spoken(t.endWhen.replace(/_/g, " "))] as const] : []),
    ...(Array.isArray(t.allows) && t.allows.length ? [["May do without asking", t.allows.map((a) => ALLOWED[a] ?? spoken(a)).join(", ")] as const] : []),
    ...(t.limits?.payment ? [["May pay", `${t.limits.payment} in all`] as const] : []),
    ...(Array.isArray(t.effects) && t.effects.length ? [["Changes for others", t.effects.map((e) => spoken(e.subject)).join(", ")] as const] : []),
    ...(Array.isArray(t.relies) && t.relies.length ? [["Counts on", t.relies.map((r) => `${spoken(r.subject)}: ${spoken(r.expects)}`).join(", ")] as const] : []),
    ...more,
  ];
  return <dl className="org-promise">{rows.map(([name, words]) => <div key={name}><dt>{name}</dt><dd>{words}</dd></div>)}</dl>;
}

/** What is different between two versions of the same promise, in the words both are shown in. */
export function differences(was: Terms, now: Terms, teamName: (id: string) => string, folderName: (id: string) => string = (id) => id): readonly { readonly what: string; readonly was: string; readonly now: string }[] {
  const each = (t: Terms): Readonly<Record<string, string>> => ({ "Looks after": t.direction, "Starts a case when": t.watches.map((w) => watchWords(w, teamName)).join("; "), "Went well when": t.doneWhen.join("; "), "Answers for it": personName(t.owner), "Cases at a time": String(t.limits.open), "Cases a day": String(t.limits.perDay), "AI allowance": t.limits.tokens.toLocaleString(), Ends: day(t.expiresAt), Serves: readable(t.serves.name), Needs: t.claims.map((c) => `${c.amount} of ${spoken(c.resource)}`).join(", ") || "Nothing shared", Priority: String(t.priority), "Works in the folder": folderName(t.workspaceId) });
  const a = each(was), b = each(now);
  return Object.keys(a).filter((k) => a[k] !== b[k]).map((what) => ({ what, was: a[what]!, now: b[what]! }));
}

const LOOKED: readonly (readonly [keyof NonNullable<Change["answers"]>, string])[] = [["coveredBy", "Is it looked after already?"], ["teamsAble", "Which teams could do it?"], ["temporaryEnough", "Would a team for a while be enough?"], ["standingCheaper", "Is keeping it up worth it?"], ["needsAuthority", "Does it need your permission?"]];
/** What a team asks for, with its reason, what was looked up first, and the promise it would make. */
export function Proposal({ change: c, teamName = () => "another team" }: { readonly change: Change; readonly teamName?: (id: string) => string }): ReactNode {
  const called = (v: unknown): string => (typeof v === "object" && v !== null && "title" in v ? String(v.title) : typeof v === "string" ? v : "");
  // "Nobody" is an answer to who, "No" to whether. A value this desk does not know is left to the reason beside it.
  const said = (v: unknown): string => (v === true ? "Yes" : v === false || v === null ? "No" : Array.isArray(v) ? v.map(called).filter(Boolean).join(", ") || "None" : "");
  const looked = LOOKED.flatMap(([key, asks]) => { const a = c.answers?.[key]; return a ? [{ key, asks, words: [said(a.value), a.because].filter(Boolean).join(". ") }] : []; });
  return (
    <div data-proposal={c.kind}>
      <p><b>Why:</b> {c.reason}</p>
      {c.terms && <><h3>What it would be</h3><Promised terms={c.terms} teamName={teamName} /></>}
      {looked.length > 0 && <><h3>What was looked at first</h3><dl className="org-promise">{looked.map((l) => <div key={l.key}><dt>{l.asks}</dt><dd>{l.words}</dd></div>)}</dl></>}
    </div>
  );
}
