/**
 * A potential organization: a change written into the `.sea` source itself, so there is only ever one kind of model.
 * Each edit names the step it touches; everything else in the file stays byte for byte as it was.
 */
import { flowBlock, pascalOf, stepLines } from "./sea.ts";
import type { StepKind } from "./reading.ts";

export type Edit =
  | { readonly do: "set"; readonly step: string; readonly field: "performed_by" | "when" | "reviews" | "kind"; readonly value: string | null }
  | { readonly do: "after"; readonly step: string; readonly after: readonly string[] }
  | { readonly do: "within"; readonly step: string; readonly minutes: number | null }
  | { readonly do: "person"; readonly step: string; readonly required: boolean }
  | { readonly do: "remove"; readonly step: string }
  | { readonly do: "add"; readonly step: string; readonly role: string; readonly kind: StepKind; readonly after: readonly string[]; readonly reviews: string | null; readonly when: string | null; readonly result: string };

export class EditRefused extends Error { override readonly name = "EditRefused"; }
const NAME = /^[A-Za-z][A-Za-z0-9 _-]{0,59}$/;
const safe = (text: string): string => { if (/["\\\p{Cc}\u2028\u2029]/u.test(text) || text.length > 200) throw new EditRefused("Names cannot hold quotes or line breaks."); return text; };

/** Every step of the file: where its block starts and ends. */
function blocks(source: string): Map<string, { readonly start: number; readonly end: number; readonly text: string }> {
  const found = new Map<string, { start: number; end: number; text: string }>();
  const lines = source.split("\n");
  for (let at = 0, n = 0; n < lines.length; at += lines[n]!.length + 1, n += 1) {
    if (!lines[n]!.startsWith('flow "')) continue;
    let last = n + 1;
    while (last < lines.length && /^[ \t]+\S/.test(lines[last]!) && !/^[ \t]+from "/.test(lines[last]!)) last += 1;
    if (!/^[ \t]+from "[^"]*" to "[^"]*"/.test(lines[last] ?? "")) continue;
    if (/^[ \t]+quantity /.test(lines[last + 1] ?? "")) last += 1;
    const text = lines.slice(n, last + 1).join("\n"), id = /@interaction "([^"]+)"/.exec(text)?.[1];
    if (id) found.set(id, { start: at, end: at + text.length, text });
  }
  return found;
}
const setLine = (block: string, key: string, value: string | null): string => {
  const line = new RegExp(`^([ \\t]+)@${key} [^\\n]*\\n`, "m"), has = line.test(block);
  if (value === null) return block.replace(line, "");
  return has ? block.replace(line, (_all, indent: string) => `${indent}@${key} ${value}\n`) : block.replace(/^([ \t]+)from "/m, (_all, indent: string) => `${indent}@${key} ${value}\n${indent}from "`);
};
const quoted = (items: readonly string[]): string => `[${items.map((i) => `"${safe(i)}"`).join(", ")}]`;

/** `why` becomes the source of what changed: a proposal is cited as a proposal. */
export function edited(source: string, edits: readonly Edit[], proposal: string): string {
  let text = source;
  for (const edit of edits) {
    const all = blocks(text), at = all.get(edit.step);
    if (edit.do === "add") {
      if (at) throw new EditRefused(`There is already a step called ${edit.step}.`);
      if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(edit.step) || !NAME.test(edit.role) || !NAME.test(edit.result)) throw new EditRefused("A new step needs a short name, a role and what it produces.");
      const before = all.get(edit.after[0] ?? ""), ends = before ? /from "([^"]*)" to "([^"]*)"/.exec(before.text)! : null, role = pascalOf(edit.role), result = pascalOf(edit.result);
      const unit = new RegExp(`^role_binding "${role}" for "([^"]+)"`, "m").exec(text)?.[1];
      if (!unit) throw new EditRefused(`${edit.role} is not a role of this organization.`);
      text = `${text.trimEnd()}\n\n${new RegExp(`^resource "${result}"`, "m").test(text) ? "" : `resource "${result}"\n`}${flowBlock(result, ends?.[2] ?? unit, unit, stepLines({ id: edit.step, role: edit.role, kind: edit.kind, after: edit.after.map(safe), reviews: edit.reviews && safe(edit.reviews), when: edit.when && safe(edit.when), requires_person: false, within_minutes: null, evidence: null, basis: "declared", sources: [`PROPOSAL#${safe(proposal)}`] }))}\n`;
      continue;
    }
    if (!at) throw new EditRefused(`There is no step called ${edit.step}.`);
    let block = at.text;
    if (edit.do === "remove") {
      // What waited on the step now waits on what the step waited on.
      const before = [...(/@after \[([^\]]*)\]/.exec(block)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
      text = `${text.slice(0, at.start)}${text.slice(at.end).replace(/^\n+/, "")}`;
      for (const [id, other] of [...blocks(text)].reverse()) {
        const after = [...(/@after \[([^\]]*)\]/.exec(other.text)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
        if (!after.includes(edit.step)) continue;
        const now = [...new Set(after.flatMap((a) => (a === edit.step ? before : [a])))].filter((a) => a !== id);
        text = text.slice(0, other.start) + setLine(other.text, "after", now.length ? quoted(now) : null) + text.slice(other.end);
      }
      continue;
    }
    if (edit.do === "set") block = setLine(block, edit.field, edit.value === null ? null : `"${safe(edit.field === "performed_by" ? pascalOf(edit.value) : edit.value)}"`);
    if (edit.do === "after") block = setLine(block, "after", edit.after.length ? quoted(edit.after) : null);
    if (edit.do === "within") block = setLine(block, "within_minutes", edit.minutes === null ? null : String(Math.max(1, Math.round(edit.minutes))));
    if (edit.do === "person") block = setLine(block, "requires", edit.required ? `"person"` : null);
    const sources = [...(/@source \[([^\]]*)\]/.exec(block)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
    block = setLine(block, "source", quoted([...new Set([...sources, `PROPOSAL#${proposal}`])]));
    text = text.slice(0, at.start) + block + text.slice(at.end);
  }
  return text;
}
