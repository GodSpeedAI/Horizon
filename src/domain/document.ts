/**
 * A note as an ordered document (REQ-DESK-004). Its text is the one document: a passage is a paragraph, and a line that is
 * exactly the reference of a source confirmed for the note is where that source stands. Every other line is text.
 */
import type { PinnedSource } from "./source.ts";

/** The reference as Workbench writes it. */
export const referenceOf = (pin: PinnedSource): string => `workbench-capture:${pin.run_ref}/${pin.browser_session_ref}/${pin.capture_ref}/${pin.content_digest.replace(/^sha256:/, "")}`;

/** The pin a reference names. Only for references that Horizon itself gave out. */
export function pinOf(reference: string): PinnedSource {
  const [run_ref = "", browser_session_ref = "", capture_ref = "", digest = ""] = reference.replace(/^workbench-capture:/, "").split("/");
  return { run_ref, browser_session_ref, capture_ref, content_digest: `sha256:${digest}` };
}

/** Every source of one wording. A wording from before sources had a place names only the one it was saved with. */
export const sourcesOf = (wording: { readonly source?: PinnedSource | undefined; readonly sources?: readonly PinnedSource[] | undefined }): readonly PinnedSource[] => wording.sources ?? (wording.source === undefined ? [] : [wording.source]);

export const sourceAt = (line: string, sources: readonly PinnedSource[]): PinnedSource | undefined => sources.find((pin) => referenceOf(pin) === line.trim());

/** Sources whose place is not in the text. They are shown below it: taking a line out of the text takes no source from the note. */
export const notPlaced = (body: string, sources: readonly PinnedSource[]): PinnedSource[] => {
  const lines = new Set(body.split("\n").map((line) => line.trim()));
  return sources.filter((pin) => !lines.has(referenceOf(pin)));
};

/** The first line that looks like a reference and is not a confirmed source of this note. */
export const unconfirmedReference = (body: string, sources: readonly PinnedSource[]): string | null =>
  body.split("\n").map((line) => line.trim()).find((line) => /^workbench-capture:\S+$/.test(line) && sourceAt(line, sources) === undefined) ?? null;

export const withSource = (sources: readonly PinnedSource[], pin: PinnedSource | undefined): PinnedSource[] =>
  pin === undefined || sources.some((one) => referenceOf(one) === referenceOf(pin)) ? [...sources] : [...sources, pin];

export const passagesOf = (body: string): string[] => body.split(/\n[ \t]*\n+/).filter((passage) => passage.trim() !== "");

/** The same words with one passage one place up or down. */
export function movedPassage(body: string, index: number, by: -1 | 1): string {
  const passages = passagesOf(body);
  const to = index + by;
  if (passages[index] === undefined || passages[to] === undefined) return body;
  [passages[index], passages[to]] = [passages[to]!, passages[index]!];
  return passages.join("\n\n");
}
