/** How the organization screen says things. Names from the model are written the way people write them. */
export const readable = (name: string): string => { const t = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").replace(/[-_]+/g, " ").trim(); return t ? t[0]!.toUpperCase() + t.slice(1) : ""; };
export const personName = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").replace(/_+/g, " ").trim();
/** Names inside a sentence that came from a check: step names lose their hyphens, role names get their spaces back. */
export function inWords(sentence: string, steps: readonly string[], roles: readonly string[]): string {
  // One pass, longest names first, so a name inside another is left alone.
  const names = new Map([...steps.map((s) => [s, `“${readable(s).toLowerCase()}”`] as const), ...roles.map((r) => [r, personName(r)] as const)]);
  const any = [...names.keys()].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const out = any ? sentence.replace(new RegExp(any, "g"), (n) => names.get(n)!) : sentence;
  return out.replace(/““|””/g, (q) => q[0]!).replace(/([a-z])_([a-z])/g, "$1 $2").replace(/^“?[a-z]/, (l) => l.toUpperCase());
}
export function howLong(minutes: number): string {
  if (!Number.isFinite(minutes)) return "–";
  const m = Math.abs(minutes), sign = minutes < 0 ? "−" : "";
  return sign + (m < 90 ? `${Math.round(m)} min` : m < 2880 ? `${(m / 60).toFixed(m < 600 ? 1 : 0)} h` : `${(m / 1440).toFixed(1)} days`);
}
export const amount = (value: number, unit: "minutes" | "count" | "share"): string => (!Number.isFinite(value) ? "–" : unit === "minutes" ? howLong(value) : unit === "share" ? `${(value * 100).toFixed(1)}%` : value.toFixed(Math.abs(value) < 10 ? 2 : 0));
export const BASIS = { declared: "Your documents say so", inferred: "Read between the lines", unknown: "Nobody has established this" } as const;
const SAID: Readonly<Record<string, string>> = { "!=": "is not", "<=": "is at most", ">=": "is at least", "=": "is", "<": "is below", ">": "is above" };
export const condition = (when: string): string => when.replace(/_/g, " ").replace(/[!<>]=|[=<>]/g, (op) => SAID[op]!);
export const sourceName = (source: string): string => (source.startsWith("RULING#") ? "Your ruling" : source.startsWith("PROPOSAL#") ? "A proposed change" : source.replace("#", ", clause "));
/** What can be said when a search of the drawing turned up nothing: only as much as was looked at. */
export const nothingFound = (search: { readonly complete: boolean; readonly states: number; readonly situations: number } | null): string =>
  !search ? "Nothing is missing from the drawing." : search.complete ? `No step is stuck or left unchecked, in any order and any of ${search.situations} ${search.situations === 1 ? "situation" : "situations"}.` : `No stuck or unchecked step turned up as far as the search got (${search.states} points tried). It could not try everything, so there may be one it did not reach.`;
/** Workbench names the step it asks about after its question. The step is said once, where the work is shown. */
export const plainAsk = (asks: string): string => asks.replace(/\s*\(“[^”]*”\)\s*$/, "").trim() || asks;
