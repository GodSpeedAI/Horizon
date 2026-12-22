/** A link back from Workbench names its case (`/desk?case=<id>`): which case to open, or that it is not here. */
export function caseAsked(search: string, cases: readonly { readonly case_ref: string; readonly purpose: string }[]): { readonly select: string | null; readonly words: string } | null {
  const id = new URLSearchParams(search).get("case");
  if (id === null || id === "") return null;
  const found = cases.find((c) => c.case_ref === `case:${id}`);
  return found === undefined
    ? { select: null, words: "The case you came back for cannot be opened: it is not on this desk now." }
    : { select: found.case_ref, words: `Opened the case you came back for: ${found.purpose}` };
}
