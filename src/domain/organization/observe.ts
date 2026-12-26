/**
 * What the records show, set beside what the organization declares. Nothing here changes the declared model. A step that
 * was not recorded is "not recorded", never "not done", and a clean record is never called compliance.
 */
import { groupBy } from "./clauses.ts";
import { holds, sameAs, type EventMap, type Facts, type Institution, type Interaction } from "./manifest.ts";

export interface ObservedEvent {
  readonly record_id: string; readonly case_id: string; readonly operation: string; readonly actor: string; readonly role: string | null;
  readonly at: string; readonly outcome: "done" | "failed" | "refused"; readonly evidence: string | null; readonly system: string;
}
export type FindingKind = "undocumented" | "not-recorded" | "out-of-order" | "other-role" | "both-sides" | "late" | "ignored" | "did-not-pass" | "sent-back" | "conflicting" | "unfinished" | "never-seen" | "cannot-tell" | "no-evidence";
export interface ObservedFinding {
  readonly kind: FindingKind; readonly about: string; readonly words: string;
  readonly cases: readonly string[]; readonly records: readonly string[];
  /** In how many cases this could have shown up. */
  readonly of: number;
  /** `departs`: differs from what is declared. `gap`: the records cannot answer. `pattern`: neither right nor wrong by itself. */
  readonly standing: "departs" | "gap" | "pattern";
}
export interface ObservedView {
  readonly evidence_class: "observed"; readonly world_ref: string; readonly systems: readonly string[]; readonly from: string | null; readonly to: string | null;
  readonly events: number; readonly cases: number; readonly people: number;
  readonly steps: readonly { readonly id: string; readonly seen: number; readonly expected: number; readonly median_minutes: number | null }[];
  readonly findings: readonly ObservedFinding[];
}
export interface ReadEvents { readonly events: readonly ObservedEvent[]; readonly facts: ReadonlyMap<string, Facts>; readonly refused: readonly { readonly line: number; readonly why: string }[] }

const splitCsv = (line: string): string[] => [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map((m) => (m[1] !== undefined ? m[1].replace(/""/g, '"') : m[2]!).trim());
/** A structured export: CSV with a header, or one JSON object on each line. `fact.<name>` columns describe the case. */
export function readEvents(text: string, system: string): ReadEvents {
  const lines = text.split(/\r?\n/), events: ObservedEvent[] = [], facts = new Map<string, Record<string, string | number | boolean>>(), refused: { line: number; why: string }[] = [];
  const json = lines.find((l) => l.trim())?.trim().startsWith("{") ?? false, header = json ? [] : splitCsv(lines[0] ?? "");
  lines.forEach((raw, n) => {
    if (!raw.trim() || (!json && n === 0)) return;
    const refuse = (why: string): void => void refused.push({ line: n + 1, why });
    let row: Record<string, unknown>;
    try { row = json ? (JSON.parse(raw) as Record<string, unknown>) : Object.fromEntries(splitCsv(raw).map((v, i) => [header[i] ?? `column ${i + 1}`, v])); } catch { return refuse("This line could not be read."); }
    if (typeof row !== "object" || row === null || Array.isArray(row)) return refuse("This line is not a record.");
    const get = (key: string): string => String(row[key] ?? "").trim(), missing = ["record_id", "case_id", "operation", "actor", "at"].filter((k) => !get(k));
    if (missing.length) return refuse(`This line has no ${missing.join(", no ")}.`);
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(get("at")) || Number.isNaN(Date.parse(get("at")))) return refuse("The time needs a date, a time and a time zone.");
    const outcome = get("outcome") || "done";
    if (outcome !== "done" && outcome !== "failed" && outcome !== "refused") return refuse(`“${outcome}” is not an outcome this can read.`);
    events.push({ record_id: get("record_id"), case_id: get("case_id"), operation: get("operation"), actor: get("actor"), role: get("role") || null, at: new Date(get("at")).toISOString(), outcome, evidence: get("evidence") || null, system });
    for (const [key, value] of Object.entries(row)) if (key.startsWith("fact.") && value !== "" && value !== null) facts.set(get("case_id"), { ...facts.get(get("case_id")), [key.slice(5)]: value as string });
  });
  return { events, facts, refused };
}

/** Records of several systems about the same cases. Where two systems say different things about a case, neither is believed. */
export function together(reads: readonly ReadEvents[]): Pick<ReadEvents, "events" | "facts"> {
  const facts = new Map<string, Record<string, Facts[string]>>(), disputed = new Set<string>();
  for (const read of reads) for (const [id, said] of read.facts) {
    const all = facts.get(id) ?? {};
    for (const [name, value] of Object.entries(said)) { if (name in all && sameAs(String(all[name])) !== sameAs(String(value))) disputed.add(JSON.stringify([id, name])); all[name] = value; }
    facts.set(id, all);
  }
  for (const key of disputed) { const [id, name] = JSON.parse(key) as [string, string]; delete facts.get(id)![name]; }
  return { events: reads.flatMap((r) => r.events), facts };
}

const simple = (name: string): string => name.replace(/[^A-Za-z0-9]/g, "").toLowerCase();
const many = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`;

export function observe(institution: Institution, map: EventMap, events: readonly ObservedEvent[], facts: ReadonlyMap<string, Facts>): ObservedView {
  if (map.world_ref !== institution.world_ref) throw new Error("The event map belongs to another version of this organization.");
  const known = new Map(institution.interactions.map((i) => [i.id, i])), findings: ObservedFinding[] = [];
  const acc = new Map<string, { kind: FindingKind; about: string; cases: Set<string>; records: Set<string>; standing: ObservedFinding["standing"]; detail: Set<string> }>();
  const hit = (kind: FindingKind, about: string, standing: ObservedFinding["standing"], caseId: string, records: readonly string[], detail = ""): void => {
    const key = `${kind} ${about}`, f = acc.get(key) ?? { kind, about, cases: new Set<string>(), records: new Set<string>(), standing, detail: new Set<string>() };
    f.cases.add(caseId); records.forEach((r) => f.records.add(r)); if (detail) f.detail.add(detail); acc.set(key, f);
  };
  // The same record twice is one record. The same name with other content is a conflict, and both stay.
  const byRecord = groupBy(events, (e) => `${e.system}\u0001${e.record_id}`), unique: ObservedEvent[] = [];
  for (const same of byRecord.values()) {
    const different = new Map(same.map((e) => [JSON.stringify(e), e]));
    unique.push(...different.values());
    if (different.size > 1) hit("conflicting", same[0]!.operation, "gap", same[0]!.case_id, [same[0]!.record_id]);
  }
  const cases = groupBy(unique, (e) => e.case_id), seen = new Map<string, { seen: number; expected: number; took: number[] }>(institution.interactions.map((i) => [i.id, { seen: 0, expected: 0, took: [] }]));
  const apart = institution.roles.flatMap((r) => r.independent_of.filter((o) => r.name < o).map((o) => [r.name, o] as const));
  // Every step that comes after a step, however many lie between: going on without it shows in any of them.
  const follows = new Map(institution.interactions.map((i) => [i.id, new Set<string>()]));
  for (let grew = true; grew; ) { grew = false; for (const i of institution.interactions) for (const a of i.after) for (const x of [i.id, ...follows.get(i.id)!]) if (follows.has(a) && !follows.get(a)!.has(x)) { follows.get(a)!.add(x); grew = true; } }
  for (const [caseId, all] of cases) {
    const mine = all.toSorted((a, b) => a.at.localeCompare(b.at) || a.record_id.localeCompare(b.record_id)), about = facts.get(caseId) ?? {};
    const done = groupBy(mine.filter((e) => e.outcome === "done"), (e) => e.operation), first = (id: string) => done.get(id)?.[0];
    // A step before that was not needed, or not recorded, hands over to the ones before it: the time still runs from there.
    const recorded = (step: Interaction, met = new Set<string>()): Set<ObservedEvent> => new Set(step.after.flatMap((a) => { if (met.has(a)) return []; met.add(a); const e = first(a), from = known.get(a); return e ? [e] : from ? [...recorded(from, met)] : []; }));
    const closed = institution.interactions.some((i) => i.kind === "settlement" && done.has(i.id));
    for (const e of mine) {
      const step = known.get(e.operation);
      if (!step) { hit("undocumented", e.operation, "departs", caseId, [e.record_id], e.role ?? e.actor); continue; }
      if (e.role && step.performed_by && simple(e.role) !== simple(step.performed_by)) hit("other-role", e.operation, "departs", caseId, [e.record_id], e.role);
      if (e.outcome === "done" && step.evidence && !e.evidence) hit("no-evidence", e.operation, "gap", caseId, [e.record_id]);
    }
    for (const step of institution.interactions) {
      const applies = holds(step.when, about), s = seen.get(step.id)!, mineOnce = first(step.id), tried = mine.filter((e) => e.operation === step.id);
      // The failures no later success has answered.
      const turnedDown = tried.slice(tried.findLastIndex((e) => e.outcome === "done") + 1).map((e) => e.record_id);
      if (applies === "unknown") { hit("cannot-tell", step.id, "gap", caseId, mineOnce ? [mineOnce.record_id] : []); }
      if (applies === true) s.expected++;
      if (mineOnce || turnedDown.length) s.seen++;
      const later = institution.interactions.filter((i) => follows.get(step.id)!.has(i.id) && done.has(i.id));
      const wentOn = later.length > 0 || closed;
      if (turnedDown.length) hit(wentOn ? "ignored" : "did-not-pass", step.id, wentOn ? "departs" : "pattern", caseId, [...turnedDown, ...later.map((l) => first(l.id)!.record_id)]);
      else if (applies === true && !mineOnce && wentOn) hit("not-recorded", step.id, "departs", caseId, later.map((l) => first(l.id)!.record_id));
      if (!mineOnce) continue;
      const before = [...recorded(step)], early = before.filter((b) => b.at > mineOnce.at);
      if (early.length) hit("out-of-order", step.id, "departs", caseId, [mineOnce.record_id, ...early.map((e) => e.record_id)], early.map((e) => e.operation).join(", "));
      const from = before.filter((b) => b.at <= mineOnce.at).map((b) => Date.parse(b.at));
      if (from.length) {
        const took = (Date.parse(mineOnce.at) - Math.max(...from)) / 60_000;
        s.took.push(took);
        if (step.within_minutes !== null && took > step.within_minutes) hit("late", step.id, "departs", caseId, [mineOnce.record_id]);
      }
      if ((done.get(step.id)?.length ?? 0) > 1) hit("sent-back", step.id, "pattern", caseId, done.get(step.id)!.map((e) => e.record_id));
    }
    for (const [a, b] of apart) {
      const by = (role: string) => institution.interactions.filter((i) => i.performed_by === role).flatMap((i) => done.get(i.id) ?? []);
      for (const x of by(a)) for (const y of by(b)) if (x.actor === y.actor) hit("both-sides", `${a} and ${b}`, "departs", caseId, [x.record_id, y.record_id], x.actor);
    }
    if (!closed && institution.interactions.some((i) => i.kind === "settlement")) hit("unfinished", "case", "gap", caseId, []);
  }
  const WORDS: Record<FindingKind, (about: string, n: number, detail: string) => string> = {
    undocumented: (a, n, d) => `“${a}” happens in ${many(n, "case")}, done by ${d}. No document mentions it.`, "not-recorded": (a, n) => `${a} was not recorded in ${many(n, "case")} that went on without it.`,
    "out-of-order": (a, n, d) => `${a} came before ${d} in ${many(n, "case")}.`, "other-role": (a, n, d) => `${a} was done by ${d} in ${many(n, "case")}, not by ${known.get(a)?.performed_by}.`,
    "both-sides": (a, n, d) => `${d} acted as both ${a} in ${many(n, "case")}. The two must stay apart.`, late: (a, n) => `${a} took longer than allowed in ${many(n, "case")}.`,
    ignored: (a, n) => `${a} did not pass in ${many(n, "case")} that went on anyway.`, "did-not-pass": (a, n) => `${a} did not pass in ${many(n, "case")}. ${n === 1 ? "It has" : "They have"} not gone on.`,
    "sent-back": (a, n) => `${a} was done more than once in ${many(n, "case")}.`, conflicting: (a, n) => `Records about ${a} contradict each other in ${many(n, "case")}. Both are kept.`,
    unfinished: (_a, n) => `${many(n, "case has", "cases have")} no recorded end, so nothing is said about how ${n === 1 ? "it" : "they"} went.`, "never-seen": (a) => `${a} is declared, but no record shows it. That may mean it is not done, or not recorded.`,
    "cannot-tell": (a, n) => `Whether ${a} was needed cannot be told in ${many(n, "case")}: nothing certain is recorded about “${known.get(a)?.when}”.`, "no-evidence": (a, n) => `${a} asks for proof (${known.get(a)?.evidence}). ${many(n, "case has", "cases have")} none on record.`,
  };
  for (const f of acc.values()) findings.push({ kind: f.kind, about: f.about, standing: f.standing, cases: [...f.cases], records: [...f.records], of: cases.size, words: WORDS[f.kind](f.about, f.cases.size, [...f.detail].join(", ")) });
  for (const [id, s] of seen) if (s.seen === 0 && cases.size > 0 && !acc.has(`not-recorded ${id}`)) findings.push({ kind: "never-seen", about: id, standing: "gap", cases: [], records: [], of: s.expected, words: WORDS["never-seen"](id, 0, "") });
  const rank = { departs: 0, pattern: 1, gap: 2 }, times = unique.map((e) => e.at).sort();
  return {
    evidence_class: "observed", world_ref: institution.world_ref, systems: [...new Set(events.map((e) => e.system))], from: times[0] ?? null, to: times.at(-1) ?? null,
    events: unique.length, cases: cases.size, people: new Set(unique.map((e) => e.actor)).size,
    steps: [...seen].map(([id, s]) => { const t = s.took.toSorted((a, b) => a - b); return { id, seen: s.seen, expected: s.expected, median_minutes: t.length ? (t[(t.length - 1) >> 1]! + t[t.length >> 1]!) / 2 : null }; }),
    findings: findings.sort((a, b) => rank[a.standing] - rank[b.standing] || b.cases.length - a.cases.length || a.about.localeCompare(b.about)),
  };
}

/** The same events in the shared wire form. An operation the model does not declare has no meaning to cite, so it is left out and counted. */
export function envelopesOf(map: EventMap, events: readonly ObservedEvent[]): { readonly envelopes: readonly Record<string, unknown>[]; readonly without_meaning: number } {
  const rows = new Map(map.operations.map((o) => [o.operation, o])), known = events.filter((e) => rows.has(e.operation));
  const envelopes = known.map((e, n) => {
    const row = rows.get(e.operation)!, id = `ie:${e.case_id}:${e.record_id}`;
    return {
      envelope_id: `env-${id}`, cep_version: "1.0.0", envelope_version: "1.0", envelope_kind: "execution_trace", created_at: e.at, created_by: "horizon-observed-import",
      scope: { evaluation_context: "godspeed-execution_trace", world_ref: map.world_ref },
      boundary_record: { scope: "imported operational record", included_sections: ["observations", "transformations"], excluded_sections: [], known_omissions: ["emitter.signature (imported record)"], unknowns: [], redactions: [], compression_notes: [], out_of_scope_entities: [], classification: "internal", limitations: [`semantic_ref from the event map; sources ${row.source.join(", ") || "none"}`] },
      completeness_status: "partial", omission_status: "marked", provenance_refs: [`prov-${id}`], validation_status: "valid", lineage_refs: [`${e.system}:${e.record_id}`],
      provenance: [{ provenance_id: `prov-${id}`, source_system_refs: [e.system], producer_refs: ["horizon"], production_method: "derived_from_source_record", created_at: e.at }],
      transformations: [{ transformation_id: `tr-${id}`, transformation_type: "capability_invocation" }], observations: [{ observation_id: `obs-${id}`, method: "source-record-resolution" }],
      extensions: {
        "cep.profile": { profile_id: "godspeed.execution_trace", profile_version: "1.0.0" },
        "godspeed.execution_trace": { operation_id: e.operation, authority_decision_ref: "not_required", correlation_id: e.case_id },
        "godspeed.interaction_event": {
          world_ref: map.world_ref, semantic_ref: row.semantic_ref, declaration_key: row.declaration_key, actor: { principal: e.actor, role: e.role ?? "unknown" }, operation: e.operation, resource: `cases/${e.case_id}`,
          context: { case_id: e.case_id, plan_item_id: e.operation }, correlation: { case_id: e.case_id }, authority: { decision_id: "not_required" }, outcome: { status: { done: "succeeded", failed: "failed", refused: "denied" }[e.outcome] },
          source: { system: e.system, record_id: e.record_id, sequence: n + 1, recorded_at: e.at }, executor_provenance: "live", kind: "exploratory",
        },
      },
    };
  });
  return { envelopes, without_meaning: events.length - known.length };
}
