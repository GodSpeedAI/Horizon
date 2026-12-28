/**
 * One organization, read the same way by DomainForge, SEA-Forge, Horizon and Workbench. The fixture is DomainForge's
 * `fixtures/institution/conformance`, byte for byte; change it there and copy it with `scripts/institution_conformance.py`.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { holds, type EventMap, type Facts, type Institution } from "../src/domain/organization/manifest.ts";
import { envelopesOf, observe, readEvents } from "../src/domain/organization/observe.ts";

const PIN = "da12b9934240467a7b288f2fe26530e4c030b6c985494b180ad2a35368a82b8a"; // The same value stands in every repository's test.
const file = (name: string): string => readFileSync(join(import.meta.dir, "fixtures/institution-conformance", name), "utf8");
const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
interface Readings {
  readonly world: { readonly namespace: string; readonly world_ref: string };
  readonly steps: readonly { readonly id: string; readonly role: string; readonly waits_for: readonly string[]; readonly checks: string | null; readonly when: string | null }[];
  readonly kept_apart: readonly (readonly [string, string])[];
  readonly conditions: readonly { readonly when: string; readonly facts: Facts; readonly applies: boolean | "unknown" }[];
  readonly unreadable_conditions: readonly string[];
  readonly cases: readonly { readonly facts: Facts; readonly applies: readonly string[]; readonly does_not_apply: readonly string[]; readonly cannot_tell: readonly string[] }[];
  readonly records: readonly { readonly operation: string; readonly semantic_ref: string; readonly declaration_key: string }[];
  readonly actors: readonly { readonly id: string; readonly role: string; readonly unit: string; readonly substrate: string }[];
  readonly relations: readonly { readonly name: string; readonly from: string; readonly to: string; readonly kind: string; readonly via: string | null }[];
  readonly resources: readonly string[];
  readonly capacities: readonly { readonly id: string; readonly resource: string; readonly holder: string; readonly amount: number }[];
  readonly duties: readonly { readonly id: string; readonly unit: string; readonly owner: string; readonly serves: string; readonly watch: string }[];
  readonly commitments: readonly string[];
  readonly evidence_rules: readonly string[];
}
const readings = JSON.parse(file("readings.json")) as Readings, institution = JSON.parse(file("institution.json")) as Institution, map = JSON.parse(file("event-map.json")) as EventMap;
/** One case in which every step was recorded in order, by a different person for each role unless `who` says otherwise. */
const recorded = (who: Record<string, string> = {}, facts: Facts = { risk: "high", weight: 80 }) =>
  readEvents(["record_id,case_id,operation,actor,role,at,outcome," + Object.keys(facts).map((f) => `fact.${f}`).join(","), ...readings.steps.map((s, n) => [`r-${n}`, "case-1", s.id, who[s.role] ?? `holder of ${s.role}`, s.role, `2026-12-01T00:0${n}:00Z`, "done", ...Object.values(facts)].join(","))].join("\n"), "test");

describe("the shared organization, as Horizon reads it", () => {
  test("the copy is the pinned one", () => {
    const sums = file("SHA256SUMS");
    expect(sha(sums)).toBe(PIN);
    for (const line of sums.trim().split("\n")) { const [digest, name] = line.split("  "); if (name === "organization.sea") continue; /* The text stays in DomainForge. */ expect([name, sha(file(name!))]).toEqual([name, digest!]); }
  });
  test("a condition means the same here as everywhere", () => {
    for (const c of readings.conditions) expect([c.when, c.facts, holds(c.when, c.facts)]).toEqual([c.when, c.facts, c.applies]);
    for (const text of readings.unreadable_conditions) expect([text, holds(text, { risk: "high", weight: 60 })]).toEqual([text, "unknown"]);
  });
  test("the same steps apply to the same case", () => {
    for (const c of readings.cases) {
      const by = (answer: boolean | "unknown") => institution.interactions.filter((i) => holds(i.when, c.facts) === answer).map((i) => i.id).sort();
      expect([by(true), by(false), by("unknown")]).toEqual([[...c.applies].sort(), [...c.does_not_apply].sort(), [...c.cannot_tell].sort()]);
    }
  });
  test("a clean case shows no departure; one person in two separated roles always does", () => {
    const departs = (who: Record<string, string>) => { const { events, facts } = recorded(who); return observe(institution, map, events, facts).findings.filter((f) => f.standing === "departs").map((f) => f.kind); };
    expect(departs({})).toEqual([]);
    for (const [one, other] of readings.kept_apart) expect(departs({ [one]: "Sam", [other]: "Sam" })).toContain("both-sides");
  });
  test("a check that refused the work is never called unrecorded, and going on anyway is a departure", () => {
    const { events, facts } = recorded(), refused = events.map((e) => (e.operation === "check" ? { ...e, outcome: "failed" as const } : e)), kinds = (list: typeof events) => observe(institution, map, list, facts).findings.filter((f) => f.about === "check").map((f) => [f.kind, f.standing]);
    expect(kinds(refused)).toEqual([["ignored", "departs"]]);
    expect(kinds(refused.filter((e) => ["receive", "make", "check"].includes(e.operation)))).toEqual([["did-not-pass", "pattern"]]);
  });
  test("a missing step shows even when the next one is missing too", () => {
    const { events, facts } = recorded(), found = observe(institution, map, events.filter((e) => e.operation === "receive" || e.operation === "close"), facts).findings.filter((f) => f.kind === "not-recorded").map((f) => f.about);
    expect(found).toEqual(expect.arrayContaining(["make", "check"]));
  });
  test("a map of another version is refused", () => {
    expect(() => observe(institution, { ...map, world_ref: "world:conformance-organization@sha256:" + "0".repeat(64) }, recorded().events, new Map())).toThrow(/another version/);
  });
  test("a record is sent on under the declared step's own reference", () => {
    const { events } = recorded(), { envelopes: sent, without_meaning } = envelopesOf(map, events), text = JSON.stringify(sent);
    expect(sent).toHaveLength(readings.steps.length); expect(without_meaning).toBe(0);
    for (const r of readings.records) { expect(text).toContain(r.semantic_ref); expect(text).toContain(r.declaration_key); }
    expect(text).toContain(readings.world.world_ref);
    // RealityTrace refuses any other word for how a step ended.
    const ended = envelopesOf(map, recorded().events.map((e, n) => ({ ...e, outcome: (["done", "failed", "refused"] as const)[n % 3]! }))).envelopes;
    expect([...new Set([...JSON.stringify(ended).matchAll(/"outcome":\{"status":"(\w+)"/g)].map((m) => m[1]!))].sort()).toEqual(["denied", "failed", "succeeded"]);
  });
  test("all 12 TWIN-1 projected kinds and relation via references match readings.json", () => {
    expect((institution.actors ?? []).map((a) => ({ id: a.id, role: a.role, unit: a.unit, substrate: a.substrate }))).toEqual([...readings.actors]);
    expect((institution.relations ?? []).map((r) => ({ name: r.name, from: r.from, to: r.to, kind: r.kind, via: r.via }))).toEqual([...readings.relations]);
    expect((institution.resources ?? []).map((r) => r.name)).toEqual([...readings.resources]);
    expect((institution.capacities ?? []).map((c) => ({ id: c.id, resource: c.resource, holder: c.holder, amount: c.amount }))).toEqual([...readings.capacities]);
    expect((institution.duties ?? []).map((d) => ({ id: d.id, unit: d.unit, owner: d.owner, serves: d.serves, watch: d.watch }))).toEqual([...readings.duties]);
    expect((institution.commitments ?? []).map((c) => c.id)).toEqual([...readings.commitments]);
    expect((institution.evidence_rules ?? []).map((e) => e.interaction)).toEqual([...readings.evidence_rules]);
    expect(institution.relations?.find((r) => r.name === "PieceReview")?.via).toBe("Piece");
  });
});
