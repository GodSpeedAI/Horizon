/** @jsxImportSource react */
/**
 * Integration and deterministic verification for CONF-7, TWIN-1, TWIN-3, and TWIN-4 in Horizon (#328, #322).
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { domainforgeCompiler } from "../src/adapters/domainforge-cli.ts";
import type { Access } from "../src/adapters/workshop.ts";
import { assertNotPromotedToObserved, askWhatIf, decisionsMade, readOverview } from "../src/capabilities/organization-overview.ts";
import { whatIf } from "../src/capabilities/organization-what-if.ts";
import type { AttentionItem, Duty, Resource } from "../src/capabilities/organization-work.ts";
import { changeOrganization, type OrganizationPorts } from "../src/capabilities/organization.ts";
import { IfShown } from "../src/ui/desk/organization/WhatIf.tsx";
import { Ties } from "../src/ui/desk/organization/Overview.tsx";
import type { OverviewView } from "../src/capabilities/organization-overview.ts";
import { createSqliteStore } from "./support/organization-store.ts";

const DOMAINFORGE = process.env.HORIZON_DOMAINFORGE_BIN || "domainforge";
const SEA_TEXT = `@namespace "horizon-twin-check"
@version "1.0.0"
@owner "test"

entity "Front"
entity "Floor"
entity "Actor"

role "Clerk"
role "Worker"
role_binding "Clerk" for "Front"
role_binding "Worker" for "Floor"

resource "Order"
resource "Piece"

flow "Order"
    @interaction "receive"
    @performed_by "Clerk"
    @kind "intake"
    @evidence "Order received"
    @basis "declared"
    @source ["DOC#1"]
    from "Front" to "Floor"
    quantity 1

Relation "PieceReview"
    subject: "Clerk"
    predicate: "checked_by"
    object: "Worker"
    via: flow "Piece"

instance clerk_front of "Actor" {
    role: "Clerk",
    unit: "Front",
    substrate: "person"
}
`;
const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
const hasDomainForge = (() => {
  try {
    return Bun.spawnSync([DOMAINFORGE, "--version"]).exitCode === 0;
  } catch {
    return false;
  }
})();

const baseTerms: Duty["terms"] = {
  title: "Alpha duty",
  direction: "Do alpha work.",
  serves: { kind: "policy", name: "alpha_purpose" },
  owner: "Owner",
  watches: [{ kind: "calendar", recurrence: { kind: "daily", time: "09:00", timezone: "UTC" } }],
  doneWhen: ["done"],
  facts: {},
  workspaceId: "w",
  startNow: false,
  limits: { open: 1, perDay: 4, tokens: 100_000 },
  failuresBeforePause: 2,
  claims: [{ resource: "press", amount: 2 }],
  priority: 0,
  expiresAt: "2027-06-01T00:00:00Z",
};

const duty = (over: Omit<Partial<Duty>, "terms"> & { terms?: Partial<Duty["terms"]> }): Duty => ({
  mandateId: "m-alpha",
  institutionId: "i-alpha",
  institution: "Team Alpha",
  worldRef: "world:alpha@sha256:1",
  by: "mara",
  at: "2026-12-01T00:00:00Z",
  status: "active",
  state: "dormant",
  paused: null,
  wait: null,
  next: null,
  expiresAt: "2027-06-01T00:00:00Z",
  used: 0,
  allowed: 100_000,
  settled: 0,
  stopped: 0,
  waiting: 0,
  episodes: [],
  overlaps: [],
  digest: null,
  ...over,
  terms: { ...baseTerms, ...(over.terms ?? {}) },
});

function makeWorld(worldRef: string, opts: { duties: readonly Duty[]; resources: readonly Resource[]; items?: readonly AttentionItem[] }) {
  const dir = mkdtempSync(join(tmpdir(), "hz-twin-"));
  const store = createSqliteStore(join(dir, "org.db"));
  const writes: string[] = [];
  const ports: OrganizationPorts = {
    store: store.store,
    who: { tenant: "plant", operator: "mara" },
    now: () => new Date("2026-12-26T12:00:00Z"),
    compiler: {
      compile: async (_sea, ns) => ({
        state: "compiled",
        institution: {
          schema_version: "domainforge-institution/v1",
          status: "proposed",
          namespace: ns,
          world_ref: worldRef,
          units: [],
          roles: [{ name: "Owner", semantic_ref: "r::Owner", units: [], performs: [], reviews: [], independent_of: [], may_be: [] }],
          interactions: [{ id: "step-a", semantic_ref: "r::a", declaration_key: "concept:a", resource: "a", from: "A", to: "A", performed_by: "Owner", kind: "work", after: [], reviews: null, when: null, requires_person: false, within_minutes: null, evidence: null, basis: "declared", source: [] }],
          policies: [],
          measures: [],
          gaps: [],
        },
        event_map: { schema_version: "domainforge-event-map/v1", namespace: ns, world_ref: worldRef, operations: [], concepts: [] },
      }),
    },
    confirm: async () => null,
  };
  const access = {
    kind: "ready" as const,
    client: {
      invoke: async (capability: string, input: Record<string, unknown>) => {
        if (capability === "institution.list") {
          return {
            institutions: [
              { institutionId: "i-alpha", title: "Team Alpha", worldRef, status: "active", cases: 1 },
              { institutionId: "i-beta", title: "Team Beta", worldRef, status: "active", cases: 1 },
            ],
          };
        }
        if (capability === "mandate.list") return { mandates: opts.duties, resources: opts.resources };
        if (capability === "institution.attention") return { items: opts.items ?? [] };
        if (capability === "change.list") return { changes: [] };
        if (capability === "institution.read") {
          return {
            institution: { institutionId: input.institutionId, title: input.institutionId === "i-alpha" ? "Team Alpha" : "Team Beta", status: "active", worldRef, revision: 1, digest: "d", revisions: [] },
            plan: { blockers: [], canActivate: true },
            cases: [
              {
                caseId: `case-${input.institutionId}`,
                revision: 1,
                status: "done",
                reason: "",
                facts: { risk: "high" },
                text: "Observed work",
                openedAt: "2026-12-20T00:00:00Z",
                ready: true,
                steps: [{ interaction: "sign", role: "Owner", participant: "mara", substrate: "person", status: "done", startedAt: "2026-12-20T00:00:00Z", endedAt: "2026-12-20T01:00:00Z", assignmentId: null, output: "ok", verdict: "holds", tokens: 10, note: "approved", answers: [] }],
              },
            ],
          };
        }
        writes.push(capability);
        throw new Error(`unexpected write ${capability}`);
      },
    },
  } as unknown as Access;

  const setup = async () => {
    const o = await changeOrganization(ports, {
      op: "create",
      title: "Two Teams",
      namespace: "two-teams",
      origin: "designed",
      synthetic: true,
      documents: [{ id: "charter", title: "Charter", text: "Owner performs step-a." }],
    });
    await changeOrganization(ports, { op: "approve", id: o.id, expected_rev: o.rev, world_ref: worldRef });
  };

  return { ports, access, writes, setup, clean: () => rmSync(dir, { recursive: true, force: true }) };
}

describe("CONF-7: two distinct teams what-if consequences and hypothetical labeling", () => {
  test("whatIf across two distinct teams reports per-team hypothetical consequences for both directions", () => {
    const alpha = duty({
      mandateId: "m-alpha",
      institutionId: "i-alpha",
      institution: "Team Alpha",
      terms: { title: "Press alpha", claims: [{ resource: "press", amount: 2 }], effects: [{ subject: "temperature", change: "raise" }] },
      episodes: [
        { caseId: "a-1", why: "run", at: "2026-12-20T09:00:00Z", status: "settled" },
        { caseId: "a-2", why: "run", at: "2026-12-22T09:00:00Z", status: "settled" },
      ],
    });
    const beta = duty({
      mandateId: "m-beta",
      institutionId: "i-beta",
      institution: "Team Beta",
      terms: { title: "Press beta", claims: [{ resource: "press", amount: 2 }], relies: [{ subject: "temperature", expects: "steady" }] },
      episodes: [
        { caseId: "b-1", why: "run", at: "2026-12-20T09:00:00Z", status: "settled" },
        { caseId: "b-2", why: "run", at: "2026-12-23T09:00:00Z", status: "settled" },
      ],
    });

    const scarce: Resource[] = [{ resource: "press", amount: 3, why: "one press", used: 0 }];
    const ample: Resource[] = [{ resource: "press", amount: 5, why: "two presses", used: 0 }];

    const alphaFirst = whatIf(alpha, { kind: "first", over: "m-beta" }, [alpha, beta], scarce)!;
    expect(alphaFirst.standing).toBe("hypothetical");
    expect(alphaFirst.teamConsequences).toHaveLength(2);
    expect(alphaFirst.teamConsequences![0]).toMatchObject({ institutionId: "i-alpha", team: "Team Alpha", standing: "hypothetical", waits: false });
    expect(alphaFirst.teamConsequences![1]).toMatchObject({ institutionId: "i-beta", team: "Team Beta", standing: "hypothetical", waits: true });

    const betaFirst = whatIf(beta, { kind: "first", over: "m-alpha" }, [alpha, beta], ample)!;
    expect(betaFirst.standing).toBe("hypothetical");
    expect(betaFirst.teamConsequences).toMatchObject([
      { institutionId: "i-beta", team: "Team Beta", standing: "hypothetical", waits: false },
      { institutionId: "i-alpha", team: "Team Alpha", standing: "hypothetical", waits: false },
    ]);

    const alphaAmple = whatIf(alpha, { kind: "first", over: "m-beta" }, [alpha, beta], ample)!;
    expect(alphaAmple.teamConsequences![1]!.summary).toContain("effect/reliance conflict");
    expect(alphaAmple.lines.some((l) => l.words.includes("effect/reliance conflict"))).toBe(true);
    expect(renderToStaticMarkup(<IfShown found={alphaAmple} />)).toContain("effect/reliance conflict");

    // Missing resource capacity must preserve unknown wait outcome (null), not report no wait.
    const alphaUnknown = whatIf(alpha, { kind: "first", over: "m-beta" }, [alpha, beta], [])!;
    expect(alphaUnknown.teamConsequences![1]!.waits).toBeNull();
    expect(alphaUnknown.teamConsequences![1]!.summary).toContain("cannot be determined");
    expect(alphaUnknown.lines.some((l) => l.words.includes("effect/reliance conflict"))).toBe(true);

    // Matching set/expects value and keep effect must not report a conflict; mismatched set/set values must.
    const setOnline = duty({
      mandateId: "m-s1",
      institutionId: "i-alpha",
      institution: "Team Alpha",
      terms: { title: "Set online", claims: [{ resource: "press", amount: 1 }], effects: [{ subject: "mode", change: "set", value: "online" }] },
    });
    const expectsOnline = duty({
      mandateId: "m-s2",
      institutionId: "i-beta",
      institution: "Team Beta",
      terms: { title: "Expect online", claims: [{ resource: "press", amount: 1 }], relies: [{ subject: "mode", expects: "online" }] },
    });
    const setOffline = duty({
      mandateId: "m-s3",
      institutionId: "i-beta",
      institution: "Team Beta",
      terms: { title: "Set offline", claims: [{ resource: "press", amount: 1 }], effects: [{ subject: "mode", change: "set", value: "offline" }] },
    });
    const keepMode = duty({
      mandateId: "m-s4",
      institutionId: "i-alpha",
      institution: "Team Alpha",
      terms: { title: "Keep mode", claims: [{ resource: "press", amount: 1 }], effects: [{ subject: "mode", change: "keep" }] },
    });
    expect(whatIf(setOnline, { kind: "first", over: "m-s2" }, [setOnline, expectsOnline], ample)!.teamConsequences![1]!.summary).not.toContain("conflict");
    expect(whatIf(keepMode, { kind: "first", over: "m-s2" }, [keepMode, expectsOnline], ample)!.teamConsequences![1]!.summary).not.toContain("conflict");
    expect(whatIf(setOnline, { kind: "first", over: "m-s3" }, [setOnline, setOffline], ample)!.teamConsequences![1]!.summary).toContain("effect/reliance conflict");

    const html = renderToStaticMarkup(<IfShown found={alphaFirst} />);
    expect(html).toContain("data-hypothetical");
    expect(html).toContain('data-standing="hypothetical"');
    expect(html).toContain("Not real. Nothing was changed.");

    // TWIN-3: rendered relationship ties must always carry explicit standing.
    const overview: OverviewView = {
      connected: true,
      words: "",
      changes: [],
      teams: [
        { id: "t-a", institution: "i-a", institutions: ["i-a"], title: "Alpha", about: "", synthetic: false, standing: "declared", state: "working", needs: 0, duties: [], cases: 0 },
        { id: "t-b", institution: "i-b", institutions: ["i-b"], title: "Beta", about: "", synthetic: false, standing: "declared", state: "working", needs: 0, duties: [], cases: 0 },
      ],
      ties: [
        { kind: "shares", standing: "declared", from: "i-a", duty: "d-a", dutyTitle: "Duty A", to: "i-b", toDuty: "d-b", what: "press", tight: true },
        { kind: "waits-for", standing: "observed", from: "i-a", duty: "d-a", dutyTitle: "Duty A", to: "i-b", toDuty: null, what: "done", tight: false },
      ],
      tiesInAll: 2,
      clashes: [],
    };
    const tiesHtml = renderToStaticMarkup(<Ties view={overview} toNeeds={() => {}} />);
    const tieRows = tiesHtml.match(/<li\b[^>]*>[\s\S]*?<\/li>/g) ?? [];
    const declaredRow = tieRows.find((r) => r.includes("press"));
    const observedRow = tieRows.find((r) => r.includes("done"));
    expect(declaredRow).toBeDefined();
    expect(declaredRow).toContain('data-standing="declared"');
    expect(declaredRow).toContain("(said by a team, not seen)");
    expect(observedRow).toBeDefined();
    expect(observedRow).toContain('data-standing="observed"');
    expect(observedRow).toContain("(observed)");
  });
});

describe("TWIN-1: real .sea source text projection and invalid model refusal", () => {
  test.skipIf(!hasDomainForge)("domainforgeCompiler matches DomainForge CLI world_ref and refuses invalid .sea", async () => {
    const compiler = domainforgeCompiler(DOMAINFORGE);
    const compiled = await compiler.compile(SEA_TEXT, "horizon-twin-check");
    expect(compiled.state).toBe("compiled");
    if (compiled.state !== "compiled") return;

    const dir = mkdtempSync(join(tmpdir(), "hz-df-cli-"));
    try {
      const seaPath = join(dir, "organization.sea");
      await Bun.write(seaPath, SEA_TEXT);
      const outDir = join(dir, "out");
      const res = Bun.spawnSync([DOMAINFORGE, "project", "--format", "institution", "--world-name", "horizon-twin-check", seaPath, outDir]);
      expect(res.exitCode).toBe(0);
      const cliInstitution = JSON.parse(readFileSync(join(outDir, "institution.json"), "utf8")) as { readonly world_ref: string };
      expect(compiled.institution.world_ref).toBe(cliInstitution.world_ref);
      expect(sha(JSON.stringify(compiled.institution))).toBe(sha(JSON.stringify(cliInstitution)));
      expect(compiled.institution.relations?.find((r) => r.name === "PieceReview")?.via).toBe("Piece");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    const bad = await compiler.compile('@namespace "broken"\nentity "Broken" {\n not valid !!\n', "broken");
    expect(bad.state).toBe("refused");
  });
});

describe("TWIN-3 & TWIN-4: mandatory standing across all views, non-promotion, and differing-history simulations", () => {
  test("all four standings are mandatory and non-null, inferred/hypothetical cannot be promoted, and askWhatIf reflects differing observed histories with zero mutations", async () => {
    const worldRef = "world:twin-horizon@sha256:abc";
    const emptyAlpha = duty({ mandateId: "m-alpha", institutionId: "i-alpha", institution: "Team Alpha", worldRef, episodes: [], used: 0 });
    const beta = duty({ mandateId: "m-beta", institutionId: "i-beta", institution: "Team Beta", worldRef, episodes: [], used: 0 });
    const legacyClash: AttentionItem = {
      id: "conflict:1",
      kind: "conflict",
      at: "2026-12-26T00:00:00Z",
      title: "Shared press",
      asks: "Who goes first?",
      because: "Both need press",
      institutionId: "i-alpha",
      institution: "Team Alpha",
      worldRef,
      mandateId: "m-alpha",
      caseId: null,
      step: null,
      choices: [{ id: "first", label: "Alpha first", then: "Beta waits" }],
      recommend: null,
      evidence: [],
      digest: "d-1",
    };

    const w1 = makeWorld(worldRef, { duties: [emptyAlpha, beta], resources: [{ resource: "press", amount: 3, why: "", used: 0 }], items: [legacyClash] });
    const busyAlpha = duty({
      mandateId: "m-alpha",
      institutionId: "i-alpha",
      institution: "Team Alpha",
      worldRef,
      used: 5_000,
      episodes: [
        { caseId: "e1", why: "run", at: "2026-12-20T09:00:00Z", status: "settled" },
        { caseId: "e2", why: "run", at: "2026-12-21T09:00:00Z", status: "settled" },
      ],
    });
    const w2 = makeWorld(worldRef, { duties: [busyAlpha, beta], resources: [{ resource: "press", amount: 3, why: "", used: 2 }], items: [legacyClash] });

    try {
      await w1.setup();
      await w2.setup();

      const ov1 = await readOverview(w1.ports, w1.access);
      expect(ov1.teams.every((t) => t.standing === "observed" || t.standing === "declared")).toBe(true);
      expect(ov1.ties.every((t) => t.standing === "declared")).toBe(true);
      expect(ov1.clashes[0]!.standing).toBe("inferred");

      const ov2 = await readOverview(w2.ports, w2.access);
      expect(ov2.teams.flatMap((t) => t.duties).find((d) => d.id === "m-alpha")?.standing).toBe("observed");
      expect(ov2.teams.flatMap((t) => t.duties).find((d) => d.id === "m-alpha")?.last?.standing).toBe("observed");

      const dec = await decisionsMade(w2.ports, w2.access);
      expect(dec.decisions.length).toBeGreaterThan(0);
      expect(dec.decisions.every((d) => d.standing === "observed")).toBe(true);

      const sim1 = (await askWhatIf(w1.ports, w1.access, { op: "what_if", duty: "m-alpha", change: { kind: "pause" } })).if;
      const sim2 = (await askWhatIf(w2.ports, w2.access, { op: "what_if", duty: "m-alpha", change: { kind: "pause" } })).if;
      expect(sim1.standing).toBe("hypothetical");
      expect(sim2.standing).toBe("hypothetical");
      expect(JSON.stringify(sim1)).not.toBe(JSON.stringify(sim2));
      expect(sim1.unknown.join(" ")).toContain("has not run long enough");
      expect(sim2.lines.some((l) => l.basis === "guess")).toBe(true);

      expect(w1.writes).toEqual([]);
      expect(w2.writes).toEqual([]);

      expect(() => assertNotPromotedToObserved("hypothetical", "observed")).toThrow(/Cannot promote hypothetical/);
      expect(() => assertNotPromotedToObserved("inferred", "settled")).toThrow(/Cannot promote inferred/);
      expect(() => assertNotPromotedToObserved("declared", "observed")).not.toThrow();
    } finally {
      w1.clean();
      w2.clean();
    }
  });
});
