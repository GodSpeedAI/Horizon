/**
 * What a person asked to be shown, when they say it plainly enough to answer at once and without an AI worker. Anything else
 * goes to one, which may still find that only something should be shown.
 */
import type { Shown } from "../../../capabilities/organization-direction.ts";

const ASKS: readonly (readonly [Shown, RegExp])[] = [
  ["what-if", /\bwhat (?:would|will|happens?)\b.*\bif\b|\bwhat if\b/i],
  ["why", /\b(?:why|explain)\b.*\b(?:decision|decided|approved|refused|answer(?:ed)?)\b/i],
  ["needs-me", /\b(?:needs?|wants?|waits?|waiting)\b.*\b(?:me|my (?:attention|answer|decision|judge?ment))\b|\bmy attention\b/i],
  ["new-team", /\b(?:establish|set up|create|make|form|start|build)\b.{0,20}\bteam\b/i],
  ["commitments", /\b(?:monitor|show|check|how are|see|list|review)\b.*\b(?:commitments?|responsibilit(?:y|ies)|promises?|duties)\b/i],
];
/** Words that say when something is to be done ask for work, not only to be shown the list of what is already kept up. */
export const shownFor = (words: string): Shown | null => { const shown = ASKS.find(([, says]) => says.test(words))?.[0] ?? null; return shown === "commitments" && whenSaid(words) !== null ? null : shown; };

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
/** When something is to be done, as far as the words say so. Null when they do not. */
export function whenSaid(words: string): { readonly weekday: number | null; readonly time: string | null } | null {
  const day = DAYS.findIndex((d) => new RegExp(`\\b(?:every|each|on)\\s+${d}s?\\b|\\b${d}s\\b`, "i").test(words)), weekly = /\b(?:every week|each week|weekly|once a week)\b/i.test(words), daily = /\b(?:every (?:day|morning|evening|night)|each (?:day|morning)|daily)\b/i.test(words);
  const at = /\bat\s+(\d{1,2})(?::([0-5]\d))?\s*(am|pm)?\b/i.exec(words), hour = at ? (Number(at[1]) % (at[3] ? 12 : 24)) + (at[3]?.toLowerCase() === "pm" ? 12 : 0) : null;
  // "At 7" is a time once a day was named. Without one it may be anything: "at 3 teams".
  const time = at && hour !== null && Number(at[1]) < 24 && (at[2] || at[3] || day >= 0 || weekly || daily) ? `${String(hour).padStart(2, "0")}:${at[2] ?? "00"}` : null;
  return day >= 0 ? { weekday: day, time } : weekly ? { weekday: 1, time } : daily || time ? { weekday: null, time } : null;
}
/** A short name out of a longer sentence: its first few words, without what says when. */
export function shortName(words: string): string {
  const plain = words.trim().split(/[.;\n]/)[0]!.replace(/^(?:please\s+)?(?:(?:every|each|on)\s+\w+,?\s+)?(?:at\s+[\d:]+\s*(?:am|pm)?,?\s+)?/i, "").trim() || words.trim();
  const cut = plain.length <= 60 ? plain : `${plain.slice(0, 60).replace(/\s+\S*$/, "")}`;
  return cut ? cut[0]!.toUpperCase() + cut.slice(1) : "";
}
