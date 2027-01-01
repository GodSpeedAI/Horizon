/** What the live journeys in organization-federation.ts have to show. Kept apart from the script so it can be tested. */

/** The change the journey adopts and measures, and whose it was. Only a proposal that passed is the model's. */
export function measuredChange<T extends { readonly branch?: string | null | undefined }>(proposed: string | null, improvements: readonly T[]): { readonly found: T; readonly by: "model" | "computed" } {
  const theirs = proposed === null ? undefined : improvements.find((i) => i.branch === proposed);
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
    if (!t.cases.some((c) => c.steps.some((s) => s.status === "done" && (!seen.model || s.substrate === "expert")))) missing.push(`${t.name}: no ${seen.model ? "model" : "one"} worked a case opened now`);
  }
  if (!all.some((c) => c.steps.some((s) => s.substrate === "institution" && s.status === "done"))) missing.push("no matter crossed teams");
  if (!all.some((c) => c.status === "done" && !c.steps.some((s) => s.substrate === "person" && s.status === "done"))) missing.push("nothing was settled without the person");
  if (seen.waiting === 0) missing.push("nothing needs the person");
  if (!seen.outside) missing.push("no act outside authority was refused");
  return missing;
}
