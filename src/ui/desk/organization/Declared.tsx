/** @jsxImportSource react */
/** Everything the checked model says about the organization, by kind. Read from the model; none of it is observed. */
import type { ReactNode } from "react";
import type { Institution } from "../../../domain/organization/manifest.ts";
import { personName, readable } from "./words.ts";

type Entry = Readonly<Record<string, unknown>>;
const text = (value: unknown): string => (typeof value === "string" || typeof value === "number" ? String(value) : "");
const named = (e: Entry): string => readable(text(e.id));

export function Declared({ institution: i }: { readonly institution: Institution }): ReactNode {
  const kinds: readonly (readonly [string, string, readonly string[]])[] = [
    ["teams", "Teams", i.units.map((u) => `${u.name}: ${u.roles.map(personName).join(", ")}`)],
    ["roles", "Roles", i.roles.map((r) => personName(r.name))],
    ["actors", "Who holds a role", (i.actors ?? []).map((a) => `${text(a.id)}, ${personName(text(a.role))}`)],
    ["relations", "Relations", (i.relations ?? []).map((r) => `${readable(r.name)}: ${r.from} to ${r.to}`)],
    ["processes", "Processes", i.interactions.map((s) => `${readable(s.id)}, ${s.performed_by ? personName(s.performed_by) : "nobody"}`)],
    ["dependencies", "Dependencies", i.interactions.filter((s) => s.after.length > 0).map((s) => `${readable(s.id)} waits for ${s.after.map(readable).join(", ")}`)],
    ["authority", "Rules of authority", i.policies.map((p) => p.rationale ?? readable(p.name))],
    ["duties", "Standing duties", (i.duties ?? []).map((d) => `${named(d)}, ${personName(text(d.owner))}`)],
    ["commitments", "Commitments", (i.commitments ?? []).map((c) => (c.within_minutes ? `${readable(text(c.interaction))} within ${text(c.within_minutes)} minutes` : `${named(c)}: ${readable(text(c.interaction))}, ${personName(text(c.owner))}`))],
    ["resources", "Resources", i.resources?.map((r) => r.name) ?? []],
    ["capacities", "Capacities", (i.capacities ?? []).map((c) => `${named(c)}: ${text(c.amount)} of ${text(c.resource)}`)],
    ["evidence rules", "Evidence asked for", (i.evidence_rules ?? []).map((e) => `${readable(text(e.interaction))}: ${text(e.rule)}`)],
  ];
  return (
    <details className="org-declared">
      <summary>Everything the model declares</summary>
      {kinds.filter(([, , entries]) => entries.length > 0).map(([kind, title, entries]) => <section key={kind} data-kind={kind}><h3>{title}</h3><ul className="org-told">{entries.map((e, n) => <li key={n}>{e}</li>)}</ul></section>)}
    </details>
  );
}
