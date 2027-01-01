#!/usr/bin/env bun
/**
 * The paired UX-10 run of docs/design/organization-experience/PREREGISTRATION-3.json: a real Workbench, 3,000 teams with long
 * histories and work going on, and the Horizon of `before` and of `after` measured in turn, three times each.
 *
 *   bun run scripts/ux10-measure.ts --before DIR --after DIR --workbench DIR [--out DIR] [--seed-dir DIR] [--dry]
 *
 * Each checkout needs its node_modules. Run it from the `after` checkout on a machine doing nothing else. `--dry` only shows
 * that the run holds together: forty teams, short histories, one round, no verdict, and nothing it writes is evidence.
 */
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openSqliteStore } from "@godspeedai/cognate-store-sqlite";
import type { Page } from "playwright-core";
import { ORGANIZATION_COLLECTION } from "../src/capabilities/organization.ts";
import { seed, startRig, until, type Any, type Rig } from "../test/support/organization-rig.ts";
import { background, BACKGROUND, withinTolerance } from "./ux10-background.ts";

const option = (name: string): string | undefined => { const n = process.argv.indexOf(`--${name}`); return n < 0 ? undefined : process.argv[n + 1]; };
const dry = process.argv.includes("--dry");
const need = (name: string): string => { const v = option(name); if (!v) { console.error("usage: bun run scripts/ux10-measure.ts --before DIR --after DIR --workbench DIR [--out DIR] [--seed-dir DIR] [--dry]"); process.exit(2); } return resolve(v); };
const checkouts = { before: need("before"), after: need("after") }, workbench = need("workbench"), out = resolve(option("out") ?? "tmp/ux10"), root = resolve(option("seed-dir") ?? join(tmpdir(), "ux10-rig")), seeded = `${root}.seed`;
const design = join(checkouts.after, "docs/design/organization-experience");
const limitsText = readFileSync(join(design, "LIMITS.json"), "utf8"), prereg = JSON.parse(readFileSync(join(design, "PREREGISTRATION-3.json"), "utf8")) as Any;
const LIMITS = JSON.parse(limitsText) as { m2_section_30_items: Record<string, number>; regression_tolerance: { relative_pct: number; absolute_ms: number } };
const size = dry ? { teams: 40, history: 2, runs: 1 } : { teams: prereg.same_for_both.teams as number, history: prereg.same_for_both.ended_cases_per_responsibility as number, runs: prereg.same_for_both.runs_of_each as number };

const git = (dir: string, ...args: string[]): string => Bun.spawnSync(["git", "-C", dir, ...args]).stdout.toString().trim();
const digest = `sha256:${createHash("sha256").update(limitsText).digest("hex")}`;
if (digest !== prereg.limits_sha256) throw new Error(`LIMITS.json is not the file that was registered: ${digest}`);
const revisions = { before: git(checkouts.before, "rev-parse", "HEAD"), after: git(checkouts.after, "rev-parse", "HEAD"), workbench: git(workbench, "rev-parse", "HEAD") };
if (!dry) {
  if (revisions.before !== prereg.before.horizon_commit) throw new Error(`before is at ${revisions.before}, not the registered revision`);
  if (revisions.workbench !== prereg.same_for_both.workbench_commit) throw new Error(`Workbench is at ${revisions.workbench}, not the registered revision`);
  // `after` is the frozen final revision: it must hold the registered one, and be committed.
  if (Bun.spawnSync(["git", "-C", checkouts.after, "merge-base", "--is-ancestor", prereg.after.holds_horizon_commit, "HEAD"]).exitCode !== 0) throw new Error("after does not hold the registered revision");
  for (const dir of [...Object.values(checkouts), workbench]) if (git(dir, "status", "--porcelain", "--untracked-files=no")) throw new Error(`${dir} has changes that are not committed`);
}
for (const dir of Object.values(checkouts)) if (Bun.spawnSync(["bun", "run", "build:desk"], { cwd: dir, stdout: "inherit", stderr: "inherit" }).exitCode !== 0) throw new Error(`the desk of ${dir} did not build`);

const world = (n: number): string => `world:filler-${n}@sha256:${String(n).padStart(64, "0")}`;
const program = (role: string, participant: string, instructions: string) => ({ role, substrate: "program", participant, instructions, reason: "" });
const step = (id: string, performed_by: string, kind: string, after: string[], evidence: string | null) => ({ id, semantic_ref: `t::${id}`, performed_by, kind, after, reviews: null, when: null, requires_person: false, evidence });

/** A team no person is asked by: started the way any caller starts one, with `duties` standing responsibilities. */
async function team(rig: Rig, n: number, title: string, worldRef: string, duties: readonly { source: string; type: string }[]): Promise<void> {
  const namespace = worldRef.slice("world:".length, worldRef.indexOf("@"));
  const manifest = { schema_version: "domainforge-institution/v1", namespace, world_ref: worldRef, roles: [{ name: "Clerk" }, { name: "Gate" }, { name: "Manager" }], gaps: [], policies: [{ name: "p" }], interactions: [step("look", "Clerk", "work", [], null), step("settle", "Gate", "settlement", ["look"], "checked")] };
  const p = await rig.go("institution.propose", { title, manifest, bindings: [program("Clerk", "facts.present", "shelf"), program("Gate", "facts.compare", "stock >= 0"), { role: "Manager", substrate: "person", participant: "Alex", instructions: "", reason: "" }] });
  await rig.go("institution.activate", { institutionId: p.institutionId, expectedDigest: p.digest });
  for (const [k, on] of duties.entries()) {
    const m = await rig.go("mandate.propose", { institutionId: p.institutionId, title: `Look after area ${n}.${k}`, direction: "Look and say what changed.", serves: { kind: "policy", name: "p" }, owner: "Manager", watches: [{ kind: "event", source: on.source, type: on.type, when: null }], doneWhen: ["ok"], facts: { stock: 1, shelf: "A" }, workspaceId: rig.workspaceId, limits: { open: 5, perDay: 200, tokens: 100_000, payment: 0 }, intervene: "risk = high", endWhen: "settled >= 1000", evidence: "evidence_recorded = true", expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString() });
    await rig.go("mandate.activate", { mandateId: m.mandateId, expectedDigest: m.digest, alongside: true });
  }
}
/** Horizon lists only teams of organizations a person approved: the others are copies of one that was, as it is kept. */
async function organizations(count: number): Promise<void> {
  const store = openSqliteStore({ path: join(root, "horizon.sqlite") });
  try {
    const row = (await store.listRecords(ORGANIZATION_COLLECTION))[0]!, kept = JSON.stringify(row.value);
    const { organization: first } = row.value as unknown as { organization: { id: string; title: string; approved: { world_ref?: string; institution?: { world_ref: string } } } };
    const was = first.approved.institution?.world_ref ?? first.approved.world_ref!, key = JSON.parse(row.id) as string[];
    for (let from = 0; from < count; from += 250) await store.commit({ appends: [], records: Array.from({ length: Math.min(250, count - from) }, (_, k) => {
      const n = from + k, id = `${first.id.slice(0, -5)}${String(n).padStart(5, "0")}`;
      return { collection: ORGANIZATION_COLLECTION, id: JSON.stringify([...key.slice(0, -1), id]), expectedVersion: 0, value: JSON.parse(kept.replaceAll(first.id, id).replaceAll(was, world(n)).replaceAll(JSON.stringify(first.title), JSON.stringify(`Team ${n}`))) };
    }) });
  } finally { store.close(); }
}
/** Once, by `after`: both sides are measured on copies of the same folder. */
async function prepare(): Promise<void> {
  rmSync(root, { recursive: true, force: true }); rmSync(seeded, { recursive: true, force: true }); mkdirSync(root, { recursive: true });
  const at = Date.now(), rig = await startRig(workbench, { root, horizon: checkouts.after });
  try {
    await seed(rig);
    await team(rig, 0, BACKGROUND.title, "world:background@sha256:1", Array.from({ length: BACKGROUND.duties }, (_, k) => ({ source: BACKGROUND.source, type: `${BACKGROUND.type}-${k}` })));
    await organizations(size.teams);
    for (let n = 0; n < size.teams; n++) { await team(rig, n, `Team ${n}`, world(n), [{ source: "ux10", type: "ux10.history" }]); if (n % 100 === 99) console.log(`${n + 1} teams after ${Math.round((Date.now() - at) / 1000)} s`); }
    const ended = async (): Promise<number> => ((await rig.go("mandate.list")).mandates as Any[]).filter((m) => String(m.terms.title).startsWith("Look after area") && m.terms.watches[0]?.type === "ux10.history").reduce((least, m) => Math.min(least, m.settled as number), Infinity);
    for (let h = 1; h <= size.history; h++) {
      await rig.go("mandate.observe", { source: "ux10", type: "ux10.history", eventId: `history-${h}`, facts: { stock: 1, shelf: "A" } });
      await until(`history ${h} of ${size.history} has ended`, async () => (await ended()) >= h, 3_600_000, 1000);
      console.log(`history ${h}/${size.history} after ${Math.round((Date.now() - at) / 1000)} s`);
    }
  } finally { await rig.stop(); }
  cpSync(root, seeded, { recursive: true, preserveTimestamps: true });
  console.log(`seeded in ${Math.round((Date.now() - at) / 1000)} s`);
}
const restore = (): void => { rmSync(root, { recursive: true, force: true }); cpSync(seeded, root, { recursive: true, preserveTimestamps: true }); };

const p95 = (all: number[]): number => all.toSorted((a, b) => a - b)[Math.min(all.length - 1, Math.ceil(all.length * 0.95) - 1)]!;
/** From what a person does to the first picture that shows it, counted inside the page. */
const felt = (page: Page, act: "click" | "input", target: string, value: string, shows: string): Promise<number> => page.evaluate(async ([act, target, value, shows]) => {
  const e = document.querySelector<HTMLElement>(target!)!, from = performance.now();
  if (act === "click") e.click(); else { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), "value")!.set!.call(e, value); e.dispatchEvent(new Event("input", { bubbles: true })); }
  while (!new Function(`return ${shows}`)()) { if (performance.now() - from > 10_000) throw new Error(`never shown: ${shows}`); await new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); }); }
  await new Promise(requestAnimationFrame);
  return performance.now() - from;
}, [act, target, value, shows]);

/** Items 6 to 10 on the large organization, with the work going on throughout. */
async function atScale(horizon: string): Promise<{ measured: Record<string, number>; keptUp: boolean }> {
  const rig = await startRig(workbench, { root, horizon, bypassCSP: true }), { page } = rig, measured: Record<string, number> = {};
  let work: Awaited<ReturnType<typeof background>> | undefined, keptUp = false;
  try {
    work = await background(rig.go);
    const nav = (view: string): string => `.nav [data-view="${view}"]`, name = `Team ${size.teams - 1}`;
    measured["overview, first time"] = await felt(page, "click", nav("organization"), "", "document.querySelector('[data-sum]')");
    const words = "area 2999 look after area 17.0 team 1234 area 5".split(""), search: number[] = []; let typed = "";
    for (const c of words) { typed += c; search.push(await felt(page, "input", ".org-find", typed, `document.querySelector('.org-find').value === ${JSON.stringify(typed)} && document.querySelector('#org-teams ~ [role=status]')`)); }
    measured["typing in the search, p95"] = p95(search);
    measured["found among all"] = await felt(page, "input", ".org-find", `area ${size.teams - 1}.0`, `[...document.querySelectorAll('[data-team] b')].some((b) => b.textContent === ${JSON.stringify(name)})`);
    const ask: number[] = []; typed = ""; for (const c of "Keep our repositories healthy and tell me why") { typed += c; ask.push(await felt(page, "input", "#org-want-words", typed, `document.querySelector('#org-want-words').value === ${JSON.stringify(typed)}`)); }
    measured["typing in the ask, p95"] = p95(ask);
    await page.locator(".org-find").fill("");
    const turns: number[] = [];
    for (let n = 0; n < 20; n++) { turns.push(await felt(page, "click", nav("decide"), "", "document.querySelector('#decide-h')")); turns.push(await felt(page, "click", nav("organization"), "", "document.querySelector('#main .org h1')")); }
    measured["switching views, p95"] = p95(turns);
    // A model draft and an unrelated reading held up for 2.5 s: typing and switching must not wait for them.
    let held = 0;
    await page.route("**/desk/**", async (route) => { if (/\/desk\/(today|explore|organization\/draft)/.test(route.request().url())) { held++; await Bun.sleep(2500); } await route.continue().catch(() => undefined); });
    const pending = page.evaluate(async () => { await Promise.all([fetch("/desk/explore"), fetch("/desk/today")].map((p) => p.catch(() => null))); });
    await until("both readings are held", async () => held >= 2, 10_000, 20);
    measured["held up: search"] = await felt(page, "input", ".org-find", "area 1.0", "document.querySelector('.org-find').value === 'area 1.0' && document.querySelector('[data-team]')");
    measured["held up: switch view"] = await felt(page, "click", nav("decide"), "", "document.querySelector('#decide-h')");
    measured["requests held up"] = held;
    await pending; await page.unrouteAll({ behavior: "ignoreErrors" });
    const cdp = await page.context().newCDPSession(page); await cdp.send("HeapProfiler.collectGarbage");
    measured["page memory, MB"] = Number(((await cdp.send("Runtime.getHeapUsage")).usedSize / 1e6).toFixed(2));
    await page.locator(nav("organization")).click(); await page.locator("[data-sum]").waitFor(); await page.waitForTimeout(300);
    let organization = 0, total = 0;
    const count = (r: { url(): string }): void => { total++; if (r.url().includes("/desk/organization")) organization++; };
    page.on("request", count); await page.waitForTimeout(8000); page.off("request", count);
    measured["organization requests at rest"] = organization; measured["total requests at rest"] = total;
    await page.locator(nav("today")).click();
    measured["overview, again"] = await felt(page, "click", nav("organization"), "", "document.querySelector('[data-sum]')");
    // A run shows nothing about the work unless it lasted long enough to be judged.
    await page.waitForTimeout(12_000);
  } finally { keptUp = (await work?.stop()) ?? false; await rig.stop(); }
  return { measured, keptUp };
}
/** Items 1 to 5 and the view timings, by the walk, on the same seeded folder with the same work going on. */
function walk(horizon: string, into: string): { times: Record<string, number>; results: Record<string, Any> } {
  Bun.spawnSync(["bun", "run", "scripts/organization-walk.ts", workbench, "--out", into, "--horizon", horizon, "--root", root, "--background"], { cwd: checkouts.after, stdout: "inherit", stderr: "inherit" });
  if (!existsSync(join(into, "walk.json"))) throw new Error(`the walk wrote nothing for ${horizon}`);
  return JSON.parse(readFileSync(join(into, "walk.json"), "utf8")) as { times: Record<string, number>; results: Record<string, Any> };
}

mkdirSync(out, { recursive: true });
await prepare();
const runs: Record<"before" | "after", Any[]> = { before: [], after: [] };
for (let n = 1; n <= size.runs; n++) for (const side of ["before", "after"] as const) {
  restore();
  const scale = await atScale(checkouts[side]);
  restore();
  const walked = walk(checkouts[side], join(out, `${side}-${n}`));
  runs[side].push({ ...scale, walked });
  writeFileSync(join(out, "ux10.json"), `${JSON.stringify({ at: new Date().toISOString(), dry, revisions, limits_sha256: digest, size, runs }, null, 1)}\n`);
  console.log(`${side} ${n}/${size.runs}: work kept up ${scale.keptUp}; ${JSON.stringify(scale.measured)}`);
}
rmSync(root, { recursive: true, force: true }); rmSync(seeded, { recursive: true, force: true });
if (dry) { console.log("dry run: no verdict"); process.exit(0); }

// ── the verdict, against what was written down ──
const lim = LIMITS.m2_section_30_items, median = (all: number[]): number => all.toSorted((a, b) => a - b)[Math.floor(all.length / 2)]!;
const failed: string[] = [];
const within = (what: string, value: number, limit: number): void => { if (!(value <= limit)) failed.push(`${what}: ${value} > ${limit}`); };
if ([...runs.before, ...runs.after].some((r) => !r.keptUp)) failed.push("the background work did not keep up in every run: the comparison does not count");
for (const what of Object.keys(runs.after[0]!.measured).filter((k) => k !== "requests held up")) {
  const now = runs.after.map((r) => r.measured[what] as number), was = runs.before.map((r) => r.measured[what] as number);
  const limit = /overview/.test(what) ? lim.organization_overview_3_and_3000_teams_ms! : /found|held up: search/.test(what) ? lim.finding_one_team_among_3000_ms! : /memory/.test(what) ? lim.page_memory_at_3000_teams_mb! : /organization requests/.test(what) ? lim.organization_idle_requests_8s_max! : /total requests/.test(what) ? lim.total_desk_idle_requests_8s_max! : lim.typing_and_switching_p95_ms!;
  within(what, median(now), limit);
  if (!/requests|memory/.test(what) && !withinTolerance(was, now, LIMITS.regression_tolerance)) failed.push(`${what}: worse than before (${was} then ${now})`);
}
for (const what of Object.keys(runs.after[0]!.walked.times)) {
  const now = runs.after.map((r) => r.walked.times[what] as number), was = runs.before.map((r) => r.walked.times[what] as number);
  if (!withinTolerance(was, now, LIMITS.regression_tolerance)) failed.push(`${what}: worse than before (${was} then ${now})`);
}
for (const [k, r] of runs.after.entries()) for (const [id, cost] of Object.entries(r.walked.results as Record<string, Any>)) {
  if (!cost.ok) failed.push(`run ${k + 1}, journey ${id}: not done (${cost.note})`);
  if (["R1", "G"].includes(id)) { within(`${id} actions`, cost.actions, lim.actions_for_frequent_ordinary_intention!); within(`${id} page changes`, cost.pages, lim.page_changes_for_frequent_ordinary_intention!); }
  if (["R1", "G", "R2"].includes(id)) within(`${id} fields`, cost.fields, lim.fields_for_frequent_ordinary_intention!);
  within(`${id} things to remember`, cost.remember.length, lim.things_to_remember_between_screens!);
  within(`${id} waiting with nothing said, ms`, Math.max(0, ...cost.firstSign), lim.waiting_with_nothing_said_ms!);
}
writeFileSync(join(out, "verdict.json"), `${JSON.stringify({ at: new Date().toISOString(), passed: failed.length === 0, failed }, null, 1)}\n`);
console.log(failed.length ? `NOT MET:\n${failed.join("\n")}` : "all limits met");
process.exit(failed.length ? 1 : 0);
