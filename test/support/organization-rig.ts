/**
 * A real Horizon in its own terminal, a real Workbench in its own process and a real browser, all on throwaway data. Used by
 * the walk (scripts/organization-walk.ts). The person is played by a script; what the products answer is not.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import type { OrganizationView } from "../../src/capabilities/organization.ts";
import type { WorkView } from "../../src/capabilities/organization-work.ts";
import { horizonDocument, writeConfig } from "./config.ts";
import { binary } from "./desk-browser.ts";

/** What the desk under test is started with. The store is named, because Bun reads `.env` again in the child and would put a person's own back. */
export const horizonEnv = (env: Record<string, string | undefined>, root: string, config: string): Record<string, string | undefined> =>
  ({ ...env, HORIZON_STORE: join(root, "horizon.sqlite"), HORIZON_CONFIG: config, HORIZON_SETUP: "", HORIZON_TERMINAL_SOCKET: "", HORIZON_SECRET_FILE: join(root, "launch.secret"), HORIZON_AGENT_KEY_FILE: join(root, "agent.key") });

export type Any = Record<string, any>;
export type Reply = { readonly ok: boolean; readonly message?: string; readonly organization?: OrganizationView; readonly work?: WorkView } & Any;
const ROOT = join(import.meta.dir, "../.."), CHARTERS = join(ROOT, "examples/organizations/godspeed-ai");

export async function until<T>(what: string, look: () => Promise<T | null | undefined | false>, ms = 60_000, every = 150): Promise<T> {
  let last = "";
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(every)) { try { const got = await look(); if (got) return got; } catch (e) { last = String(e).slice(0, 300); } }
  throw new Error(`it never came to this: ${what}${last ? ` (${last})` : ""}`);
}

/** `answers`: what the stand-in for an AI model says to one question. It is the only "model" here, and it runs on this computer. */
/**
 * `horizon`: the checkout whose Horizon is started, when it is not this one (its desk must be built). `root`: a folder to work
 * in and to keep, so what one rig set down another finds. `bypassCSP`: for timing from inside the page.
 */
export async function startRig(workbench: string, options: { readonly answers?: (question: string) => string | Promise<string>; readonly horizon?: string; readonly root?: string; readonly bypassCSP?: boolean } = {}) {
  const WORKBENCH = resolve(workbench), root = options.root ?? mkdtempSync(join(tmpdir(), "organization-rig-")), clean: (() => unknown)[] = options.root ? [] : [() => rmSync(root, { recursive: true, force: true })];
  const env: Record<string, string | undefined> = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(COGNATE_|SEA_FORGE_|XDG_|HORIZON_(?!DOMAINFORGE))/.test(k)));
  // This process reads Workbench's code as well, so nothing of the person's own folders may be in reach of it either.
  for (const kind of ["DATA", "STATE", "CONFIG", "CACHE"]) process.env[`XDG_${kind}_HOME`] = env[`XDG_${kind}_HOME`] = join(root, `xdg-${kind.toLowerCase()}`);
  const stop = async (): Promise<void> => { for (const fn of clean.toReversed()) await Promise.resolve().then(fn).catch(() => undefined); };
  try {
    const free = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() }), port = free.port!; free.stop(true);
    let token = "", child: ReturnType<typeof Bun.spawn> | undefined;
    const startWorkbench = async (): Promise<void> => {
      token = "";
      const code = `const { startServer } = await import(${JSON.stringify(join(WORKBENCH, "src/server.ts"))}); const app = await startServer({ home: ${JSON.stringify(join(root, "home"))}, port: ${port}, devAuth: true }); console.log("READY " + app.operatorSessionToken);`;
      mkdirSync(join(root, "home"), { recursive: true }); mkdirSync(join(root, "work"), { recursive: true });
      child = Bun.spawn(["bun", "-e", code], { cwd: WORKBENCH, stdout: "pipe", stderr: Bun.file(join(tmpdir(), "organization-rig-workbench.log")), env });
      const text = new TextDecoder(); let said = "";
      for await (const chunk of child.stdout as ReadableStream<Uint8Array>) { said += text.decode(chunk); const m = /READY (\S+)/.exec(said); if (m) { token = m[1]!; break; } }
      if (!token) throw new Error("Workbench did not start");
    };
    const killWorkbench = async (): Promise<void> => { child?.kill(9); await child?.exited; };
    clean.push(killWorkbench);
    await startWorkbench();
    const { LOCAL_OPERATOR } = await import(join(WORKBENCH, "src/server.ts")), { createClient } = await import(join(WORKBENCH, "node_modules/@godspeedai/cognate-client/src/index.ts"));
    const { createRemoteRuntimeService } = await import(join(WORKBENCH, "node_modules/@godspeedai/cognate-protocol-connect/src/index.ts")), { connectTransport } = await import(join(WORKBENCH, "node_modules/@godspeedai/cognate-protocol-connect-bun/src/index.ts"));
    const client = createClient({ service: createRemoteRuntimeService(connectTransport(`http://127.0.0.1:${port}`), () => token), caller: LOCAL_OPERATOR });
    const go = async (capability: string, input: unknown = {}): Promise<Any> => (await client.invoke(capability, input)) as Any;
    const { workspaceId } = await go("workspace.select", { path: join(root, "work") });
    if (options.answers) {
      const { answers } = options;
      const model = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: async (req) => {
        if (req.method !== "POST") return new Response("not found", { status: 404 });
        const body = (await req.json()) as Any, content = await answers((body.messages as Any[]).map((m) => String(m.content ?? "")).join("\n"));
        const chunk = (delta: unknown, reason: string | null) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`;
        return body.stream ? new Response(`${chunk({ role: "assistant", content }, null)}${chunk({}, "stop")}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } })
          : Response.json({ id: "c", object: "chat.completion", model: "stand-in", choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }] });
      } });
      clean.push(() => model.stop(true));
      await go("model.configure", { providerId: "stand-in", baseURL: `http://127.0.0.1:${model.port}/v1`, protocol: "openai-compatible", model: "stand-in", apiKey: "" });
    }
    await go("identity.connectHorizon");

    const config = await writeConfig(join(root, "horizon.toml"), { ...horizonDocument({ storePath: join(root, "horizon.sqlite"), secretPath: join(root, "launch.secret") }), server: { port: 0, bind_host: "127.0.0.1" }, workshop: { url: `http://127.0.0.1:${port}`, key_path: join(root, "secrets/workbench.key") } });
    const horizon = Bun.spawn(["script", "-qfec", "bun run src/main.ts", "/dev/null"], { cwd: resolve(options.horizon ?? ROOT), stdin: "pipe", stdout: "pipe", stderr: "pipe", env: horizonEnv(env, root, config) });
    clean.push(async () => { horizon.kill(); await horizon.exited; });
    let printed = "";
    void (async () => { const text = new TextDecoder(); for await (const chunk of horizon.stdout) printed += text.decode(chunk).replaceAll("\r", ""); })();
    const shown = (what: RegExp, from = 0): Promise<string> => until(`Horizon's terminal shows ${what}`, async () => { const m = what.exec(printed.slice(from)); return m ? m[1] ?? m[0] : null; }, 60_000, 50);
    const url = await shown(/listening on (http:\S+)/);

    const browser: Browser = await chromium.launch({ executablePath: binary!, headless: true });
    clean.push(() => browser.close());
    const page: Page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, bypassCSP: options.bypassCSP ?? false })).newPage();
    page.setDefaultTimeout(15_000);
    await page.goto(new URL("desk", url).href);
    await page.locator("#pairing-code, .desk").first().waitFor();
    if (await page.locator("#pairing-code").isVisible()) { await page.locator("#pairing-code").fill(await shown(/\b([2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4})\b/)); await page.locator("#pairing-code").press("Enter"); }
    await page.locator(".desk").waitFor();

    const post = (place: string, body: Any): Promise<Reply> => page.evaluate(async ([to, what]) => (await (await fetch(`/desk/organization${to}`, { method: "POST", headers: { "content-type": "application/json" }, body: what })).json()) as Reply, [place, JSON.stringify(body)] as const);
    const taken = async (sent: Promise<Reply>, what: string): Promise<Reply> => { const r = await sent; if (!r.ok) throw new Error(`${what}: ${r.message}`); return r; };
    /** Types the code Horizon's terminal shows. This is the person's consent, and no page can give it. */
    const mark = (): number => printed.length;
    const typeCode = async (from: number): Promise<void> => { await shown(/Code: (\d{6})/, from); const code = [...printed.slice(from).matchAll(/Code: (\d{6})/g)].at(-1)![1]!, at = printed.length; horizon.stdin.write(`${code}\n`); horizon.stdin.flush(); await shown(/Confirmed\./, at); };
    const approving = async (send: () => Promise<Reply>, what: string): Promise<Reply> => { const from = printed.length, first = await send(); if (first.ok || !/onfirm/.test(first.message ?? "")) throw new Error(`${what} went through without a code: ${first.message ?? "ok"}`); await typeCode(from); return taken(send(), what); };
    const workOf = (id: string): Promise<WorkView> => page.evaluate(async (q) => (await (await fetch(`/desk/organization/work?id=${q}`)).json()) as WorkView, id);

    // ── a small organization, made the way a person makes one ──
    const teams: Record<string, { readonly o: OrganizationView; readonly institution: string }> = {};
    const team = async (name: string, holders: Record<string, Any>): Promise<void> => {
      const text = readFileSync(join(CHARTERS, `${name}.md`), "utf8"), title = `GodSpeed AI ${name}`;
      const made = (await taken(post("", { op: "create", title, namespace: `godspeed-${name}`, origin: "existing", synthetic: false, documents: [{ id: name.toUpperCase(), title: `${name}.md`, text }] }), `create ${name}`)).organization!;
      if (made.draft.compiled.state !== "compiled") throw new Error(`${name} does not compile: ${JSON.stringify(made.draft.compiled)}`);
      const { world_ref } = made.draft.compiled.institution, o = (await approving(() => post("", { id: made.id, expected_rev: made.rev, op: "approve", world_ref }), `approve ${name}`)).organization!;
      const bindings = o.approved!.institution.roles.map((r) => ({ role: r.name, reason: "", instructions: "", ...holders[r.name] }));
      const now = (await taken(post("/work", { op: "propose", id: o.id, bindings }), `propose ${name}`)).work!.institutions.find((i) => i.institution.status === "proposed")!;
      await approving(() => post("/work", { op: "activate", id: o.id, institution: now.institution.institutionId, digest: now.institution.digest }), `start ${name}`);
      teams[name] = { o, institution: now.institution.institutionId };
    };
    const duty = async (name: string, title: string, direction: string, more: Any = {}, start = true): Promise<string> => {
      const t = teams[name]!, at = { id: t.o.id, institution: t.institution }, model = t.o.approved!.institution, m = model.measures?.[0];
      const w = (await taken(post("/work", { op: "duty", ...at, terms: { title, direction, serves: m ? { kind: "measure", name: m.name } : { kind: "step", name: model.interactions[0]!.id }, owner: model.roles.find((r) => /Founder|Steward/.test(r.name))!.name, watches: [{ kind: "calendar", recurrence: { kind: "daily", time: "04:00", timezone: "UTC" } }], done_when: ["It is written down and checked"], limits: { open: 5, perDay: 50, tokens: 200_000, payment: 0 }, claims: [], priority: 5, ends: new Date(Date.now() + 60 * 86_400_000).toISOString(), workspace: workspaceId, start_now: false, ...more } }), title)).work!;
      const d = w.duties!.find((x) => x.terms.title === title && x.status === "proposed")!;
      if (start) await approving(() => post("/work", { op: "start_duty", ...at, duty: d.mandateId, digest: d.digest, alongside: d.overlaps.length > 0 }), `start ${title}`);
      return d.mandateId;
    };
    return { page, browser, url, root, workspaceId, go, post, taken, approving, workOf, team, duty, teams, mark, typeCode, startWorkbench, killWorkbench, stop };
  } catch (error) { await stop(); throw error; }
}
export type Rig = Awaited<ReturnType<typeof startRig>>;
/** Two teams at work with three standing responsibilities, a case waiting for the person, one that stopped and one that is done. */
export async function seed(rig: Rig): Promise<{ readonly watching: string }> {
  const facts = (instructions: string) => ({ substrate: "program", participant: "facts.present", instructions }), person = { substrate: "person", participant: "Alex" }, rule = (instructions: string) => ({ substrate: "program", participant: "facts.compare", instructions });
  await rig.team("operations", { OperationsAnalyst: facts("used_percent, severity"), OperationsChecker: person, ClosingGate: rule("used_percent <= 100"), Founder: person });
  await rig.team("product", { ResearchPartner: facts("topic"), ProductEngineer: facts("topic"), ProductReviewer: rule("size >= 0"), ProductSteward: person });
  const heard = (type: string) => [{ kind: "event", source: "this-computer", type, when: null }];
  const watching = await rig.duty("operations", "Keep the disk from filling up", "Look at every reported measurement and close it, or bring it to a person.", { watches: heard("disk.measured") });
  await rig.duty("product", "Keep the desk fast to open", "When a page is reported slow, find the cause and propose one small change.");
  const observe = (eventId: string, facts: Any) => rig.go("mandate.observe", { source: "this-computer", type: "disk.measured", eventId, facts });
  const waiting = async (n: number): Promise<Any[]> => until(`${n} matters`, async () => { const { items } = await rig.go("institution.attention"); return items.length >= n ? (items as Any[]) : null; });
  await observe("one", { used_percent: 43, severity: "low" });
  const [first] = await waiting(1);
  await rig.go("institution.answer", { item: first!.id, choice: "holds", expectedDigest: first!.digest });
  await until("the first case is settled", async () => (await rig.go("institution.attention")).items.length === 0);
  await observe("two", { used_percent: 91, severity: "high" });
  await observe("three", { used_percent: 97, severity: "high" });
  const two = await waiting(2);
  await rig.go("institution.answer", { item: two[1]!.id, choice: "fails", expectedDigest: two[1]!.digest, note: "The number was read from the wrong disk" });
  await waiting(2);
  return { watching };
}
