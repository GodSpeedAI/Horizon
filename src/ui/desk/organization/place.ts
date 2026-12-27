/**
 * Where a person was in the organization, so that leaving it and coming back, or following a decision to the work behind it
 * and returning, loses nothing: the team, the part, the responsibility, the case, what was searched for and how far down.
 * Kept while the page is open. It holds ids and the words of a search, never what an organization says.
 */
import { useSyncExternalStore } from "react";
import type { NeedKind } from "./needs.ts";

export type Part = "documents" | "model" | "records" | "alternatives" | "work";
export interface Place {
  /** The organization on this desk. */ readonly team: string | null; readonly part: Part | null;
  /** A working copy in Workbench, when only that is known; the overview finds its team. */ readonly institution: string | null;
  /** Null until one was opened; empty once the person closed it, so it is not opened for them again. */ readonly duty: string | null; readonly case: string | null;
  readonly find: string; readonly shown: Readonly<Record<string, number>>;
  /** Where to go back to, when the person came from somewhere else. */ readonly from: "decide" | null;
  /** In Needs You: the card to come back to, and what was looked for. */ readonly card: string | null; readonly needFind: string; readonly needOnly: NeedKind | null; readonly needUpTo: number;
}
export const START_PLACE: Place = { team: null, part: null, institution: null, duty: null, case: null, find: "", shown: {}, from: null, card: null, needFind: "", needOnly: null, needUpTo: 20 };
let place = START_PLACE;
const hearing = new Set<() => void>(), depth = new Map<string, number>();
export const goTo = (to: Partial<Place>): void => { place = { ...place, ...to }; for (const tell of hearing) tell(); };
export const placeNow = (): Place => place;
export const usePlace = (): Place => useSyncExternalStore((tell) => { hearing.add(tell); return () => hearing.delete(tell); }, placeNow, placeNow);
/** The team the page is on, and the part of it, is what a depth belongs to. */
export const depthKey = (p: Pick<Place, "team" | "part">): string => `${p.team ?? ""}/${p.team ? (p.part ?? "") : ""}`;
export const keepDepth = (key: string, top: number): void => void depth.set(key, top);
export const depthOf = (key: string): number => depth.get(key) ?? 0;
/** What the person last looked at, so "this" in what they type means something. */
export interface LookedAt { readonly duty: string; readonly institution: string; readonly title: string; readonly words: string }
let lookedAt: LookedAt | null = null;
export const look = (at: LookedAt | null): void => { lookedAt = at; };
export const lastLookedAt = (): LookedAt | null => lookedAt;
