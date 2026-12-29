/**
 * HUM-7: Joint bidirectional mandate synchronization between a real Horizon instance
 * and a real Cognate-Workbench store.
 *
 * Opt-in via `COGNATE_WORKBENCH_DIR` pointing at a built Cognate-Workbench checkout
 * (and `HORIZON_DOMAINFORGE_BIN` at the matching DomainForge CLI).
 */
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { buildDesk } from "../scripts/build-desk.ts";
import { seed, startRig } from "./support/organization-rig.ts";

const wbDir = process.env.COGNATE_WORKBENCH_DIR;
const runLive = wbDir !== undefined && existsSync(wbDir);

describe.skipIf(!runLive)("HUM-7: Horizon and Workbench share one mandate store", () => {
  test("mandate created and paused through Horizon appears identically in Workbench, and Workbench mutations appear in Horizon", async () => {
    await buildDesk();
    const rig = await startRig(wbDir!);
    try {
      const { watching } = await seed(rig);
      const opsTeam = rig.teams.operations!;
      const at = { id: opsTeam.o.id, institution: opsTeam.institution };

      // 1. Verify Horizon's created duty exists in Workbench under the exact same mandateId.
      const wbList1 = (await rig.go("mandate.list", {})) as { mandates: Record<string, any>[] };
      const wbDuty1 = wbList1.mandates.find((m) => m.mandateId === watching);
      expect(wbDuty1).toBeDefined();
      expect(wbDuty1!.status).toBe("active");
      expect(wbDuty1!.terms.title).toBe("Keep the disk from filling up");

      // 2. Create a brand-new mandate through Horizon (serving a distinct step so it does not overlap `watching`) and confirm exact ID + fields in Workbench.
      const distinctStep = opsTeam.o.approved!.institution.interactions[0]!.id;
      const createdId = await rig.duty("operations", "Joint sync check", "Verify shared store updates", {
        serves: { kind: "step", name: distinctStep },
        watches: [{ kind: "event", source: "joint-test", type: "ping", when: null }],
        limits: { open: 1, perDay: 7, tokens: 120_000, payment: 0 },
      }, true);
      const wbList2 = (await rig.go("mandate.list", {})) as { mandates: Record<string, any>[] };
      const wbCreated = wbList2.mandates.find((m) => m.mandateId === createdId);
      expect(wbCreated).toBeDefined();
      expect(wbCreated!.status).toBe("active");
      expect(wbCreated!.terms.title).toBe("Joint sync check");
      expect(wbCreated!.terms.direction).toBe("Verify shared store updates");
      expect(wbCreated!.terms.limits.perDay).toBe(7);

      // 3. Pause the mandate through Horizon and verify Workbench sees status="paused".
      await rig.taken(rig.post("/work", { op: "manage_duty", ...at, duty: createdId, action: "pause" }), "pause joint duty");
      const wbPaused = ((await rig.go("mandate.list", {})) as { mandates: Record<string, any>[] }).mandates.find((m) => m.mandateId === createdId);
      expect(wbPaused?.status).toBe("paused");

      // 4. Resume the mandate directly in Workbench and verify Horizon refreshes to status="active".
      await rig.go("mandate.manage", { mandateId: createdId, action: "resume" });
      const hzResumed = (await rig.workOf(opsTeam.o.id)).duties!.find((d) => d.mandateId === createdId);
      expect(hzResumed?.status).toBe("active");

      // End the auxiliary duty first so `replace_duty` on `watching` has no competing active duty on the same institution.
      await rig.taken(rig.post("/work", { op: "manage_duty", ...at, duty: createdId, action: "end" }), "end joint duty");

      // 5. Modify `watching` via Horizon's `like` proposal + replace_duty and verify Workbench reflects the change.
      const wbWatching = wbList1.mandates.find((m) => m.mandateId === watching)!;
      const revised = (await rig.taken(rig.post("/work", {
        op: "duty",
        ...at,
        like: watching,
        terms: {
          title: wbWatching.terms.title,
          direction: "Updated from Horizon",
          serves: wbWatching.terms.serves,
          owner: wbWatching.terms.owner,
          watches: wbWatching.terms.watches,
          done_when: wbWatching.terms.doneWhen,
          limits: { open: 1, perDay: 3, tokens: 120_000, payment: 0 },
          claims: wbWatching.terms.claims,
          priority: wbWatching.terms.priority,
          ends: wbWatching.terms.expiresAt,
          workspace: wbWatching.terms.workspaceId,
          start_now: false,
        },
      }), "propose revised duty")).work!.duties!.find((d) => d.terms.direction === "Updated from Horizon" && d.status === "proposed")!;
      await rig.approving(() => rig.post("/work", { op: "replace_duty", ...at, duty: revised.mandateId, digest: revised.digest, replaces: watching }), "replace joint duty");

      const wbAfterReplace = ((await rig.go("mandate.list", { includeEnded: true })) as { mandates: Record<string, any>[] }).mandates;
      expect(wbAfterReplace.find((m) => m.mandateId === watching)?.status).toBe("ended");
      expect(wbAfterReplace.find((m) => m.mandateId === revised.mandateId)).toMatchObject({
        status: "active",
        terms: { direction: "Updated from Horizon", limits: { perDay: 3 } },
      });
      const hzAfterReplace = (await rig.workOf(opsTeam.o.id)).duties!.find((d) => d.mandateId === revised.mandateId);
      expect(hzAfterReplace).toMatchObject({
        status: "active",
        terms: { direction: "Updated from Horizon", limits: { perDay: 3 } },
      });
    } finally {
      await rig.stop();
    }
  }, 180_000);
});
