/**
 * How the rules agents work under stand, read from Workbench for the desk. Workbench holds the packs, the decisions and
 * the evidence, and works out each standing; the desk shows the same answer and keeps no copy and no opinion of its own.
 */
import { guarded, type Access } from "./workshop.ts";

const WAIT_MS = 15_000;
export type ControlState = "holding" | "due" | "broken" | "noted" | "off";
export type Coverage = "supported" | "partial" | "human" | "inapplicable" | "unmapped";
export interface AssuredPack {
  readonly id: string; readonly title: string; readonly kind: string; readonly version: string; readonly hash: string; readonly mode: "audit" | "approval" | "enforce"; readonly mandatory: boolean;
  readonly by: string; readonly at: string; readonly scope: { readonly kind: string; readonly name?: string }; readonly missing?: boolean; readonly limits: readonly string[];
  readonly controls: readonly { readonly id: string; readonly title: string; readonly standing: ControlState; readonly words: string; readonly proof: readonly { readonly kind: string; readonly ref: string; readonly at: string; readonly words: string }[] }[];
  readonly requirements: readonly { readonly id: string; readonly title: string; readonly coverage: Coverage; readonly controls: readonly string[]; readonly why: string; readonly from?: string; readonly until?: string }[];
}
export const CHAIN = ["goal", "rules", "work", "evidence", "kept"] as const;
/** One piece of work from its goal to what was kept, as Workbench works it out of its records. */
export interface WorkChain {
  readonly id: string; readonly title: string; readonly state: "holds" | "broken" | "open"; readonly words: string;
  readonly links: readonly { readonly part: (typeof CHAIN)[number]; readonly state: "holds" | "broken" | "open"; readonly words: string }[];
  readonly by: readonly { readonly name: string; readonly how: string }[];
}
export interface AssuranceState {
  /** Absent when it could not be read. The rules are shown all the same. */
  readonly work?: { readonly chains: readonly WorkChain[]; readonly more: number };
  readonly installed: readonly AssuredPack[]; readonly asOf: string; readonly clashes: readonly { readonly words: string }[];
  readonly proposals: readonly { readonly id: string; readonly effect: string; readonly why: string; readonly by: string; readonly at: string }[];
  readonly decisions: readonly { readonly id: string; readonly at: string; readonly outcome: string; readonly words: string; readonly by: string }[];
}
export type AssuranceAnswer = { readonly state: "read"; readonly assurance: AssuranceState } | { readonly state: "stopped"; readonly message: string };

export async function assurance(access: Access): Promise<AssuranceAnswer> {
  if (access.kind !== "ready") return { state: "stopped", message: access.words };
  const [rules, followed] = await Promise.all([
    guarded(access.client.invoke("assurance.overview", {}), WAIT_MS) as unknown as Promise<AssuranceState>,
    (guarded(access.client.invoke("trajectory.chains", {}), WAIT_MS) as unknown as Promise<NonNullable<AssuranceState["work"]>>).catch(() => undefined),
  ]);
  const { installed, asOf, clashes, proposals, decisions } = rules;
  const work = followed?.chains ? { work: { more: followed.more, chains: followed.chains.map((c) => ({ id: c.id, title: c.title, state: c.state, words: c.words, links: c.links.map(({ part, state, words }) => ({ part, state, words })), by: c.by.map(({ name, how }) => ({ name, how })) })) } } : {};
  return { state: "read", assurance: { ...work, installed, asOf, clashes, proposals, decisions: decisions.map(({ id, at, outcome, words, by }) => ({ id, at, outcome, words, by })) } };
}
