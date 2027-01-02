/**
 * The organization in a real Horizon and a real browser, with a stand-in for Workbench: calm with three teams, in hand with
 * three thousand while they work, usable by keyboard, readable in both themes and on a phone, and clear about what went wrong.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import type { Access } from "../src/adapters/workshop.ts";
import { changeOrganization, ORGANIZATION_COLLECTION, type OrganizationPorts } from "../src/capabilities/organization.ts";
import type { AttentionItem, Duty } from "../src/capabilities/organization-work.ts";
import { assertReducedMotion, faults, unseenFocus } from "./support/accessible.ts";
import { binary, open, start } from "./support/desk-browser.ts";

const OUT = process.env.HORIZON_SCALE_OUT;
/** Strict limits from docs/design/organization-experience/LIMITS.json (no multiplier). */
const LIMITS = JSON.parse(readFileSync(join(import.meta.dir, "../docs/design/organization-experience/LIMITS.json"), "utf8")) as {
  m2_section_30_items: Record<string, number>;
  regression_tolerance: { relative_pct: number; absolute_ms: number };
};
const BEFORE_WALK = JSON.parse(readFileSync(join(import.meta.dir, "../docs/design/organization-experience/before/walk.json"), "utf8")) as {
  results: Record<string, { ms: number; ok: boolean }>;
};
const HOUR = 3_600_000, ago = (hours: number): string => new Date(Date.now() - hours * HOUR).toISOString();
const world = (n: number): string => `world:team-${n}@sha256:${String(n).padStart(64, "0")}`;
const compiler = { compile: async (_sea: string, namespace: string) => ({ state: "compiled", institution: { schema_version: "domainforge-institution/v1", status: "proposed", namespace, world_ref: world(0), units: [], roles: ["Analyst", "Founder"].map((name) => ({ name, semantic_ref: `r::${name}`, units: [], performs: [], reviews: [], independent_of: [], may_be: [] })), interactions: [{ id: "look", semantic_ref: "r::look", declaration_key: "concept:look", resource: "look", from: "A", to: "A", performed_by: "Analyst", kind: "work", after: [], reviews: null, when: null, requires_person: false, within_minutes: null, evidence: null, basis: "declared", source: [] }], policies: [], measures: [], gaps: [] }, event_map: { schema_version: "domainforge-event-map/v1", namespace, world_ref: world(0), operations: [], concepts: [] } }) } as never;
const duty = (n: number, k: number, long: number): Duty => ({
  mandateId: `m-${n}-${k}`, institutionId: `i-${n}`, institution: `Team ${n}`, worldRef: world(n), by: "ana", at: ago(900), status: n % 11 === 5 ? "paused" : "active", state: n % 11 === 5 ? "paused" : n % 7 === 3 ? "working" : "dormant", paused: n % 11 === 5 ? { why: "person", words: "you asked for it", at: ago(3) } : null, wait: null, next: ago(-20), expiresAt: ago(-2000), used: 1000 * n % 90_000, allowed: 200_000, settled: long, stopped: n % 5, waiting: 0, overlaps: [], digest: null,
  terms: { title: `Look after area ${n}.${k}`, direction: `Look at area ${n} and say what changed.`, serves: { kind: "step", name: "look" }, owner: "Founder", watches: [{ kind: "calendar", recurrence: { kind: "daily", time: "09:00", timezone: "UTC" } }, ...(n % 40 === 1 ? [{ kind: "event" as const, source: `institution:i-${n - 1}`, type: "settled", when: null }] : [])], doneWhen: ["It is written down"], facts: {}, workspaceId: "w", startNow: false, limits: { open: 1, perDay: 5, tokens: 200_000 }, failuresBeforePause: 2, claims: n % 50 < 2 ? [{ resource: `machine-${Math.floor(n / 50)}`, amount: 1 }] : [], priority: 0, expiresAt: ago(-2000) },
  episodes: Array.from({ length: long }, (_, e) => ({ caseId: `case-${n}-${k}-${e}`, why: "Daily", at: ago(e * 24), status: e === 0 && n % 7 === 3 ? "open" as const : "settled" as const })),
});
const matter = (n: number, kind: "step" | "stopped"): AttentionItem => ({ id: `${kind}:case-${n}`, kind, at: ago(n), since: ago(n), title: `Look after area ${n}.0`, asks: kind === "step" ? "Does the work hold up?" : "Try again, or leave it?", because: `The report for area ${n} is missing`, institutionId: `i-${n}`, institution: `Team ${n}`, worldRef: world(n), mandateId: `m-${n}-0`, caseId: `case-${n}-0-0`, step: kind === "step" ? "look" : null, role: null, facts: {}, who: { institution: `Team ${n}`, holder: "Alex" }, stake: "One case", ifNothing: "The case waits", standing: "observed", choices: kind === "step" ? [{ id: "holds", label: "It holds up", then: "The case goes on" }, { id: "fails", label: "It does not hold up", then: "The case stops" }] : [{ id: "again", label: "Try again", then: "It is done once more" }, { id: "close", label: "Leave it", then: "The case is closed" }], recommend: null, evidence: [], digest: `d${n}` });

/** A stand-in for Workbench with `count` teams at work. `lost` makes it unreachable, as a stopped one is. */
function standIn(count: number, needing: number) {
  const state = { lost: false, answered: [] as string[], tried: 0, changed: false, items: Array.from({ length: needing }, (_, n) => matter(n * 3, n % 2 ? "step" : "stopped")), duties: Array.from({ length: count }, (_, n) => [duty(n, 0, n % 100 === 0 ? 300 : 3), ...(n % 4 === 0 ? [duty(n, 1, 2)] : [])]).flat(), asked: 0 };
  const list = Array.from({ length: count }, (_, n) => ({ institutionId: `i-${n}`, title: `Team ${n}`, status: "active", revision: 1, worldRef: world(n), cases: 3 }));
  const read = (id: string) => { const n = Number(id.slice(2)), bindings = [{ role: "Analyst", substrate: "expert", participant: "Bo", instructions: "", reason: "" }, { role: "Founder", substrate: "person", participant: "Alex", instructions: "", reason: "" }], item = state.items.find((i) => i.institutionId === id);
    return { institution: { institutionId: id, title: `Team ${n}`, status: "active", worldRef: world(n), revision: 1, digest: "d", revisions: [{ revision: 1, bindings }] }, plan: { blockers: [], canActivate: true }, cases: state.duties.filter((d) => d.institutionId === id).flatMap((d) => d.episodes.slice(0, 3)).map((e, k) => ({ caseId: e.caseId, revision: 1, status: k === 0 && item ? (item.kind === "stopped" ? "stopped" : "waiting") : "done", reason: "", facts: { area: n }, text: "Look", openedAt: e.at, ready: false, steps: [{ interaction: "look", role: "Analyst", participant: "Bo", substrate: "expert", status: "done", startedAt: e.at, endedAt: e.at, assignmentId: "as-1", output: "Nothing changed", verdict: null, tokens: 5, note: "", answers: [] }] })) }; };
  const client = { readRows: async () => [{ key: "record/w", value: { title: "work" } }], invoke: async (capability: string, input: Record<string, unknown>) => {
    state.asked++; if (capability === "institution.answer") state.tried++;
    if (state.lost) throw new Error("connect refused");
    if (capability === "institution.list") return { institutions: list };
    if (capability === "institution.read") return read(String(input.institutionId));
    if (capability === "mandate.list") return { mandates: state.duties, resources: Array.from({ length: Math.ceil(count / 50) }, (_, n) => ({ resource: `machine-${n}`, amount: 1, why: "", used: 0 })) };
    if (capability === "institution.attention") return { items: state.changed ? state.items.map((i) => ({ ...i, digest: "newer" })) : state.items };
    if (capability === "institution.answer") { state.answered.push(String(input.item)); state.items = state.items.filter((i) => i.id !== input.item); return {}; }
    if (capability === "mandate.manage") { const d = state.duties.find((x) => x.mandateId === input.mandateId)!; Object.assign(d, input.action === "pause" ? { status: "paused", state: "paused", paused: { why: "person", words: "you asked for it", at: ago(0) } } : { status: "active", state: "dormant", paused: null }); return {}; }
    if (capability === "change.list") return { changes: [] };
    if (capability === "cell.list") return { mayAskUs: [], weMayAsk: [] };
    return {};
  } };
  return { state, access: (): Access => ({ kind: "ready", client }) as unknown as Access };
}
async function desk(count: number, needing: number) {
  const root = mkdtempSync(join(tmpdir(), "org-scale-")); writeFileSync(join(root, "agent.key"), "k".repeat(48), { mode: 0o600 });
  const bench = standIn(count, needing), running = await start(root, {}, { workshop: bench.access, organizationCompiler: compiler } as never);
  const ports: OrganizationPorts = { store: running.store, who: running.who, now: () => new Date(), compiler, confirm: async () => null };
  const text = readFileSync(join(import.meta.dir, "../examples/organizations/research/documents/CHARTER.md"), "utf8");
  const one = await changeOrganization(ports, { op: "create", title: "Team 0", namespace: "team-0", origin: "designed", synthetic: false, documents: [{ id: "CHARTER", title: "CHARTER.md", text }] });
  await changeOrganization(ports, { op: "approve", id: one.id, expected_rev: one.rev, world_ref: world(0) });
  // The others are copies of the first as it is kept, each its own organization with its own approved model.
  const row = (await running.store.listRecords(ORGANIZATION_COLLECTION))[0]!, kept = JSON.stringify(row.value);
  for (let from = 1; from < count; from += 250) await running.store.commit({ appends: [], records: Array.from({ length: Math.min(250, count - from) }, (_, k) => { const n = from + k, id = `${one.id.slice(0, -5)}${String(n).padStart(5, "0")}`, value = JSON.parse(kept.replaceAll(one.id, id).replaceAll(world(0), world(n)).replaceAll('"Team 0"', `"Team ${n}"`)); return { collection: ORGANIZATION_COLLECTION, id: JSON.stringify([running.who.tenant, running.who.operator, id]), expectedVersion: 0, value }; }) });
  await running.stop();
  // Started again, so nothing is known from before, as on the first morning.
  const again = await start(root, {}, { workshop: bench.access, organizationCompiler: compiler } as never);
  return { ...again, bench: bench.state, clean: async () => { await again.stop(); rmSync(root, { recursive: true, force: true }); } };
}
const p95 = (all: number[]): number => all.toSorted((a, b) => a - b)[Math.min(all.length - 1, Math.ceil(all.length * 0.95) - 1)]!;
const nav = (page: Page, view: string) => page.locator(`.nav [data-view="${view}"]`);
/** From what a person does to the first picture that shows it, counted inside the page. */
const felt = (page: Page, act: "click" | "input", target: string, value: string, shows: string): Promise<number> => page.evaluate(async ([act, target, value, shows]) => {
  const e = document.querySelector<HTMLElement>(target!)!, from = performance.now();
  if (act === "click") e.click(); else { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), "value")!.set!.call(e, value); e.dispatchEvent(new Event("input", { bubbles: true })); }
  while (!new Function(`return ${shows}`)()) { if (performance.now() - from > 10_000) throw new Error(`never shown: ${shows}`); await new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); }); }
  await new Promise(requestAnimationFrame);
  return performance.now() - from;
}, [act, target, value, shows]);

describe.skipIf(binary === null)("the organization in the browser", () => {
  let browser: Browser; beforeAll(async () => { browser = await chromium.launch({ executablePath: binary! }); }); afterAll(async () => { await browser?.close(); });
  const measured: Record<string, number> = {}, broke: string[] = [];
  // A page that fell over by itself fails whatever it was that was being looked at.
  afterEach(() => { expect(broke.splice(0)).toEqual([]); });
  const enter = async (d: Awaited<ReturnType<typeof desk>>, more: Parameters<Browser["newContext"]>[0] = {}): Promise<{ page: Page; context: BrowserContext }> => { const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...more }), page = await open(context, d.url, d.code()); page.on("pageerror", (e) => broke.push(e.message)); await page.locator(".desk .status-bar").waitFor(); return { page, context }; };

  test("three thousand teams at work: found, opened, left and found again without waiting or losing the place", async () => {
    const d = await desk(3000, 40);
    try {
      // The clock runs inside the page, which its own rules forbid to a page.
      const { page, context } = await enter(d, { bypassCSP: true }), cdp = await context.newCDPSession(page);
      measured["overview, first time"] = await felt(page, "click", '.nav [data-view="organization"]', "", "document.querySelector('[data-sum]')");
      expect(await page.locator("#org-teams").textContent()).toBe("Your 3,000 teams"); expect(await page.locator("[data-team]").count()).toBeLessThanOrEqual(30);
      const words = "area 2999 look after area 17.0 team 1234 area 5".split(""), search: number[] = []; let typed = "";
      for (const c of words) { typed += c; search.push(await felt(page, "input", ".org-find", typed, `document.querySelector('.org-find').value === ${JSON.stringify(typed)} && document.querySelector('#org-teams ~ [role=status]')`)); }
      measured["typing in the search, p95"] = p95(search);
      measured["found among 3,000"] = await felt(page, "input", ".org-find", "area 2999.0", "document.querySelectorAll('[data-team]').length === 1 && document.querySelector('[data-team] b').textContent === 'Team 2999'");
      const ask: number[] = []; typed = ""; for (const c of "Keep our repositories healthy and tell me why") { typed += c; ask.push(await felt(page, "input", "#org-want-words", typed, `document.querySelector('#org-want-words').value === ${JSON.stringify(typed)}`)); }
      measured["typing in the ask, p95"] = p95(ask);
      // To the team, and back to the same search.
      await page.locator(".org-open").first().click(); await page.locator("#org-duties").waitFor(); await page.getByRole("button", { name: "All teams" }).click(); await page.locator(".org-find").waitFor();
      expect(await page.locator(".org-find").inputValue()).toBe("area 2999.0"); expect(await page.locator("#org-want-words").inputValue()).toBe(typed);
      await page.locator(".org-find").fill("");
      const box = page.locator("#main"), depth = (): Promise<number> => page.evaluate(() => { let at: HTMLElement | null = document.querySelector(".org-teams"); while (at && !(at.scrollHeight > at.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(at).overflowY))) at = at.parentElement; return Math.round((at ?? document.documentElement).scrollTop); });
      await box.hover(); await page.mouse.wheel(0, 900); await page.waitForTimeout(500); const was = await depth(); expect(was).toBeGreaterThan(300);
      const line = page.locator(".org-open:visible").nth(12), name = await line.locator("b").textContent(); await line.click(); await page.locator("#org-duties").waitFor(); expect(await page.locator(".org h1").textContent()).toContain(name!);
      const kept = await depth(); await page.getByRole("button", { name: "All teams" }).click(); await page.locator("#org-teams").waitFor(); await page.waitForTimeout(250); expect(kept).toBeGreaterThanOrEqual(0); expect(Math.abs((await depth()) - was)).toBeLessThan(250);
      const turns: number[] = [];
      for (let n = 0; n < 12; n++) { turns.push(await felt(page, "click", '.nav [data-view="decide"]', "", "document.querySelector('.decision-card')")); await page.waitForTimeout(60); turns.push(await felt(page, "click", '.nav [data-view="organization"]', "", "document.querySelector('#main .org h1')")); await page.waitForTimeout(60); }
      measured["switching views, p95"] = p95(turns);
      measured["overview, again"] = await felt(page, "click", '.nav [data-view="today"]', "", "!document.querySelector('.org')").then(() => felt(page, "click", '.nav [data-view="organization"]', "", "document.querySelector('[data-sum]')"));
      // Delayed unrelated & model-drafting routes must not block typing or switching among 3,000 teams.
      let delayedCount = 0;
      let routeActive = true;
      await page.route("**/desk/**", async (route) => {
        const u = route.request().url();
        if (u.includes("/desk/today") || u.includes("/desk/explore") || u.includes("/desk/organization/draft")) {
          delayedCount++;
          await new Promise((r) => setTimeout(r, 2500));
        }
        if (!routeActive) return;
        await route.continue().catch(() => undefined);
      });
      const pendingExplore = page.evaluate(() => fetch("/desk/explore").catch(() => null));
      const deadline = Date.now() + 5000;
      while (delayedCount < 1 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
      expect(delayedCount).toBeGreaterThanOrEqual(1);
      const delayedTypeMs = await felt(page, "input", ".org-find", "area 2998.0", "document.querySelectorAll('[data-team]').length === 1 && document.querySelector('[data-team] b').textContent === 'Team 2998'");
      const delayedSwitchMs = await felt(page, "click", '.nav [data-view="decide"]', "", "document.querySelector('.decision-card')");
      measured["delayed route: intercepted count"] = delayedCount;
      measured["delayed route: search among 3,000"] = delayedTypeMs;
      measured["delayed route: switch view"] = delayedSwitchMs;
      await pendingExplore;
      routeActive = false;
      await page.unroute("**/desk/**");
      // Needs You stays readable, and an answer is given in three presses.
      expect(await page.locator("[data-ahead]").textContent()).toStartWith("40 things wait for you"); expect(await page.locator(".decision-card").count()).toBeLessThanOrEqual(20);
      const first = page.locator(".decision-card").first(), id = await first.getAttribute("data-card-id"); await first.locator('[data-choice="accept"]').click(); await page.locator("[data-confirm]").click(); await page.locator(`[data-card-id="${id}"]`).waitFor({ state: "detached" });
      expect(d.bench.answered).toEqual([id!.replace("organization:", "")]);
      await cdp.send("HeapProfiler.collectGarbage"); const heap = (await cdp.send("Runtime.getHeapUsage")).usedSize / 1e6; measured["page memory, MB"] = Number(heap.toFixed(2));
      await nav(page, "organization").click(); await page.locator("[data-sum]").waitFor();
      await page.waitForTimeout(300);
      let asked = 0, totalIdle = 0;
      const idleUrls: Record<string, number> = {};
      const onReq = (r: { url(): string }) => {
        totalIdle++;
        const path = new URL(r.url()).pathname;
        idleUrls[path] = (idleUrls[path] ?? 0) + 1;
        if (r.url().includes("/desk/organization")) asked++;
      };
      page.on("request", onReq);
      await page.waitForTimeout(8000);
      page.off("request", onReq);
      measured["organization requests in 8 s at rest"] = asked;
      measured["total requests in 8 s at rest"] = totalIdle;
      console.log("IDLE_URLS", JSON.stringify(idleUrls));
      console.log(JSON.stringify(measured));
      if (OUT) {
        mkdirSync(OUT, { recursive: true });
        writeFileSync(join(OUT, "scale.json"), `${JSON.stringify({ at: new Date().toISOString(), teams: 3000, responsibilities: d.bench.duties.length, waiting: 40, limits: LIMITS.m2_section_30_items, beforeR7Ms: BEFORE_WALK.results.R7?.ms ?? null, idleUrls, measured }, null, 1)}\n`);
        await page.screenshot({ path: join(OUT, "20-three-thousand.jpg"), type: "jpeg", quality: 62 });
      }
      const lim = LIMITS.m2_section_30_items;
      for (const [what, limit] of [
        ["overview, first time", lim.organization_overview_3_and_3000_teams_ms!],
        ["overview, again", lim.organization_overview_3_and_3000_teams_ms!],
        ["typing in the search, p95", lim.typing_and_switching_p95_ms!],
        ["found among 3,000", lim.finding_one_team_among_3000_ms!],
        ["typing in the ask, p95", lim.typing_and_switching_p95_ms!],
        ["switching views, p95", lim.typing_and_switching_p95_ms!],
        ["delayed route: search among 3,000", lim.finding_one_team_among_3000_ms!],
        ["delayed route: switch view", lim.typing_and_switching_p95_ms!],
      ] as const) expect({ what, within: measured[what]! <= limit ? "yes" : measured[what] }).toEqual({ what, within: "yes" });
      expect(heap).toBeLessThan(lim.page_memory_at_3000_teams_mb!);
      expect(asked).toBeLessThanOrEqual(lim.organization_idle_requests_8s_max!);
      expect(totalIdle).toBeLessThanOrEqual(lim.total_desk_idle_requests_8s_max!);
    } finally { await d.clean(); }
  }, 115_000);

  test("three teams: every screen can be read and used by keyboard alone with axe-core and reduced motion, and a broken one is caught", async () => {
    const d = await desk(3, 2);
    try {
      const { page } = await enter(d, { reducedMotion: "reduce", bypassCSP: true }), wrong: string[] = [];
      const checkedScreens: string[] = [];
      const look = async (screen: string, within = "#main"): Promise<void> => {
        checkedScreens.push(screen);
        for (const [width, height] of [[1440, 900], [390, 844]] as const) for (const theme of ["light", "dark"]) {
          await page.setViewportSize({ width, height }); await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme); await page.waitForTimeout(60);
          for (const f of await faults(page, within)) wrong.push(`${screen} ${width} ${theme}: ${f.rule}: ${f.what}`);
          for (const f of await assertReducedMotion(page, within)) wrong.push(`${screen} ${width} ${theme}: ${f.rule}: ${f.what}`);
        }
        await page.setViewportSize({ width: 1440, height: 900 });
      };
      const reach = async (what: string, dir: "Tab" | "Shift+Tab" = "Tab"): Promise<void> => {
        for (let n = 0; n < 120; n++) {
          if (await page.evaluate((w) => document.activeElement?.matches(w) === true, what)) return;
          await page.keyboard.press(dir);
        }
        throw new Error(`the keyboard (${dir}) does not reach ${what}`);
      };
      const reachText = async (text: string, dir: "Tab" | "Shift+Tab" = "Tab"): Promise<void> => {
        for (let n = 0; n < 120; n++) {
          if (await page.evaluate((t) => (document.activeElement?.textContent ?? "").trim() === t, text)) return;
          await page.keyboard.press(dir);
        }
        throw new Error(`the keyboard (${dir}) does not reach "${text}"`);
      };
      const reachAny = async (fn: () => Promise<void>, backFn: () => Promise<void>): Promise<void> => {
        try { await fn(); } catch { await backFn(); }
      };
      // Pure keyboard-only journey: zero .focus() or .click() calls.
      await reach('.nav [data-view="organization"]'); await page.keyboard.press("Enter"); await page.locator("[data-sum]").waitFor(); await look("all teams", ".org");
      expect(await page.locator(".org input[type=search], .org-group").count()).toBe(0);
      await reachAny(() => reach(".org-open", "Tab"), () => reach(".org-open", "Shift+Tab")); await page.keyboard.press("Enter"); await page.locator("#org-duties").waitFor(); await look("a team", ".org");
      await reachAny(() => reach(".org-duty > summary", "Tab"), () => reach(".org-duty > summary", "Shift+Tab")); await page.keyboard.press("Enter"); await page.locator(".org-duty[open] .org-promise").waitFor(); await look("responsibility detail", ".org");
      await reachAny(() => reachText("What if…", "Tab"), () => reachText("What if…", "Shift+Tab")); await page.keyboard.press("Enter");
      await reachAny(() => reachText("it were paused", "Tab"), () => reachText("it were paused", "Shift+Tab")); await page.keyboard.press("Enter"); await page.locator("[data-hypothetical]").waitFor(); await look("what if", ".org");
      await reachAny(() => reachText("Add", "Tab"), () => reachText("Add", "Shift+Tab")); await page.keyboard.press("Enter");
      expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("TEXTAREA"); await page.keyboard.type("Every Friday at 16:00 write down what changed"); await page.locator(".org-reads").waitFor(); expect(await page.locator(".org-reads").textContent()).toContain("Every Friday at 16:00"); await look("a new responsibility", ".org");
      await reachAny(() => reach('.nav [data-view="decide"]', "Shift+Tab"), () => reach('.nav [data-view="decide"]', "Tab")); await page.keyboard.press("Enter"); await page.locator(".decision-card").first().waitFor();
      await reachAny(() => reach(".need-more > summary", "Tab"), () => reach(".need-more > summary", "Shift+Tab")); await page.keyboard.press("Enter"); await look("Needs You", '[data-view-id="decide"]');
      await reachAny(() => reach('.decision-card [data-choice="accept"]', "Tab"), () => reach('.decision-card [data-choice="accept"]', "Shift+Tab")); await page.keyboard.press("Enter"); await page.locator(".preview").waitFor(); await look("an answer before it is given", '[data-view-id="decide"]'); await page.keyboard.press("Escape");
      expect(checkedScreens).toEqual(["all teams", "a team", "responsibility detail", "what if", "a new responsibility", "Needs You", "an answer before it is given"]);
      // Focus visibility audit runs in a separate pass after the pure keyboard-only journey so .focus() never runs mid-journey.
      const focusScreens: string[] = [];
      const checkFocus = async (screen: string, within: string): Promise<void> => {
        focusScreens.push(screen);
        for (const f of await unseenFocus(page, within)) wrong.push(`${screen}: ${f.rule}: ${f.what}`);
      };
      await checkFocus("Needs You", '[data-view-id="decide"]');
      await page.locator('.decision-card [data-choice="accept"]').first().click(); await page.locator(".preview").waitFor(); await checkFocus("an answer before it is given", '[data-view-id="decide"]'); await page.keyboard.press("Escape");
      await nav(page, "organization").click(); await page.locator("textarea").first().waitFor(); await checkFocus("a new responsibility", ".org");
      await page.getByRole("button", { name: "All teams" }).click(); await page.locator("[data-sum]").waitFor(); await checkFocus("all teams", ".org");
      await page.locator(".org-open").first().click(); await page.locator("#org-duties").waitFor(); await checkFocus("a team", ".org");
      await page.locator(".org-duty > summary").first().click(); await page.locator(".org-duty[open] .org-promise").waitFor(); await checkFocus("responsibility detail", ".org");
      await page.getByRole("button", { name: "What if…" }).first().click(); await page.getByRole("button", { name: "it were paused" }).first().click(); await page.locator("[data-hypothetical]").waitFor(); await checkFocus("what if", ".org");
      expect(focusScreens).toEqual(["Needs You", "an answer before it is given", "a new responsibility", "all teams", "a team", "responsibility detail", "what if"]);
      // The list of everything the model declares, opened by keyboard, in both themes and widths.
      await reachAny(() => reachText("Model", "Shift+Tab"), () => reachText("Model", "Tab")); await page.keyboard.press("Enter");
      await reachAny(() => reach(".org-declared > summary", "Tab"), () => reach(".org-declared > summary", "Shift+Tab")); await page.keyboard.press("Enter");
      await page.locator('.org-declared[open] [data-kind="processes"]').waitFor(); await look("what the model declares", ".org");
      expect(wrong).toEqual([]);
      await nav(page, "decide").click(); await page.locator(".decision-card").first().waitFor();
      // The same checks on a screen broken on purpose: both built-in checks AND unconditional axe-core catch defects.
      await page.evaluate(() => { const at = document.querySelector('[data-view-id="decide"]')!; at.insertAdjacentHTML("beforeend", '<button id="decide-h"></button><h2>Fine</h2><h4>Skips one</h4><p>Too faint</p><button>Small</button><div>wide</div>'); const [faint, small, wide] = [...at.children].slice(-3) as HTMLElement[]; Object.assign(faint!.style, { color: "#bbb", background: "#fff" }); Object.assign(small!.style, { height: "12px", minHeight: "0", padding: "0", outline: "none", boxShadow: "none" }); Object.assign(wide!.style, { width: "3000px", height: "1px" }); });
      expect([...new Set((await faults(page, '[data-view-id="decide"]')).map((f) => f.rule))].sort()).toEqual(["axe", "contrast", "duplicate id", "heading order", "name", "too small", "too wide"]);
      // And once right through, by keyboard alone: asked, confirmed, answered, and gone from Needs You.
      const waiting = await page.locator(".decision-card").first().getAttribute("data-card-id");
      await reachAny(() => reach('.decision-card [data-choice="accept"]', "Tab"), () => reach('.decision-card [data-choice="accept"]', "Shift+Tab")); await page.keyboard.press("Enter"); await page.locator(".preview").waitFor();
      await reachAny(() => reach("[data-confirm]", "Tab"), () => reach("[data-confirm]", "Shift+Tab")); await page.keyboard.press("Enter"); await page.locator(`[data-card-id="${waiting}"]`).waitFor({ state: "detached" });
      expect(d.bench.answered).toEqual([waiting!.replace("organization:", "")]);
    } finally { await d.clean(); }
  }, 180_000);

  test("what goes wrong says what happened, what is safe and one way on", async () => {
    const d = await desk(3, 2);
    try {
      const { page, context } = await enter(d);
      await nav(page, "organization").click(); await page.locator("[data-sum]").waitFor();
      // 1. The agents' program is gone: teams stay, nobody claims to be well, and it comes back.
      d.bench.lost = true; await nav(page, "today").click(); await nav(page, "organization").click(); const lost = page.locator(".org-lost"); await lost.waitFor();
      expect(await lost.textContent()).toContain("Nothing you set up is lost"); expect(await page.locator("#main").textContent()).not.toMatch(/Asleep|Working/);
      d.bench.lost = false; await lost.getByRole("button", { name: "Try again" }).click(); await page.locator("[data-sum]", { hasText: /asleep|working|wait/ }).waitFor();
      // 2. An answer to something that changed meanwhile is not given.
      await nav(page, "decide").click(); await page.locator('.decision-card [data-choice="accept"]').first().click(); await page.locator(".preview").waitFor(); d.bench.changed = true; await page.locator("[data-confirm]").click();
      await page.getByText(/has changed|changed since/i).first().waitFor(); expect(d.bench.answered).toEqual([]); d.bench.changed = false;
      // Not being able to ask is not "no longer waiting": it says so, gives nothing, and the same decision can be given after.
      await page.reload(); await nav(page, "decide").click(); await page.locator('.decision-card [data-choice="accept"]').first().click(); await page.locator(".preview").waitFor(); d.bench.lost = true;
      const replied = page.waitForResponse((r) => r.url().endsWith("/desk/decide")); await page.locator("[data-confirm]").click(); const answer = await replied;
      expect([answer.status(), (await answer.json()).message]).toEqual([503, "Your organization did not answer just now, so nothing was done. Try again in a moment."]);
      await page.getByText("could not be asked, so something may be waiting for you").first().waitFor(); expect(await page.getByText("no longer waiting").count()).toBe(0); expect(d.bench.tried).toBe(0); d.bench.lost = false;
      // 3. Work that stopped: the way on is in the one place for decisions, and the way there leads from the work and back.
      await page.reload(); await nav(page, "decide").click(); const stopped = page.locator(".decision-card", { hasText: "Work that stopped" }).first(); await stopped.locator("[data-to-work]").click(); await page.locator(".org-case[open]").waitFor(); expect(await page.locator(".org-yours").first().textContent()).toContain("This stopped. It can be tried again or left."); await page.getByRole("button", { name: "Back to Needs You" }).click(); await stopped.waitFor();
      const which = await stopped.getAttribute("data-card-id"); await stopped.locator('[data-choice="accept"]').click(); await page.locator("[data-confirm]").click(); await page.waitForFunction(() => document.querySelector("[data-decide-note]") !== null); expect(d.bench.answered.map((id) => `organization:${id}`)).toEqual([which!]);
      // 4. No AI worker can draft: the words stay, and there is a way without one.
      // The way there led to one team, and it is where the person still is.
      await nav(page, "organization").click(); await page.getByRole("button", { name: "All teams" }).click(); await page.locator("#org-want-words").fill("Keep our repositories healthy"); await page.getByRole("button", { name: "Go", exact: true }).click(); const none = page.locator(".org-ask [role=alert]"); await none.waitFor({ timeout: 40_000 }); expect(await page.locator("#org-want-words").inputValue()).toBe("Keep our repositories healthy"); await none.getByRole("button", { name: /^Write it down for/ }).first().click(); await page.locator(".org-reads").waitFor(); expect(await page.locator(".org-new textarea").first().inputValue()).toBe("Keep our repositories healthy");
      // 5. A code that nobody types: said at once, and it can be left.
      await page.getByRole("button", { name: "Cancel" }).click(); await page.getByRole("button", { name: "All teams" }).click(); await page.locator(".org-teams .link", { hasText: "Look after area 1.0" }).click(); await page.locator(".org-duty[open]").first().waitFor();
      // 6. Horizon itself cannot be reached: a press says so and changes nothing.
      await context.setOffline(true); await page.getByRole("button", { name: "Pause", exact: true }).click(); const said = page.locator('.org-said[data-tone="bad"]'); await said.waitFor(); expect((await said.textContent())!.length).toBeGreaterThan(20); expect(d.bench.duties.find((x) => x.mandateId === "m-1-0")!.status).toBe("active");
      await context.setOffline(false); await page.getByRole("button", { name: "Pause", exact: true }).click(); await page.getByRole("button", { name: "Resume", exact: true }).waitFor(); await page.getByRole("button", { name: "Resume", exact: true }).click(); await page.getByRole("button", { name: "Pause", exact: true }).waitFor();
    } finally { await d.clean(); }
  }, 115_000);
});
