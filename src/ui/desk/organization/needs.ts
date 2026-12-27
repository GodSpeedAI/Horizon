/** What waits for a person, told apart in eight kinds, and what belongs together joined. */
import type { AttentionItem } from "../../../capabilities/organization-work.ts";

export type NeedKind = "permission" | "clash" | "exception" | "blocked" | "change" | "found" | "risk" | "judgment";
export const NEEDS: Readonly<Record<NeedKind, { readonly word: string; readonly many: string }>> = {
  permission: { word: "Your permission", many: "need your permission" }, clash: { word: "Work that clashes", many: "are work that clashes" }, exception: { word: "Out of the ordinary", many: "are out of the ordinary" },
  blocked: { word: "Work that stopped", many: "are work that stopped" }, change: { word: "A proposed change", many: "are proposed changes" }, found: { word: "Something found", many: "are something found" },
  risk: { word: "A risk", many: "are risks" }, judgment: { word: "Your judgment", many: "need your judgment" },
};
/** Raising what may be used, and answers that let more run by itself, are a permission whatever they came from. */
export function needKind(item: Pick<AttentionItem, "kind" | "choices"> & { readonly change?: string | null }): NeedKind {
  switch (item.kind) {
    case "step": return "judgment";
    case "stopped": return "blocked";
    case "paused": return item.choices.some((c) => c.id === "more" || c.id === "renew") ? "permission" : "exception";
    case "resource": return item.choices.some((c) => c.id === "first") ? "clash" : "permission";
    case "conflict": return "clash";
    case "authority": return "permission";
    case "ended": return "risk";
    case "change": return item.change === "capability.need" ? "found" : "change";
  }
}
/** Matters that ask the same thing about the same responsibility stand together, so a burst reads as one thing that happened. */
export const joinedBy = (item: AttentionItem): string => (item.mandateId === null || item.kind === "conflict" || item.kind === "change" ? item.id : JSON.stringify([item.institutionId, item.mandateId, item.kind, item.step, item.asks, item.choices.map((c) => c.id)]));

export interface NeedGroup<C> { readonly lead: C; readonly rest: readonly C[] }
type CardLike = { readonly id: string; readonly title: string; readonly held: unknown; readonly organization?: { readonly need: NeedKind; readonly joined: string; readonly institution: string; readonly happened: string } };
/** The waiting cards as a person sees them: oldest first, joined, and only those they look for. The keys follow the same list. */
export function needsShown<C extends CardLike>(cards: readonly C[], looking: { readonly needFind: string; readonly needOnly: NeedKind | null } = { needFind: "", needOnly: null }): readonly NeedGroup<C>[] {
  const words = looking.needFind.trim().toLowerCase(), groups = new Map<string, { lead: C; rest: C[] }>();
  for (const c of cards) {
    const m = c.organization;
    if (c.held !== null || (looking.needOnly && m?.need !== looking.needOnly) || (words && !`${c.title} ${m?.institution ?? ""} ${m?.happened ?? ""}`.toLowerCase().includes(words))) continue;
    const key = m?.joined ?? c.id, had = groups.get(key);
    if (had) had.rest.push(c); else groups.set(key, { lead: c, rest: [] });
  }
  return [...groups.values()];
}
