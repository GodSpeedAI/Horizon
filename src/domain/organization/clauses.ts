/**
 * Source documents cut into clauses. A clause is the smallest thing an organization's model may cite: one numbered
 * sentence, one list item or one table row, with the words exactly as they stand and the line they stand on.
 */
import { createHash } from "node:crypto";

export interface SourceDocument {
  /** Short name used in citations, such as `SOP-1`. */
  readonly id: string;
  readonly title: string;
  readonly text: string;
}
export interface Clause {
  /** `SOP-1#2.3`. */
  readonly id: string;
  readonly doc: string;
  readonly heading: string;
  readonly text: string;
  readonly line: number;
  /** A table row keeps its cells under the words of the header. */
  readonly cells?: Readonly<Record<string, string>>;
}

export const sha256 = (text: string): string => `sha256:${createHash("sha256").update(text).digest("hex")}`;
export function groupBy<T, K>(items: Iterable<T>, key: (item: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const item of items) { const k = key(item), same = out.get(k); if (same) same.push(item); else out.set(k, [item]); }
  return out;
}
export const squash = (text: string): string => text.replace(/\s+/g, " ").trim();
const STOP = new Set(["the", "a", "an", "of", "for", "to", "and", "in", "on", "with", "by", "each", "every", "any", "all", "it", "its", "their", "that", "which", "from", "whether", "what", "against"]);
export const words = (text: string): string[] => text.split(/[^A-Za-z]+/).filter((w) => w && !STOP.has(w.toLowerCase()));
/** One plain form of a word: without a plural or a verb ending, so "approves" and "approved" meet "approve". */
export const stem = (word: string): string => word.toLowerCase().replace(/(ss|x|ch|sh)es$/, "$1").replace(/(ies|ied)$/, "y").replace(/(?<=\w\w[^s])s$/, "").replace(/(?<=\w{3})(ments?|ing|ed)$/, "").replace(/([^aeiou0-9])\1$/, "$1").replace(/(?<=\w\w)e$/, "");
/** A whole duty in one form: two duties are the same only when every word of them is, articles aside. */
export const dutyKey = (does: string): string => does.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !/^(the|a|an)$/.test(w)).map(stem).join(" ");
const plain = (text: string): string => squash(text.replace(/\*\*|__|`/g, ""));
const cellsOf = (row: string): string[] => row.trim().replace(/^\||\|$/g, "").split("|").map(plain);

export function clausesOf(doc: SourceDocument): readonly Clause[] {
  const out: Clause[] = [], used = new Map<string, number>();
  let heading = "", section = "", header: string[] | null = null, counter = 0;
  const add = (label: string, text: string, line: number, cells?: Record<string, string>): void => {
    if (!text) return;
    const seen = used.get(label) ?? 0;
    used.set(label, seen + 1);
    out.push({ id: `${doc.id}#${label}${seen ? `-${seen + 1}` : ""}`, doc: doc.id, heading, text, line, ...(cells ? { cells } : {}) });
  };
  const next = (): string => `${section || "0"}.${++counter}`;
  const lines = doc.text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!, line = i + 1, text = raw.trim();
    const isRow = text.startsWith("|") && text.endsWith("|");
    if (!isRow) header = null;
    if (!text) continue;
    const head = /^#{1,6}\s+(?:(\d+(?:\.\d+)*)\.?\s+)?(.+)$/.exec(text);
    if (head) {
      heading = plain(head[2]!);
      section = head[1] ?? heading.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32);
      counter = 0;
      continue;
    }
    if (isRow) {
      if (/^[|\s:-]+$/.test(text)) continue;
      const cells = cellsOf(text);
      if (!header) { header = cells; continue; }
      add(next(), cells.join(" | "), line, Object.fromEntries(header.map((h, n) => [h.toLowerCase(), cells[n] ?? ""])));
      continue;
    }
    const numbered = /^(\d+(?:\.\d+)+)\.?\s+(.+)$/.exec(text), item = /^(?:[-*]|\d+[.)])\s+(.+)$/.exec(text);
    let body = numbered?.[2] ?? item?.[1] ?? text;
    // A sentence may run over several lines; a blank line, a list, a table or a heading ends it.
    while (i + 1 < lines.length && lines[i + 1]!.trim() && !/^\s*(#{1,6}\s|[-*]\s|\d+(\.\d+)*[.)]?\s|\|)/.test(lines[i + 1]!)) body += ` ${lines[++i]!.trim()}`;
    // One clause for each sentence, so a citation points at the words that matter.
    const sentences = plain(body).match(/[^.!?]+(?:[.!?](?!\s|$)[^.!?]*)*[.!?]?/g) ?? [];
    sentences.map((s) => s.trim()).filter(Boolean).forEach((sentence, n, all) =>
      add(numbered ? `${numbered[1]}${all.length > 1 ? String.fromCharCode(97 + (n % 26)) : ""}` : next(), sentence, line));
  }
  return out;
}
