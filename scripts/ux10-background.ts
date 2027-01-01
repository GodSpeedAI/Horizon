/**
 * The background work that docs/design/organization-experience/PREREGISTRATION-2.json asks for: a real Workbench opening
 * and ending at least one case a second for as long as anything is measured, and the comparison fixed there. It makes no
 * measurement and starts nothing by itself; scripts/ux10-measure.ts does.
 */
export interface Sample { readonly at: number; readonly opened: number; readonly ended: number }
const WINDOW_MS = 10_000;

/** True only if every ten seconds of the run opened and ended at least ten cases. A shorter run shows nothing. */
export function keptUp(samples: readonly Sample[]): boolean {
  let windows = 0;
  for (let from = 0, to = 0; from < samples.length; from++) {
    const a = samples[from]!;
    while (to < samples.length && samples[to]!.at - a.at < WINDOW_MS) to++;
    const b = samples[to];
    if (!b) break;
    windows++;
    const needed = (b.at - a.at) / 1000;
    if (b.opened - a.opened < needed || b.ended - a.ended < needed) return false;
  }
  return windows > 0;
}

type Go = (capability: string, input: Record<string, unknown>) => Promise<unknown>;
/** Cases of one standing responsibility, opened by events. Give it one whose cases end with no person asked. */
export async function workbenchWork(go: Go, on: { readonly institutionId: string; readonly source: string; readonly type: string; readonly facts: Record<string, unknown> }): Promise<{ open(): Promise<void>; ended(): Promise<number> }> {
  const over = async (): Promise<string[]> => ((await go("institution.read", { institutionId: on.institutionId })) as { cases: { caseId: string; status: string }[] }).cases.filter((c) => c.status === "done" || c.status === "stopped").map((c) => c.caseId);
  const before = new Set(await over()), seen = new Set<string>(), run = `ux10-${Date.now()}`;
  let n = 0;
  return {
    open: async () => { await go("mandate.observe", { source: on.source, type: on.type, eventId: `${run}-${on.type}-${n++}`, facts: on.facts }); },
    ended: async () => { for (const id of await over()) if (!before.has(id)) seen.add(id); return seen.size; },
  };
}

const median = (runs: readonly number[]): number => {
  if (runs.length !== 3) throw new Error("The preregistration asks for three runs of each.");
  return [...runs].sort((a, b) => a - b)[1]!;
};
/** Is `after` no worse than `before` beyond the tolerance in LIMITS.json? */
export function withinTolerance(before: readonly number[], after: readonly number[], tolerance: { readonly relative_pct: number; readonly absolute_ms: number }): boolean {
  const was = median(before);
  return median(after) <= Math.max(was * (100 + tolerance.relative_pct) / 100, was + tolerance.absolute_ms);
}

/** Opens a case every `everyMs` until `done`, taking a sample each time. Give the samples to `keptUp` afterwards. */
export async function keepWorking(work: { open(): Promise<void>; ended(): Promise<number> }, done: () => boolean, { everyMs = 500, now = Date.now, sleep = (ms: number): Promise<unknown> => new Promise((r) => setTimeout(r, ms)) } = {}): Promise<Sample[]> {
  // The time is read after the count, so a slow read is part of what is measured; so is the first opening.
  const sample = async (opened: number): Promise<Sample> => { const ended = await work.ended(); return { at: now(), opened, ended }; };
  const samples: Sample[] = [await sample(0)];
  for (let opened = 0; !done();) {
    const due = now() + everyMs;
    await work.open();
    samples.push(await sample(++opened));
    await sleep(Math.max(0, due - now()));
  }
  return samples;
}

/** The team whose cases end with no person asked, and how many standing responsibilities feed it. */
export const BACKGROUND = { title: "Background Shop", source: "ux10", type: "ux10.work", duties: 40, facts: { stock: 1, shelf: "bg" } } as const;

/** Starts the work on a seeded rig. Each opening goes to the next responsibility, so none reaches its daily allowance. */
export async function background(go: Go): Promise<{ stop(): Promise<boolean> }> {
  const { institutions } = (await go("institution.list", {})) as { institutions: { institutionId: string; title: string }[] };
  const shop = institutions.find((i) => i.title === BACKGROUND.title);
  if (!shop) throw new Error("This folder holds no team for the background work.");
  const each = await Promise.all(Array.from({ length: BACKGROUND.duties }, (_, k) => workbenchWork(go, { institutionId: shop.institutionId, source: BACKGROUND.source, type: `${BACKGROUND.type}-${k}`, facts: BACKGROUND.facts })));
  let n = 0, over = false;
  const running = keepWorking({ open: () => each[n++ % each.length]!.open(), ended: each[0]!.ended }, () => over);
  running.catch(() => undefined);
  return { stop: async () => { over = true; return keptUp(await running); } };
}
