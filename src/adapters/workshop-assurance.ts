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
export interface AssuranceState {
  readonly installed: readonly AssuredPack[]; readonly asOf: string; readonly clashes: readonly { readonly words: string }[];
  readonly proposals: readonly { readonly id: string; readonly effect: string; readonly why: string; readonly by: string; readonly at: string }[];
  readonly decisions: readonly { readonly id: string; readonly at: string; readonly outcome: string; readonly words: string; readonly by: string }[];
}
export type AssuranceAnswer = { readonly state: "read"; readonly assurance: AssuranceState } | { readonly state: "stopped"; readonly message: string };

export async function assurance(access: Access): Promise<AssuranceAnswer> {
  if (access.kind !== "ready") return { state: "stopped", message: access.words };
  const { installed, asOf, clashes, proposals, decisions } = (await guarded(access.client.invoke("assurance.overview", {}), WAIT_MS)) as unknown as AssuranceState;
  return { state: "read", assurance: { installed, asOf, clashes, proposals, decisions: decisions.map(({ id, at, outcome, words, by }) => ({ id, at, outcome, words, by })) } };
}
