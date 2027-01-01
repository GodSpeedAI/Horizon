/** What the live journeys in organization-federation.ts have to show. Kept apart from the script so it can be tested. */

/** The change the journey adopts and measures, and whose it was. Only a proposal that passed is the model's. */
export function measuredChange<T extends { readonly branch?: string | null | undefined }>(proposed: string | null, improvements: readonly T[]): { readonly found: T; readonly by: "model" | "computed" } {
  const theirs = proposed === null ? undefined : improvements.find((i) => i.branch === proposed);
  return theirs ? { found: theirs, by: "model" } : { found: improvements.at(-1)!, by: "computed" };
}
