/**
 * What can be said about a connected item since it was reviewed (REQ-DESK-005). Exact words are compared and nothing else:
 * no answer here says that something is true, and where the same part cannot be found that limit is the answer.
 */
import { passagesOf, sourceAt } from "./document.ts";
import type { PinnedSource } from "./source.ts";

/** What of a wording was reviewed: all of it, one passage (its place in that wording), or one source by its reference. */
export interface Scope {
  readonly passage?: number;
  readonly reference?: string;
}
export interface Wording {
  readonly rev: number;
  readonly body: string;
  readonly sources: readonly PinnedSource[];
}

export type Condition = "same_wording" | "no_relevant_change" | "changed" | "cannot_match" | "observation" | "not_available";
export type Assessment = "none" | "holds" | "material" | "contradicts";
export const ASSESSMENTS: readonly Assessment[] = ["none", "holds", "material", "contradicts"];

const squeeze = (words: string): string => words.trim();

/** The words of a scope in one wording; null when the wording has no such part. A source has no words here. */
export function wordsOf(wording: Wording, scope: Scope): string | null {
  if (scope.reference !== undefined) return sourceAt(scope.reference, wording.sources) === undefined ? null : "";
  return scope.passage === undefined ? wording.body : (passagesOf(wording.body)[scope.passage] ?? null);
}

/** The reviewed part in another wording of the same note, when exact words settle which part that is. */
export function matched(reviewed: Wording, scope: Scope, now: Wording): { readonly condition: Condition; readonly scope: Scope | null } {
  if (scope.reference !== undefined) return { condition: "observation", scope: sourceAt(scope.reference, now.sources) === undefined ? null : scope };
  if (now.rev === reviewed.rev) return { condition: "same_wording", scope };
  if (scope.passage === undefined) return { condition: now.body === reviewed.body ? "no_relevant_change" : "changed", scope };
  const before = passagesOf(reviewed.body).map(squeeze);
  const after = passagesOf(now.body).map(squeeze);
  const words = before[scope.passage];
  const once = (all: readonly string[]): boolean => all.filter((one) => one === words).length === 1;
  if (words !== undefined && once(before) && once(after)) return { condition: "no_relevant_change", scope: { passage: after.indexOf(words) } };
  // Nothing else moved or changed, so what stands in its place is the same part with other words.
  const rest = before.length === after.length && before.every((one, index) => index === scope.passage || one === after[index]);
  if (words !== undefined && rest) return { condition: after[scope.passage] === words ? "no_relevant_change" : "changed", scope: { passage: scope.passage } };
  return { condition: "cannot_match", scope: null };
}

export const CONDITION_WORDS: Readonly<Record<Condition, string>> = {
  same_wording: "The same wording as reviewed.",
  no_relevant_change: "No relevant change: these words are the same, other parts of the note may differ. Only words were compared.",
  changed: "Changed since it was reviewed.",
  cannot_match: "Cannot be matched: the reviewed part is not found for certain in the wording now. Compare them yourself.",
  observation: "A kept observation. It does not change; compare it with a later one that you choose.",
  not_available: "Not available, so nothing can be compared.",
};
export const ASSESSMENT_WORDS: Readonly<Record<Assessment, string>> = { none: "No assessment", holds: "Still holds", material: "A material change", contradicts: "They contradict each other" };

export interface EndView {
  readonly note_id: string;
  readonly scope: Scope;
  readonly rev: number;
  /** Null when the item is not available, or a source, which is opened on its own. */
  readonly reviewed: string | null;
  /** The note as it is now, with the place of the reviewed part in it when that is certain. */
  readonly now: { readonly rev: number; readonly words: string | null; readonly scope: Scope | null; readonly passages: readonly string[]; readonly sources: readonly string[] } | null;
  readonly title: string;
  readonly condition: Condition;
}
export interface ConnectionView {
  readonly connection_id: string;
  readonly case_ref: string;
  readonly rev: number;
  readonly label: string;
  readonly follow: boolean;
  readonly first: EndView;
  readonly second: EndView;
  readonly assessment: Assessment;
  readonly reviewed_by: string;
  readonly reviewed_at: string;
}
export const canFollow = (first: Scope, second: Scope): boolean => first.reference === undefined && second.reference === undefined;
/** What was reviewed is no longer all there is now. */
export const movedOn = (view: ConnectionView): boolean => [view.first, view.second].some((end) => end.now !== null && end.now.rev !== end.rev);

/** The condition a proposed action rests on: a connection as it was on the screen, by its revisions and never by its words. */
export interface Because {
  readonly case_ref: string;
  readonly connection_id: string;
  readonly rev: number;
  readonly first_now: number;
  readonly second_now: number;
}
export const becauseOf = (view: ConnectionView): Because | null => (view.first.now === null || view.second.now === null ? null : { case_ref: view.case_ref, connection_id: view.connection_id, rev: view.rev, first_now: view.first.now.rev, second_now: view.second.now.rev });
