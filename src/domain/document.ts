/**
 * A note as an ordered document (REQ-DESK-004). Its text is the one document: a block is a paragraph, and a line that is
 * exactly the reference of a source confirmed for the note is where that source stands. Every other line is text.
 */
import type { PinnedSource } from "./source.ts";

/** The reference as Workbench writes it. */
export const referenceOf = (pin: PinnedSource): string => `workbench-capture:${[pin.run_ref, pin.browser_session_ref, pin.capture_ref, pin.content_digest.replace(/^sha256:/, "")].join("/")}`;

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

export const blocksOf = (body: string): string[] => body.split(/\n[ \t]*\n+/).filter((block) => block.trim() !== "");

/** The same words with one block one place up or down. */
export function movedBlock(body: string, index: number, by: -1 | 1): string {
  const blocks = blocksOf(body);
  const to = index + by;
  if (blocks[index] === undefined || blocks[to] === undefined) return body;
  [blocks[index], blocks[to]] = [blocks[to]!, blocks[index]!];
  return blocks.join("\n\n");
}
