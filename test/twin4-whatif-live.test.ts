/**
 * TWIN-4, a person's side, on a running Workbench: asking what would happen writes nothing, in Workbench or in Horizon. Opt-in via `COGNATE_WORKBENCH_DIR`, as HUM-1 is.
 */
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Access } from "../src/adapters/workshop.ts";
import { changeOrganization, ORGANIZATION_COLLECTION, type OrganizationPorts } from "../src/capabilities/organization.ts";
import { askWhatIf } from "../src/capabilities/organization-overview.ts";
import { createSqliteStore } from "./support/organization-store.ts";

const wbDir = process.env.COGNATE_WORKBENCH_DIR;

describe.skipIf(wbDir === undefined || !existsSync(wbDir))("TWIN-4: a person's simulation on a running Workbench", () => {
  test("leaves every organizational record as it was, before and after there is observed work", async () => {
    const WB = resolve(wbDir!);
    const { LOCAL_OPERATOR, startServer } = await import(join(WB, "src/server.ts"));
    const { ExpertsService } = await import(join(WB, "src/experts/service.ts"));
    const { InstitutionsService } = await import(join(WB, "src/institutions/service.ts"));
    const { StandingWork } = await import(join(WB, "src/institutions/mandates.ts"));
    const root = await mkdtemp(join(tmpdir(), "twin4-live-")), work = join(root, "work");
    await mkdir(work, { recursive: true });
    const app = await startServer({ executionPosture: "uncontained-local", externalAuthority: null, devAuth: true, port: 0, home: join(root, "home"), enableScheduleEvaluation: false });
    const db = createSqliteStore(join(root, "horizon.sqlite"));
    try {
      const svc = app.runtime.service;
      const { workspaceId } = (await svc.invoke(LOCAL_OPERATOR, { capability: "workspace.select", input: { path: work } })) as { workspaceId: string };
      while (!(await svc.readProjection(LOCAL_OPERATOR, { name: "workspaces" })).rows.some((r: any) => r.value?.id === workspaceId)) await Bun.sleep(20);
      // Every write the institutions make goes through here: each is counted, with the record it went to.
      const written: string[] = [], real = svc.updateSharedState.bind(svc);
      svc.updateSharedState = (caller: unknown, input: { threadId: string }) => { written.push(input.threadId); return real(caller, input); };
      const institutions = new InstitutionsService(new ExpertsService(svc, { actor: { id: "system", kind: "system" }, tenant: "local" }));
      institutions.standing = new StandingWork(institutions, () => Date.now(), async () => null);
      const ctx = { actor: LOCAL_OPERATOR.actor, tenant: "local" } as any;
      const go = (capability: string, input: unknown = {}): Promise<any> => institutions.command(capability, input, ctx) as Promise<any>;

      const ports: OrganizationPorts = {
        store: db.store, who: { tenant: "local", operator: "mara" }, now: () => new Date(), confirm: async () => null,
        compiler: { compile: async (_sea: string, namespace: string) => ({ state: "compiled", institution: { schema_version: "domainforge-institution/v1", status: "proposed", namespace, world_ref: `world:${namespace}@sha256:1`, units: [], roles: [], interactions: [], policies: [], measures: [], gaps: [] }, event_map: { schema_version: "domainforge-event-map/v1", namespace, world_ref: `world:${namespace}@sha256:1`, operations: [], concepts: [] } }) } as never,
      };
      const o = await changeOrganization(ports, { op: "create", title: "shop", namespace: "shop", origin: "designed", synthetic: true, documents: [{ id: "P", title: "P", text: "1.1 The Clerk shall look." }] });
      await changeOrganization(ports, { op: "approve", id: o.id, expected_rev: o.rev, world_ref: "world:shop@sha256:1" });

      const step = (id: string, performed_by: string, kind: string, after: string[], evidence: string | null) => ({ id, semantic_ref: `t::${id}`, performed_by, kind, after, reviews: null, when: null, requires_person: false, evidence });
      const p = await go("institution.propose", {
        title: "Shop", manifest: { schema_version: "domainforge-institution/v1", namespace: "shop", world_ref: "world:shop@sha256:1", roles: [{ name: "Clerk" }, { name: "Gate" }, { name: "Manager" }], gaps: [], policies: [{ name: "p" }], interactions: [step("look", "Clerk", "work", [], null), step("settle", "Gate", "settlement", ["look"], "checked")] },
        bindings: [{ role: "Clerk", substrate: "program", participant: "facts.present", instructions: "shelf" }, { role: "Gate", substrate: "program", participant: "facts.compare", instructions: "stock >= 0" }, { role: "Manager", substrate: "person", participant: "Mara", actorId: "operator" }],
      });
      await go("institution.activate", { institutionId: p.institutionId, expectedDigest: p.digest });
      const m = await go("mandate.propose", { institutionId: p.institutionId, title: "Duty", direction: "Watch", serves: { kind: "policy", name: "p" }, owner: "Manager", watches: [{ kind: "event", source: "s", type: "t", when: null }], doneWhen: ["ok"], facts: { stock: 1, shelf: "A" }, workspaceId, limits: { open: 2, perDay: 20, tokens: 100_000, payment: 0 }, intervene: "risk = high", endWhen: "settled >= 100", evidence: "evidence_recorded = true", expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString() });
      await go("mandate.activate", { mandateId: m.mandateId, expectedDigest: m.digest });

      const access = { kind: "ready", client: { invoke: go } } as unknown as Access;
      const everything = async (): Promise<string> => JSON.stringify([await go("institution.list"), await go("institution.read", { institutionId: p.institutionId }), await go("mandate.list"), await go("institution.attention"), await db.store.listRecords(ORGANIZATION_COLLECTION)]);
      const simulate = async () => {
        const before = await everything(), writes = written.length;
        const answers = [];
        for (const change of [{ kind: "pause" }, { kind: "end" }, { kind: "daily", perDay: 3 }]) answers.push((await askWhatIf(ports, access, { op: "what_if", duty: m.mandateId, change })).if);
        expect(written.slice(writes), "records written while a person only asked").toEqual([]);
        expect(await everything()).toBe(before);
        return answers;
      };
      await simulate();
      // Work is done, so that there is observed state and the counter is seen to count.
      await go("mandate.observe", { source: "s", type: "t", eventId: "e1", facts: { stock: 1, shelf: "A" } });
      for (let n = 0; n < 5; n++) await institutions.standing.evaluate("local");
      expect(written.length, "the counter sees writes").toBeGreaterThan(0);
      // Asked again with work behind it: still nothing is written.
      await simulate();
    } finally {
      db.close();
      await app.stop();
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);
});
