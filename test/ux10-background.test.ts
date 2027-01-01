/** UX-10: the gate on background work and the comparison fixed in PREREGISTRATION-2.json. No measurement is made here. */
import { describe, expect, test } from "bun:test";
import { keepWorking, keptUp, withinTolerance, workbenchWork } from "../scripts/ux10-background.ts";

const samples = (seconds: number, ended: (s: number) => number) => Array.from({ length: seconds + 1 }, (_, s) => ({ at: s * 1000, opened: s * 2, ended: ended(s) }));

describe("UX-10: background work", () => {
  test("a run counts only when a case a second was opened and ended throughout", () => {
    expect(keptUp(samples(40, (s) => s))).toBe(true);
    // Fast on average, but nothing ended for a while: what was measured then had no background work.
    expect(keptUp(samples(40, (s) => (s < 15 ? 3 * s : s < 30 ? 45 : 3 * s)))).toBe(false);
    expect(keptUp(samples(40, (s) => s).map((x) => ({ ...x, opened: 0 })))).toBe(false);
    expect(keptUp(samples(5, (s) => s))).toBe(false);
  });
  test("each case is opened once through Workbench and counted once when Workbench says it ended", async () => {
    const asked: string[] = [], cases = [{ caseId: "a", status: "done" }, { caseId: "b", status: "open" }, { caseId: "old", status: "done" }];
    const work = await workbenchWork(async (capability, input) => { asked.push(`${capability} ${String(input.eventId ?? input.institutionId)}`); return capability === "institution.read" ? { cases: asked.length === 1 ? [cases[2]] : cases } : {}; }, { institutionId: "i-1", source: "s", type: "t", facts: {} });
    await work.open(); await work.open();
    expect(await work.ended()).toBe(1);
    expect(await work.ended()).toBe(1);
    expect(new Set(asked.filter((a) => a.startsWith("mandate.observe"))).size).toBe(2);
  });
});

describe("UX-10: the preregistered comparison", () => {
  const tolerance = { relative_pct: 10, absolute_ms: 20 };
  test("medians of three runs, and the larger of ten percent or twenty milliseconds", () => {
    expect(withinTolerance([100, 90, 500], [119, 120, 10], tolerance)).toBe(true);
    expect(withinTolerance([100, 100, 100], [121, 121, 50], tolerance)).toBe(false);
    expect(withinTolerance([1000, 1000, 1000], [1100, 1100, 1100], tolerance)).toBe(true);
    expect(withinTolerance([1000, 1000, 1000], [1101, 1101, 1101], tolerance)).toBe(false);
    expect(() => withinTolerance([1, 1], [1, 1, 1], tolerance)).toThrow(/three/);
  });
});

describe("UX-10: keeping the work going", () => {
  test("it opens two cases a second and records what ended, so a slow Workbench is seen", async () => {
    let clock = 0, opened = 0;
    const run = (cost: number) => { clock = 0; opened = 0; return keepWorking({ open: async () => { opened++; clock += cost; }, ended: async () => opened }, () => clock >= 40_000, { now: () => clock, sleep: async (ms) => { clock += ms; } }); };
    const quick = await run(10);
    expect(quick.length).toBe(81); // the baseline, then one for each opening
    expect(keptUp(quick)).toBe(true);
    expect(keptUp(await run(1500))).toBe(false);
  });

  test("a slow start and a slow last reading are part of the run", async () => {
    let clock = 0, opened = 0;
    const run = (open: () => number, read: () => number) => { clock = 0; opened = 0; return keepWorking({ open: async () => { clock += open(); opened++; }, ended: async () => { const n = opened; clock += read(); return n; } }, () => clock >= 40_000, { now: () => clock, sleep: async (ms) => { clock += ms; } }); };
    expect(keptUp(await run(() => 10, () => 0))).toBe(true);
    expect(keptUp(await run(() => (opened === 0 ? 20_000 : 10), () => 0))).toBe(false);
    expect(keptUp(await run(() => 10, () => (clock >= 39_500 ? 30_000 : 0)))).toBe(false);
  });
});
