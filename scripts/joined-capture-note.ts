/**
 * S1 joined run (#78, T24): both products as separate processes, one Chromium, one operator.
 *   bun run scripts/joined-capture-note.ts --workbench DIR --baseline-horizon DIR --out DIR [--only create-pointer]
 * Four runs in clean data homes: create and edit, each by pointer and by keyboard alone. After the save both products
 * restart, the page has changed and 20 later captures were kept; then the exact observation is opened again from Desk.
 * The oracles are in .agents/prereg/horizon/S1-CAPTURE-NOTE.prereg.yaml. No model is called. Any oracle that fails ends
 * the run with exit code 1; the evidence is kept.
 */
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Locator, type Page } from "playwright-core";
import { horizonDocument, writeConfig } from "../test/support/config.ts";

const PARAGRAPH = "The harbour gauge read 2.31 metres at 06:40, eleven centimetres above the forecast, and the lower gate was still open.";
const NEAR_COPY = "The harbour gauge read 2.31 metres at 06:40, twelve centimetres above the forecast, and the lower gate was still open.";
const DRIFTED = "The harbour gauge read 2.13 metres at 06:40, eleven centimetres above the forecast, and the lower gate was still open.";
const TITLE = "Harbour log for the joined run";
const WORDS = "Check the lower gate before the next tide.";
const SECOND_WORDS = "Compare the two readings of the lower gate.";
const LEGACY_WORDS = "Written before notes had a source.";
const CASE = { ref: "case:s1-harbour", purpose: "Harbour watch" };
const OTHER_CASE = { ref: "case:s1-unrelated", purpose: "Unrelated errand" };
const LATER = 20;

const sha = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
const arg = (name: string): string | undefined => { const i = process.argv.indexOf(`--${name}`); return i === -1 ? undefined : process.argv[i + 1]; };
function need(name: string): string {
  const value = arg(name);
  if (!value) throw new Error(`--${name} DIR is needed`);
  return resolve(value);
}

interface Check { readonly name: string; readonly ok: boolean; readonly seen?: unknown }
interface Child { readonly proc: ReturnType<typeof Bun.spawn>; readonly lines: string[]; readonly url: string; readonly code?: string }
type Mode = "pointer" | "keyboard";

async function startChild(cwd: string, cmd: string[], env: Record<string, string>, ready: (line: string) => { url: string; code?: string } | null): Promise<Child> {
  const proc = Bun.spawn(cmd, { cwd, env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  const lines: string[] = [];
  let found: { url: string; code?: string } | null = null;
  const read = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
    let rest = "";
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      const parts = (rest + decoder.decode(chunk, { stream: true })).split("\n");
      rest = parts.pop() ?? "";
      for (const line of parts) { lines.push(line); found ??= ready(line); }
    }
  };
  void read(proc.stdout as ReadableStream<Uint8Array>);
  void read(proc.stderr as ReadableStream<Uint8Array>);
  const until = Date.now() + 90_000;
  while (found === null) {
    if (proc.exitCode !== null || Date.now() > until) throw new Error(`${cmd.join(" ")} did not start:\n${lines.slice(-15).join("\n")}`);
    await Bun.sleep(100);
  }
  return { proc, lines, ...(found as { url: string; code?: string }) };
}
async function stopChild(child: Child): Promise<void> {
  child.proc.kill("SIGTERM");
  await Promise.race([child.proc.exited, Bun.sleep(20_000)]);
  if (child.proc.exitCode === null && child.proc.signalCode === null) throw new Error("a product did not stop within 20 seconds");
}

/** One person at the screen. By keyboard alone, everything is reached with Tab and pressed with Enter. */
class Hand {
  steps = 0;
  constructor(readonly page: Page, readonly mode: Mode) {}
  async reach(target: Locator): Promise<void> {
    await target.waitFor({ state: "visible", timeout: 20_000 });
    const on = (): Promise<boolean> => target.evaluate((el) => el === document.activeElement);
    for (let i = 0; i < 250; i += 1) {
      if (await on()) return;
      // Two places use Tab themselves and name their way out: F6 leaves the page in Workbench, Esc leaves Desk's box.
      const own = await this.page.evaluate(() => { const e = document.activeElement; return e?.classList.contains("browser-canvas") && !e.getAttribute("aria-label")?.includes("arrow keys") ? "F6" : e?.tagName === "TEXTAREA" && e.closest('form[aria-label="Composer"]') ? "Escape" : null; });
      if (own !== null) await this.page.keyboard.press(own);
      await this.page.keyboard.press("Tab");
    }
    const seen: string[] = [];
    for (let i = 0; i < 40; i += 1) { await this.page.keyboard.press("Tab"); seen.push(await this.page.evaluate(() => { const e = document.activeElement as HTMLElement; return `${e.tagName}:${(e.getAttribute("aria-label") ?? e.innerText ?? "").slice(0, 24)}`; })); }
    throw new Error(`not reachable by keyboard: ${target}; Tab goes ${[...new Set(seen)].join(" > ")}`);
  }
  async press(target: Locator): Promise<void> {
    this.steps += 1;
    if (this.mode === "pointer") return target.click({ timeout: 20_000 });
    await this.reach(target);
    await this.page.keyboard.press("Enter");
  }
  async write(target: Locator, text: string): Promise<void> {
    this.steps += 1;
    if (this.mode === "pointer") await target.click({ timeout: 20_000 });
    else await this.reach(target);
    await this.page.keyboard.press("ControlOrMeta+a");
    await this.page.keyboard.insertText(text);
  }
}

async function run(browser: Browser, dirs: { workbench: string; horizon: string; baseline: string }, kind: "create" | "edit", mode: Mode) {
  const name = `${kind}-${mode}`;
  const checks: Check[] = [];
  const check = (what: string, ok: boolean, seen?: unknown): void => { checks.push({ name: what, ok, ...(ok || seen === undefined ? {} : { seen }) }); if (!ok) console.log(`  ${name}: NOT ${what}`, seen ?? ""); };
  const home = mkdtempSync(join(tmpdir(), `s1-${name}-`));
  const data = join(home, "data");
  const project = join(home, "project");
  for (const dir of [data, project, join(home, "horizon")]) mkdirSync(dir, { recursive: true });
  await Bun.$`git init -q ${project}`.quiet();
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "", HOME: home, LANG: "C.UTF-8", TMPDIR: process.env.TMPDIR ?? tmpdir(), USER: "s1-capture",
    XDG_DATA_HOME: data, AGENT_BROWSER_EXECUTABLE_PATH: chromiumPath(), AGENT_BROWSER_SOCKET_DIR: mkdtempSync("/tmp/s1-"), // a socket path has at most 103 bytes
     COGNATE_WORKBENCH_HOME: join(data, "cognate-workbench"), XDG_STATE_HOME: join(home, "state"), XDG_CONFIG_HOME: join(home, "config"), XDG_CACHE_HOME: process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"),
    ...(process.env.PLAYWRIGHT_BROWSERS_PATH ? { PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH } : {}),
  };

  // The page being read. After the save it is another text at the same address.
  let drifted = false;
  const site = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => {
    const all = [drifted ? DRIFTED : PARAGRAPH, NEAR_COPY, ...Array.from({ length: LATER }, (_, i) => `A later entry in the log, number ${i + 1}.`)];
    return new Response(`<!doctype html><title>${TITLE}</title><style>body{margin:0;font:14px sans-serif}p{margin:0;height:50px;padding:5px 10px;box-sizing:border-box}</style>${all.map((p) => `<p>${p}</p>`).join("")}`, { headers: { "content-type": "text/html; charset=utf-8" } });
  } });
  const address = `http://127.0.0.1:${site.port}/`;

  const keyPath = join(data, "secrets", "workbench.key");
  const storePath = join(home, "horizon", "app.sqlite");
  const freePort = (): number => { const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() }); const port = s.port!; s.stop(true); return port; };
  const wbPort = freePort();
  const configPath = await writeConfig(join(home, "horizon", "horizon.toml"), { ...horizonDocument({ storePath, secretPath: join(home, "horizon", "launch.secret") }), workshop: { url: `http://127.0.0.1:${wbPort}`, key_path: keyPath } });
  const hzEnv = { ...env, HORIZON_CONFIG: configPath, HORIZON_STORE: storePath, HORIZON_SECRET_FILE: join(home, "horizon", "launch.secret"), HORIZON_AGENT_KEY_FILE: join(home, "horizon", "agent.key") };
  const startHorizon = (): Promise<Child> => startChild(dirs.horizon, ["bun", "src/main.ts", "serve", "--desktop", "--data", join(home, "horizon"), "--port", "0"], hzEnv, (line) => { const at = line.indexOf('{"url"'); return at === -1 ? null : (JSON.parse(line.slice(at)) as { url: string; code: string }); });
  const startWorkbench = async (): Promise<Child> => {
    const child = await startChild(dirs.workbench, ["bun", "src/cli.ts", "start"], { ...env, PORT: String(wbPort) }, () => ({ url: `http://127.0.0.1:${wbPort}` }));
    for (let i = 0; ; i += 1) {
      if (await fetch(`${child.url}/health`).then((r) => r.ok, () => false)) return child;
      if (i > 900 || child.proc.exitCode !== null) throw new Error(`Workbench did not start:\n${child.lines.slice(-15).join("\n")}`);
      await Bun.sleep(100);
    }
  };
  const invoke = async (wb: Child, capability: string, input: unknown): Promise<unknown> => {
    const token = /"(wbs1\.[^"]+)"/.exec(await (await fetch(`${wb.url}/app.js`)).text())?.[1];
    const response = await fetch(`${wb.url}/cognate.v1.RuntimeService/Invoke`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ capability, input }) });
    if (!response.ok) throw new Error(`${capability}: ${response.status} ${await response.text()}`);
    return response.json();
  };

  // Seeded with the released code: two cases, and a note from before notes had sources.
  const seeded = Bun.spawnSync(["bun", "-e", `
    const { createApplication } = await import(${JSON.stringify(join(dirs.baseline, "src/app.ts"))});
    const { saveNote } = await import(${JSON.stringify(join(dirs.baseline, "src/capabilities/notes.ts"))});
    const app = await createApplication(); const store = app.runtime.runtime.store; const who = { tenant: app.caller.tenant, operator: app.caller.actor.id };
    for (const c of ${JSON.stringify([CASE, OTHER_CASE])}) await store.commit({ appends: [], records: [{ collection: "horizon-cases", id: c.ref, expectedVersion: 0, value: { case_ref: c.ref, purpose: c.purpose, opened_at: new Date(c.ref === ${JSON.stringify(CASE.ref)} ? Date.now() : Date.now() - 86400000).toISOString(), ...who } }] });
    const note = await saveNote(store, { ...who, input: { body: ${JSON.stringify(LEGACY_WORDS)}, case_ref: ${JSON.stringify(CASE.ref)} }, now: new Date(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    await app.close(); console.log("SEEDED " + JSON.stringify({ ...who, note_id: note.note_id })); process.exit(0);`], { cwd: dirs.baseline, env: { ...hzEnv, HORIZON_CONFIG: await baselineConfig(dirs.baseline, configPath) } });
  const seedLine = seeded.stdout.toString().split("\n").find((l) => l.startsWith("SEEDED "));
  if (!seedLine) throw new Error(`seeding with the released Horizon failed:\n${seeded.stderr.toString().slice(-1500)}`);
  const who = JSON.parse(seedLine.slice(7)) as { tenant: string; operator: string; note_id: string };

  const requests: string[] = [];
  const logged: string[] = [];
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const children = new Set<Child>();
  const up = async (start: () => Promise<Child>): Promise<Child> => { const child = await start(); children.add(child); return child; };
  const down = async (child: Child): Promise<void> => { children.delete(child); await stopChild(child); logged.push(...child.lines); };
  try {
    let workbench = await up(startWorkbench);
    for (const step of ["notice", "apikey"]) await invoke(workbench, "onboarding.dismiss", { step });
    await invoke(workbench, "workspace.select", { path: project });
    await invoke(workbench, "identity.connectHorizon", {});
    const captureKey = readFileSync(join(data, "secrets", "workbench-capture.key"), "utf8").trim();
    let horizon = await up(startHorizon);

    const inWorkbench = async (): Promise<Page> => {
      const page = await context.newPage();
      page.on("request", (r) => requests.push(`${r.url()} ${JSON.stringify(r.headers())} ${r.postData() ?? ""}`));
      await page.goto(workbench.url);
      return page;
    };
    const wbPage = await inWorkbench();
    const wbHand = new Hand(wbPage, mode);
    await wbHand.press(wbPage.getByRole("button", { name: "Show browser" }));
    const canvas = wbPage.locator(".browser-canvas");
    const painted = (): Promise<unknown> => wbPage.waitForFunction(() => { const c = document.querySelector(".browser-canvas"); return c instanceof HTMLCanvasElement && c.width >= 640; }, undefined, { timeout: 30_000 });
    await painted();
    const bar = wbPage.getByRole("textbox", { name: "Browser address" });
    await wbHand.write(bar, address);
    await wbPage.keyboard.press("Enter");
    await wbPage.getByText(TITLE).first().waitFor({ timeout: 5_000 }).catch(() => {});
    await Bun.sleep(1_500);
    const inspect = wbPage.getByRole("button", { name: "Inspect", exact: true });
    await wbHand.press(inspect);
    await Bun.sleep(500);
    const keep = wbPage.getByRole("button", { name: "Keep for a Desk note" });
    const reference = wbPage.getByRole("textbox", { name: "Reference for Desk" });
    const held = wbPage.locator(".browser-keep blockquote");

    /** Paragraph `index` of the page; `from` is the one selected before it, for the arrow keys. */
    const capture = async (index: number, from: number, text: string, hand: Hand): Promise<string> => {
      if (hand.mode === "pointer") {
        const box = (await canvas.boundingBox())!;
        const size = await canvas.evaluate((c) => ({ w: (c as HTMLCanvasElement).width, h: (c as HTMLCanvasElement).height }));
        const scale = Math.min(box.width / size.w, box.height / size.h);
        await canvas.click({ position: { x: (box.width - size.w * scale) / 2 + 60 * scale, y: (box.height - size.h * scale) / 2 + (index * 50 + 15) * scale } });
      } else {
        await hand.reach(canvas);
        for (let i = from; i < index; i += 1) await wbPage.keyboard.press("ArrowDown");
      }
      hand.steps += 1;
      await held.filter({ hasText: text }).waitFor({ timeout: 15_000 });
      if (hand.mode === "keyboard") { await wbPage.keyboard.press("Enter"); await wbPage.keyboard.press("Enter"); hand.steps += 1; }
      else await hand.press(keep);
      await reference.waitFor({ state: "visible", timeout: 15_000 });
      return reference.inputValue();
    };
    const started = Date.now();
    const first = await capture(0, -1, PARAGRAPH, wbHand);
    check("the reference ends with the digest of the paragraph's bytes", first.endsWith(`/${sha(PARAGRAPH)}`), first);
    const captured = Date.now() - started;
    const wbSteps = wbHand.steps;

    const deskAt = (path: string): string => { const url = new URL(path, horizon.url); url.hostname = "localhost"; return url.href; }; // where a passkey belongs
    const inDesk = async (): Promise<{ page: Page; hand: Hand }> => {
      const page = await context.newPage();
      page.on("request", (r) => requests.push(`${r.url()} ${JSON.stringify(r.headers())} ${r.postData() ?? ""}`));
      page.on("response", (r) => void r.text().then((t) => { if (t.includes(captureKey)) requests.push(`RESPONSE HAS KEY ${captureKey}`); }, () => {}));
      await page.goto(deskAt("/desk"));
      const hand = new Hand(page, mode);
      const box = page.getByLabel("Pairing code");
      if (await box.waitFor({ state: "visible", timeout: 5_000 }).then(() => true, () => false)) { await hand.write(box, horizon.code!); await page.keyboard.press("Enter"); }
      await page.getByRole("button", { name: CASE.purpose }).first().waitFor({ timeout: 20_000 });
      return { page, hand };
    };
    const desk = await inDesk();
    // The operator's passkey, through Desk's own page. The browser's virtual authenticator holds it.
    const setup = await context.newPage();
    const cdp = await context.newCDPSession(setup);
    await cdp.send("WebAuthn.enable", { enableUI: false });
    await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
    await setup.goto(deskAt("/desk/remote"));
    await setup.locator("#enrol-passkey").click();
    for (let i = 0; i < 150 && !readStore(storePath).some((row) => row.collection === "horizon-remote-audit" && row.value.includes("operator_enroll")); i += 1) await Bun.sleep(100);
    await setup.close();
    const deskSeed = readStore(storePath);
    const operators = deskSeed.filter((row) => row.collection === "identity-operators").map((row) => JSON.parse(row.value) as Record<string, any>);
    const seedOf = (collection: string): Record<string, any>[] => deskSeed.filter((row) => row.collection === collection).map((row) => JSON.parse(row.value) as Record<string, any>);
    const devices = seedOf("identity-devices").filter((device) => device.operatorId === operators[0]?.operatorId);
    check("the operator is a durable active actor with an enrolled passkey", operators.length === 1 && operators[0]!.status === "active" && seedOf("identity-credentials").some((one) => devices.some((device) => device.id === one.deviceId)));
    const button = (page: Page, label: string | RegExp): Locator => page.getByRole("button", { name: label }).first();
    /** From the filled form to the saved note; what the confirmation showed is checked before it is given. */
    const saveSourced = async (hand: Hand, ref: string, words: string, paragraph: string, goesTo: RegExp): Promise<{ confirmation_id: string; draft: Record<string, unknown> }> => {
      const { page } = hand;
      await hand.write(page.getByLabel("Reference from Workbench"), ref);
      await hand.write(page.getByLabel("Your words"), words);
      await hand.press(button(page, "Look at source and note"));
      const confirm = page.locator("[data-source-confirm]");
      await confirm.waitFor({ timeout: 15_000 });
      const shown = await confirm.innerText();
      check("one confirmation shows source, case, note and words together", [paragraph, TITLE, address, CASE.purpose, words].every((part) => shown.includes(part)) && goesTo.test(shown), shown);
      const sent = page.waitForRequest((q) => q.url().endsWith("/desk/source/save"));
      await hand.press(button(page, "Save with this source"));
      const body = (await sent).postDataJSON() as { confirmation_id: string; draft: Record<string, unknown> };
      await confirm.waitFor({ state: "detached", timeout: 15_000 });
      return body;
    };
    const post = (page: Page, path: string, body: unknown): Promise<{ status: number; body: Record<string, any> }> =>
      page.evaluate(async ([to, what]) => { const q = await fetch(to as string, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(what) }); return { status: q.status, body: await q.json() }; }, [path, body] as const);
    const openNote = async (hand: Hand, words: string): Promise<void> => {
      const item = hand.page.getByRole("list", { name: /^Notes for/ }).getByRole("listitem").filter({ hasText: words });
      await item.waitFor({ timeout: 15_000 });
      if (hand.mode === "pointer") await item.getByRole("article").click();
      else {
        // The desk's own keys: J goes down the list, Enter looks at the item.
        for (let i = 0; i < 12 && !(await item.innerText()).includes("Current item"); i += 1) { await hand.page.keyboard.press("j"); await Bun.sleep(60); }
        await hand.page.keyboard.press("Enter");
      }
      hand.steps += 1;
      await hand.page.locator('[data-selected="note"]').filter({ hasText: words }).waitFor({ timeout: 10_000 });
    };

    const saving = Date.now();
    const saves: { confirmation_id: string; draft: Record<string, unknown> }[] = [];
    let second = "";
    if (kind === "create") {
      await desk.hand.press(button(desk.page, new RegExp(`^${CASE.purpose}`)));
      await desk.hand.press(button(desk.page, "New note from Workbench"));
      saves.push(await saveSourced(desk.hand, first, WORDS, PARAGRAPH, /A new note/));
    } else {
      await openNote(desk.hand, LEGACY_WORDS);
      await desk.hand.press(button(desk.page, "Give it a source"));
      saves.push(await saveSourced(desk.hand, first, WORDS, PARAGRAPH, /wording 1\b/));
    }
    const linked = { steps: wbSteps + desk.hand.steps, ms: captured + Date.now() - saving };
    if (kind === "edit") {
      second = await capture(1, 0, NEAR_COPY, wbHand);
      check("the near copy has a digest and a capture of its own", second.endsWith(`/${sha(NEAR_COPY)}`) && second !== first);
      await desk.page.bringToFront();
      await desk.page.locator('[data-selected="note"]').filter({ hasText: WORDS }).waitFor({ timeout: 10_000 });
      await desk.hand.press(button(desk.page, "New wording with another source"));
      saves.push(await saveSourced(desk.hand, second, SECOND_WORDS, NEAR_COPY, /wording 2\b/));
    }

    // The same requests again, twice at once: the same receipts, nothing saved twice.
    const before = readStore(storePath);
    for (const save of saves) {
      const [a, b] = await Promise.all([post(desk.page, "/desk/source/save", save), post(desk.page, "/desk/source/save", save)]);
      const read = await post(desk.page, "/desk/source/receipt", { confirmation_id: save.confirmation_id });
      check("a repeated request returns the receipt that is already there", a.status === 200 && JSON.stringify(a.body.receipt) === JSON.stringify(b.body.receipt) && JSON.stringify(a.body.receipt) === JSON.stringify(read.body.receipt), [a, b, read]);
    }
    const mixed = await post(desk.page, "/desk/source/save", { ...saves[0]!, draft: { ...saves[0]!.draft, case_ref: OTHER_CASE.ref } });
    const swapped = await post(desk.page, "/desk/source/save", { ...saves[0]!, draft: { ...saves[0]!.draft, reference: second || first.replace(sha(PARAGRAPH), sha(NEAR_COPY)) } });
    check("another case or another capture under the same confirmation is refused", mixed.status === 400 && swapped.status === 400, [mixed, swapped]);
    check("repeats and refusals changed nothing", JSON.stringify(readStore(storePath)) === JSON.stringify(before));

    // Later captures push the first one out of the recent list, the page changes, and both products restart.
    await wbPage.bringToFront();
    const later = new Hand(wbPage, "keyboard");
    let at = mode === "pointer" ? (kind === "edit" ? 1 : 0) : kind === "edit" ? 1 : 0;
    for (let i = 0; i < LATER; i += 1) { await capture(2 + i, at, `number ${i + 1}.`, later); at = 2 + i; }
    // Workbench lists no captures: it holds the newest one. What was linked is neither held nor shown any more.
    const shownNow = `${await reference.inputValue()}\n${await wbPage.content()}`;
    check("after the later captures Workbench neither holds nor shows a linked one", LATER >= 20 && [first, second].every((one) => one === "" || !shownNow.includes(one)));
    drifted = true;
    await wbPage.close();
    await desk.page.close();
    await down(workbench);
    await down(horizon);
    workbench = await up(startWorkbench);
    horizon = await up(startHorizon);

    const again = await inDesk();
    const lastWords = kind === "create" ? WORDS : SECOND_WORDS;
    await openNote(again.hand, lastWords);
    // `ref` is the whole reference: a wording may show several sources, each with its own words.
    const openSourceOf = async (rev: number, ref: string, text: string): Promise<void> => {
      const place = again.page.locator(`[data-source-rev="${rev}"][data-source="${ref.split("/")[2]}"]`).first();
      await again.hand.press(place.getByRole("button", { name: "Open the source" }));
      await place.locator("blockquote").waitFor({ timeout: 15_000 });
      check(`after the restarts wording ${rev} opens the ${ref === first ? "first" : "second"} source's own paragraph, byte for byte`, sha((await place.locator("blockquote").textContent())!) === sha(text));
      const live = place.getByRole("link", { name: "Open the page as it is now" });
      check("the live page is a separate control", (await live.getAttribute("href")) === address);
    };
    await openSourceOf(kind === "create" ? 1 : 3, first, PARAGRAPH);
    // The wording saved last keeps the source it had before and names the new one beside it.
    if (kind === "edit") await openSourceOf(3, second, NEAR_COPY);
    const pinsBefore = readStore(storePath);
    const [livePage] = await Promise.all([context.waitForEvent("page"), again.hand.press(again.page.getByRole("link", { name: "Open the page as it is now" }).first())]);
    await livePage.waitForLoadState();
    check("the live page shows its present text, and opening it changes no note and no pin", (await livePage.locator("p").first().textContent()) === DRIFTED && JSON.stringify(readStore(storePath)) === JSON.stringify(pinsBefore));
    await livePage.close();
    if (kind === "edit") {
      await again.hand.press(button(again.page, /^Earlier wording/));
      await openSourceOf(2, first, PARAGRAPH);
      check("wording 2 shows only the source it was saved with", (await again.page.locator(`[data-source-rev="2"][data-source="${second.split("/")[2]}"]`).count()) === 0);
    }

    // Read again from Workbench's own exact read, and checked from the bytes.
    for (const [ref, text] of [[first, PARAGRAPH], ...(second ? [[second, NEAR_COPY]] : [])] as [string, string][]) {
      const [runId, browserSessionId, captureId, digest] = ref.slice("workbench-capture:".length).split("/") as [string, string, string, string];
      const ask = (key: string): Promise<Response> => fetch(`${workbench.url}/capture/read`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ runId, browserSessionId, captureId, digest: `sha256:${digest}` }) });
      const got = (await (await ask(captureKey)).json()) as Record<string, string>;
      check("Workbench's record has the ids, the bytes and no other field", got.runId === runId && got.browserSessionId === browserSessionId && got.captureId === captureId && sha(got.text ?? "") === sha(text) && got.url === address && got.title === TITLE && Object.keys(got).sort().join() === "browserSessionId,captureId,digest,observedAt,runId,text,title,url", got);
      check("without the capture key nothing is read", (await ask("wbc1.no-such-key")).status === 401);
    }

    // The source is taken away; the person's own words are not.
    const companion = JSON.parse(readFileSync(join(data, "secrets", "workbench-capture.key.json"), "utf8")) as { sessionId: string };
    await invoke(workbench, "identity.session.revoke", { sessionId: companion.sessionId });
    const gone = await post(again.page, "/desk/source/open", { note_id: (await post(again.page, "/desk/source/receipt", { confirmation_id: saves[0]!.confirmation_id })).body.receipt.note_id, rev: kind === "create" ? 1 : 2 });
    const repeat = await post(again.page, "/desk/source/save", saves[0]);
    check("after the source is revoked: a reason instead of the paragraph, and still the receipt", gone.body.ok === false && repeat.status === 200 && ![PARAGRAPH, TITLE, address].some((t) => JSON.stringify([gone.body, repeat.body]).includes(t)), [gone, repeat]);
    await again.page.reload();
    await openNote(new Hand(again.page, "pointer"), lastWords);
    check("the note keeps its own words", (await again.page.locator('[data-selected="note"]').innerText()).includes(lastWords));

    // Horizon's store, read directly after it stopped.
    await again.page.close();
    await down(horizon);
    const rows = readStore(storePath);
    const of = (collection: string): Record<string, any>[] => rows.filter((row) => row.collection === collection).map((row) => JSON.parse(row.value) as Record<string, any>);
    const seedRows = new Set(deskSeed.map((row) => `${row.collection} ${row.id}`));
    const revisions = of("horizon-note-revisions").filter((row) => row.source !== undefined).sort((a, b) => a.rev - b.rev);
    const receipts = of("horizon-source-receipts");
    const placed = of("horizon-note-placements").filter((row) => row.kind === "case" && row.note_id === revisions[0]?.note_id);
    const activity = rows.filter((row) => row.collection === "horizon-conversation" && row.value.includes("Saved with a source on"));
    const expected = [first, ...(second ? [second] : [])];
    check("one revision, pin, activity entry and receipt for each save, on the chosen case", revisions.length === expected.length && receipts.length === expected.length && activity.length === expected.length && placed.length === 1 && placed[0]!.ref === CASE.ref && revisions.every((row, i) => expected[i]!.includes(`/${row.source.capture_ref}/`) && row.source.content_digest === `sha256:${expected[i]!.split("/").at(-1)}`), { revisions, receipts, placed, activity: activity.length });
    const grown = [...new Set(rows.filter((row) => !seedRows.has(`${row.collection} ${row.id}`)).map((row) => row.collection))].sort();
    check("only notes, activity, confirmations and receipts were added", grown.every((name) => /^horizon-(note|tag|conversation|source|desk-tags)/.test(name)), grown);

    // What must be nowhere: the paragraph, its title and address, and the capture key.
    const secrets = { paragraph: PARAGRAPH, "near copy": NEAR_COPY, title: TITLE, address, "capture key": captureKey };
    for (const [what, value] of Object.entries(secrets)) {
      const files = filesUnder(join(home, "horizon")).filter((path) => readFileSync(path).includes(value));
      const logs = logged.filter((line) => line.includes(value));
      check(`the ${what} is in no Horizon file and in no log of either product`, files.length === 0 && logs.length === 0, { files, logs: logs.slice(0, 2) });
    }
    check("the capture key is in no browser request or response", !requests.some((entry) => entry.includes(captureKey)));
    check("nothing was sent to an agent, and no provider credential was present", agentSends(requests) === 0 && !Object.keys(env).some((key) => /API_KEY|TOKEN|SECRET/.test(key)));

    // The same task by hand, in the same Desk: copy the paragraph and its address into a note.
    horizon = await up(startHorizon);
    const manual = await inDesk();
    manual.hand.steps = 4; // select and copy the paragraph, then the address: counted, not performed
    const byHand = Date.now();
    await manual.hand.write(manual.page.getByRole("textbox", { name: "Write" }), `${PARAGRAPH} ${address}`);
    await manual.hand.press(button(manual.page, "Save note"));
    await manual.page.getByRole("list", { name: /^Notes for/ }).getByText(PARAGRAPH.slice(0, 40)).waitFor({ timeout: 10_000 });
    const readings = readStore(storePath).filter((row) => row.collection === "horizon-note-revisions").map((row) => String((JSON.parse(row.value) as Record<string, any>).body));
    const pageNow = await (await fetch(address)).text();
    const opened = checks.filter((one) => one.name.endsWith("source's own paragraph, byte for byte"));
    const openedAll = opened.length === (kind === "edit" ? 3 : 1) && opened.every((one) => one.ok);
    check("each source of each wording was opened", openedAll);
    const comparison = { linked, manual: { steps: manual.hand.steps, ms: Date.now() - byHand, copied_steps_not_performed: 4 }, manual_paragraph_equal: readings.includes(`${PARAGRAPH} ${address}`), address_in_the_manual_note_shows_the_paragraph: pageNow.includes(PARAGRAPH), linked_note_opened_the_paragraph: openedAll };
    return { name, checks, comparison, shape: { revision: Object.keys(revisions[0] ?? {}).sort(), receipt: Object.keys(receipts[0] ?? {}).sort() } };
  } catch (error) {
    // What the person would have seen, for whoever looks into it. Only in the run's own folder.
    for (const [i, page] of context.pages().entries()) {
      writeFileSync(join(home, `failed-${i}.txt`), await page.locator("body").ariaSnapshot().catch(() => "(page gone)"));
      await page.screenshot({ path: join(home, `failed-${i}.png`) }).catch(() => {});
    }
    console.log(`  ${name} stopped; see ${home}`);
    throw error;
  } finally {
    await context.close();
    for (const child of children) await stopChild(child).catch(() => child.proc.kill("SIGKILL"));
    await site.stop(true);
    writeFileSync(join(home, "checks.json"), JSON.stringify(checks, null, 1));
  }
}

interface Row { readonly collection: string; readonly id: string; readonly version: number; readonly value: string }
/** Horizon's records as they are in the file, without Horizon's code. */
function readStore(path: string): Row[] {
  const db = new Database(path, { readonly: true });
  try {
    return db.query("SELECT collection, id, version, value FROM records WHERE collection NOT IN ('horizon-desk-sessions') ORDER BY collection, id").all() as Row[];
  } finally {
    db.close();
  }
}
function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? filesUnder(join(dir, entry.name)) : entry.isFile() ? [join(dir, entry.name)] : []));
}
/** Messages to an agent in the screens' own traffic. */
const agentSends = (requests: readonly string[]): number => requests.filter((entry) => /run\.start|conversation\.send|\/desk\/ask/.test(entry)).length;

/** The newest headless Chromium that Playwright installed here, whichever release of Playwright asked for it. */
function chromiumPath(): string {
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), ".cache", "ms-playwright");
  for (const entry of readdirSync(cache).filter((name) => name.startsWith("chromium_headless_shell-")).sort().reverse()) {
    const path = join(cache, entry, "chrome-headless-shell-linux64", "chrome-headless-shell");
    if (statSync(path, { throwIfNoEntry: false })?.isFile()) return path;
  }
  throw new Error(`no headless Chromium under ${cache}`);
}

/** The released Horizon pins its own world; everything else is the run's configuration. */
async function baselineConfig(baseline: string, configPath: string): Promise<string> {
  const { PINNED_WORLD_REF } = (await import(join(baseline, "test/support/config.ts"))) as { PINNED_WORLD_REF: string };
  const path = `${configPath}.baseline.toml`;
  writeFileSync(path, readFileSync(configPath, "utf8").replace(/^world_ref = .*$/m, `world_ref = "${PINNED_WORLD_REF}"`));
  return path;
}

const dirs = { workbench: need("workbench"), horizon: resolve(import.meta.dir, ".."), baseline: need("baseline-horizon") };
const browser = await chromium.launch({ headless: true, executablePath: chromiumPath() });
const out = need("out");
mkdirSync(out, { recursive: true });
const commit = (dir: string): { commit: string; clean: boolean; lock_sha256: string } => ({
  commit: Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: dir }).stdout.toString().trim(),
  clean: Bun.spawnSync(["git", "status", "--porcelain"], { cwd: dir }).stdout.toString().trim() === "",
  lock_sha256: createHash("sha256").update(readFileSync(join(dir, "bun.lock"))).digest("hex"),
});
const manifest = { workbench: commit(dirs.workbench), horizon: commit(dirs.horizon), baseline_horizon: commit(dirs.baseline), platform: `${process.platform}-${process.arch}`, bun: Bun.version, chromium: browser.version() };
let failed = 0;
const shapes: Record<string, string> = {};
try {
  for (const kind of ["create", "edit"] as const) for (const mode of ["pointer", "keyboard"] as const) {
    const name = `${kind}-${mode}`;
    if (arg("only") !== undefined && arg("only") !== name) continue;
    const result = await run(browser, dirs, kind, mode);
    const bad = result.checks.filter((one) => !one.ok).length;
    failed += bad;
    const shape = JSON.stringify(result.shape);
    const sameShape = (shapes[kind] ??= shape) === shape;
    if (!sameShape) { failed += 1; console.log(`  ${kind}: the pointer run and the keyboard run stored different shapes`); }
    // Names and outcomes only: what a failed check saw stays in the run's own folder.
    writeFileSync(join(out, `${name}.json`), `${JSON.stringify({ run: name, ran_at: new Date().toISOString(), passed: bad === 0 && sameShape, clean: [manifest.workbench, manifest.horizon, manifest.baseline_horizon].every((one) => one.clean), same_shape: sameShape, builds: manifest, paragraph_sha256: sha(PARAGRAPH), checks: result.checks.map(({ name: what, ok }) => ({ check: what, ok })), comparison: result.comparison }, null, 2)}\n`);
    console.log(`${name}: ${result.checks.length - bad} of ${result.checks.length} checks hold; linked ${JSON.stringify(result.comparison.linked)}, by hand ${JSON.stringify(result.comparison.manual)}`);
  }
} finally {
  await browser.close();
}
const files = readdirSync(out).filter((name) => name.endsWith(".json")).sort();
writeFileSync(join(out, "MANIFEST.sha256"), files.map((name) => `${createHash("sha256").update(readFileSync(join(out, name))).digest("hex")}  ${name}\n`).join(""));
process.exit(failed === 0 ? 0 : 1);
