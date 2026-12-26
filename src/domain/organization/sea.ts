/** The settled reading written as `.sea`, the only form that counts. DomainForge decides whether it holds. */
import type { Settled, SettledStep } from "./reading.ts";

export interface SeaModel { readonly namespace: string; readonly version: string; readonly owner: string; readonly title: string; readonly settled: Settled }
export const pascalOf = (name: string): string => name.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join("");
/** Text from a document or a reader never ends a line of the model: every control character and line separator is a space. */
const oneLine = (text: string): string => text.replace(/[\p{Cc}\s]+/gu, " ").trim();
const str = (text: string): string => `"${oneLine(text).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
const list = (items: readonly string[]): string => `[${items.map(str).join(", ")}]`;
const snake = (id: string): string => id.replace(/[^a-z0-9]+/gi, "_").replace(/^(\d)/, "s$1").toLowerCase();

export function stepLines(s: Pick<SettledStep, "id" | "role" | "kind" | "after" | "reviews" | "when" | "requires_person" | "within_minutes" | "evidence" | "basis" | "sources"> & { readonly does?: string }): string[] {
  return [
    `@interaction ${str(s.id)}`,
    ...(s.does ? [`@does ${str(s.does)}`] : []),
    ...(s.role ? [`@performed_by ${str(pascalOf(s.role))}`] : []),
    `@kind ${str(s.kind)}`,
    ...(s.after.length ? [`@after ${list(s.after)}`] : []),
    ...(s.reviews ? [`@reviews ${str(s.reviews)}`] : []),
    ...(s.when ? [`@when ${str(s.when)}`] : []),
    ...(s.requires_person ? [`@requires "person"`] : []),
    ...(s.within_minutes !== null ? [`@within_minutes ${s.within_minutes}`] : []),
    ...(s.evidence ? [`@evidence ${str(s.evidence)}`] : []),
    `@basis ${str(s.basis)}`,
    ...(s.sources.length ? [`@source ${list(s.sources)}`] : []),
  ];
}
export const flowBlock = (resource: string, from: string, to: string, lines: readonly string[]): string => [`flow ${str(resource)}`, ...lines.map((l) => `    ${l}`), `    from ${str(from)} to ${str(to)}`, "    quantity 1"].join("\n");

export function seaOf(model: SeaModel): string {
  const { settled } = model, out: string[] = [];
  const unitOf = new Map(settled.roles.map((r) => [r.name, r.unit ? pascalOf(r.unit) : "Unplaced"]));
  const units = new Set([...settled.units.map(pascalOf), ...(settled.roles.some((r) => !r.unit) || settled.steps.some((s) => !s.role) ? ["Unplaced"] : [])]);
  const unit = (s: SettledStep | undefined): string => (s?.role ? unitOf.get(s.role) ?? "Unplaced" : "Unplaced");
  out.push(`@namespace ${str(model.namespace)}`, `@version ${str(model.version)}`, `@owner ${str(model.owner)}`, "", `// ${oneLine(model.title)}`, "// Every step and rule names the clauses it was read from. Unplaced: no document says where a role belongs.", "");
  for (const u of units) out.push(`entity ${str(u)}`);
  out.push(`export entity "CaseRecord" {`, "    key case_id: string (min_length 1)", "}", "");
  for (const r of settled.roles) out.push(`role ${str(pascalOf(r.name))}`);
  for (const r of settled.roles) out.push(`role_binding ${str(pascalOf(r.name))} for ${str(unitOf.get(r.name)!)}`);
  out.push("");
  // Two steps may produce the same thing by name; the second is told apart by its step.
  const taken = new Set<string>(units), resource = new Map<string, string>();
  for (const s of settled.steps) { const base = pascalOf(s.result) || pascalOf(s.id); const name = taken.has(base) || settled.roles.some((r) => pascalOf(r.name) === base) ? pascalOf(`${s.id}-result`) : base; taken.add(name); resource.set(s.id, name); }
  for (const name of new Set(resource.values())) out.push(`resource ${str(name)}`);
  for (const s of settled.steps) {
    const before = settled.steps.find((o) => o.id === s.after[0]);
    out.push("", flowBlock(resource.get(s.id)!, unit(before ?? s), unit(s), stepLines(s)));
  }
  settled.rules.forEach((rule, n) => {
    const pair = rule.separates, id = snake(rule.id) + (settled.rules.findIndex((r) => r.id === rule.id) === n ? "" : `_${n}`);
    const tags = [...rule.sources.map((s) => `source:${s}`), `basis:${rule.basis}`, ...(pair ? [`separates:${pascalOf(pair[0])}|${pascalOf(pair[1])}`] : [])];
    if (!pair) { out.push("", `// Not enforceable as written: ${oneLine(rule.says)}`); return; }
    const [a, b] = [snake(pascalOf(pair[0])), snake(pascalOf(pair[1]))];
    out.push("", `policy ${id} per Constraint Prohibition priority 9`, `    @rationale ${str(rule.says)}`, `    @tags ${list(tags)}`, `    as: ${a}_ref != ${b}_ref`, "",
      `export entity "${pascalOf(id)}Check" {`, "    key check_id: string (min_length 1)", `    ${a}_ref: string (min_length 1)`, `    ${b}_ref: string (min_length 1)`, "}",
      ...["Input", "Output"].flatMap((end) => [`export record ${pascalOf(id)}${end} {`, "    check_id: string (min_length 1)", `    ${a}_ref: string (min_length 1)`, `    ${b}_ref: string (min_length 1)`, "}"]), "",
      `operation check_${id} {`, `    intent ${str(rule.says)}`, "    direction inbound", `    actor ${pascalOf(pair[0])}`, `    access policy_governed by ${id} at precondition fails with ${id}_refused`,
      `    input ${pascalOf(id)}Input`, `    output ${pascalOf(id)}Output`, `    state ${pascalOf(id)}Check`, `    effect creates ${pascalOf(id)}Check`, "    transaction single_aggregate",
      `    failure ${id}_invalid for input_validation "a name is missing"`, `    failure ${id}_refused for policy ${str(rule.says)}`, `    failure ${id}_conflict for idempotency_conflict, concurrency_conflict "already checked with other names"`,
      "    idempotency keyed_by check_id", "    concurrency unique_key check_id", "    evidence operation_trace", "    lifecycle synchronous_request_response", "}");
  });
  return `${out.join("\n")}\n`;
}

/** Where every statement of the model comes from, one row each. */
export function translationMap(model: SeaModel, clauses: ReadonlyMap<string, { readonly text: string; readonly line: number }>): readonly { readonly statement: string; readonly basis: string; readonly source: string; readonly words: string }[] {
  const row = (statement: string, basis: string, sources: readonly string[]) => (sources.length ? sources : [""]).map((source) => ({ statement, basis, source, words: clauses.get(source)?.text ?? (source.startsWith("RULING#") ? "Settled by a person" : "") }));
  return [...model.settled.steps.flatMap((s) => row(`step ${s.id}`, s.basis, s.sources)), ...model.settled.rules.flatMap((r) => row(`rule ${r.id}`, r.basis, r.sources))];
}
