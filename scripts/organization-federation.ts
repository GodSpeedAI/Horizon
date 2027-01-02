#!/usr/bin/env bun
/**
 * GodSpeed AI, four teams under one person, at work on two machines.
 *
 *   bun run organization:federation <Workbench checkout> [--out DIR] [--model URL --model-id ID]
 *
 * Starts a real Horizon, a real browser and two real Workbenches, each its own process with its own data, keys and people.
 * Each Workbench is governed by a sea-forge-server of its own and records in a RealityTrace of its own, in the contained
 * posture, so it also needs SEA_FORGE_SERVER_BIN, REALITYTRACE_BIN and COGNATE_BWRAP_TEST_ATTESTATION (a sandbox attestation).
 * The charters are in examples/organizations/godspeed-ai. The script plays the people: it approves, types codes and
 * answers what Needs You asks. Everything else is what the products do. With `--model`, Experts are answered by that
 * OpenAI-compatible route; without it, the journeys that need an Expert are left out and said to be.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import type { DirectionPlan } from "../src/capabilities/organization-direction.ts";
import type { OrganizationView } from "../src/capabilities/organization.ts";
import type { AttentionItem, WorkingInstitution, WorkView } from "../src/capabilities/organization-work.ts";
import { resolveDomainforgeBin } from "../src/adapters/domainforge-cli.ts";
import { horizonDocument, writeConfig } from "../test/support/config.ts";
import { binary } from "../test/support/desk-browser.ts";
import { buildDesk } from "./build-desk.ts";
import { JOURNEY_C, caseTold, inFacts, measuredChange, oneDecision, everWorked, OPERATIONS_NEEDS, stillMissing, type Matter } from "./organization-journeys.ts";

const option = (name: string): string | undefined => { const n = process.argv.indexOf(`--${name}`); return n < 0 ? undefined : process.argv[n + 1]; };
const [checkout] = process.argv.slice(2);
if (!checkout || checkout.startsWith("--")) { console.error("usage: bun run organization:federation <Workbench checkout> [--out DIR] [--model URL --model-id ID [--late-only | --hold FILE]]"); process.exit(2); }
const ROOT = join(import.meta.dir, ".."), CHARTERS = join(ROOT, "examples/organizations/godspeed-ai"), WORKBENCH = resolve(checkout), OUT = resolve(option("out") ?? join(ROOT, "tmp/organization-federation")), MODEL = option("model"), MODEL_ID = option("model-id") ?? "";
/** Only what agents bring up by themselves: a proposal and a clash. */
/** Leaves the organization at work with things waiting for a person, says in FILE where it is, and ends when FILE is gone. For somebody who wants to try it. */
const HOLD = option("hold");
const LATE = process.argv.includes("--late-only") || !!HOLD;
const DOMAINFORGE = resolveDomainforgeBin();
const WORLD_DOMAINFORGE = process.env.DOMAINFORGE_BIN?.trim() ? resolveDomainforgeBin({ DOMAINFORGE_BIN: process.env.DOMAINFORGE_BIN }) : DOMAINFORGE;
for (const [ok, what] of [[binary, "Chromium"], [Bun.which("script"), "the `script` command"], [spawnSync(DOMAINFORGE, ["project", "--help"], { encoding: "utf8" }).stdout?.includes("institution"), "a DomainForge that reads organizations (set DOMAINFORGE_BIN or HORIZON_DOMAINFORGE_BIN)"]] as const)
  if (!ok) { console.error(`This needs ${what}.`); process.exit(2); }
const { SEA_FORGE_SERVER_BIN: SEA_FORGE, REALITYTRACE_BIN: REALITYTRACE, COGNATE_BWRAP_TEST_ATTESTATION: CONTAINMENT } = process.env;
if (!SEA_FORGE || !REALITYTRACE || !CONTAINMENT) { console.error("This needs SEA_FORGE_SERVER_BIN, REALITYTRACE_BIN and COGNATE_BWRAP_TEST_ATTESTATION."); process.exit(2); }
mkdirSync(OUT, { recursive: true });

type Any = Record<string, any>;
const report: string[] = [], result: Any = {}, began = Date.now();
const tell = (line: string): void => { report.push(line); console.log(line); };
const part = (title: string): void => tell(`\n## ${title}\n`);
function must(ok: unknown, what: string): asserts ok { if (!ok) throw new Error(`Not as it should be: ${what}`); }

/** What the teams were doing when a run stopped: the machines' own data is deleted at the end. */
let lookBack: (() => Promise<unknown>) | null = null;
const root = mkdtempSync(join(tmpdir(), "organization-federation-"));
for (const key of Object.keys(process.env)) if (/^(COGNATE_|SEA_FORGE_|XDG_)/.test(key)) delete process.env[key];
for (const kind of ["DATA", "STATE", "CONFIG", "CACHE"]) process.env[`XDG_${kind}_HOME`] = join(root, `xdg-${kind.toLowerCase()}`);
const { LOCAL_OPERATOR } = await import(join(WORKBENCH, "src/server.ts"));
const { createClient } = await import(join(WORKBENCH, "node_modules/@godspeedai/cognate-client/src/index.ts"));
const { createRemoteRuntimeService } = await import(join(WORKBENCH, "node_modules/@godspeedai/cognate-protocol-connect/src/index.ts"));
const { connectTransport } = await import(join(WORKBENCH, "node_modules/@godspeedai/cognate-protocol-connect-bun/src/index.ts"));
/** Four free ports, all held until the last is known, so that no two are the same. */
const held = Array.from({ length: 4 }, () => Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() })), ports = held.map((s) => s.port!);
for (const s of held) s.stop(true);

/** Every model call, seen on its way: who asked, and how long the answer took. */
const refusals = new Set<string>();
/** Written down when it is asked. `pending` until its answer is here, so that a slow one is never missed. */
const calls: { at: number; ms: number; coordinating: boolean; ok: boolean; pending: boolean }[] = [];
const counter = MODEL ? Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 255, async fetch(request) {
  const url = new URL(request.url), body = request.method === "POST" ? await request.text() : undefined, at = Date.now();
  const call = { at, ms: 0, coordinating: body?.includes('"team_delegate"') ?? false, ok: false, pending: true };
  if (body) calls.push(call);
  try {
  const answer = await fetch(`${MODEL}${url.pathname.replace(/^\/v1/, "")}`, { method: request.method, headers: { "content-type": "application/json" }, ...(body ? { body } : {}) });
  const said = await answer.arrayBuffer();
  // What a tool refused an Expert is seen by nobody else once the run is over.
  try { for (const m of (JSON.parse(body || "{}") as { messages?: { role: string; content?: unknown }[] }).messages ?? []) if (m.role === "tool" && /^Error/.test(String(m.content))) refusals.add(String(m.content).slice(0, 400)); } catch { /* not a conversation */ }
  call.ok = answer.ok;
  return new Response(said, { status: answer.status, headers: { "content-type": answer.headers.get("content-type") ?? "application/json" } });
  } finally { call.ms = Date.now() - at; call.pending = false; }
} }) : null;

/** What a machine's SEA-Forge allows. Work with another machine, and sending to the model, are each allowed by name. */
const policy = (resources: readonly string[]): string => `version: "0.1"
rules:
${resources.map((r, n) => `  - { name: named-${n}, verdict: allow, actor_role: service, operation_kind: cognate_capability, resources: ["${r}"] }\n`).join("")}  - { name: no-other-machine, verdict: deny, actor_role: service, operation_kind: cognate_capability, resource_prefix: "cell:" }
  - { name: no-other-provider, verdict: deny, actor_role: service, operation_kind: cognate_capability, resource_prefix: "context.send:" }
  - { name: workbench-capabilities, verdict: allow, actor_role: service, operation_kind: cognate_capability }
  - { name: workbench-actions, verdict: allow, actor_role: service, operation_kind: cognate_action }
  - { name: evidence, verdict: allow, actor_role: service, operation_kind: evidence_mutation }
  - { name: settlement, verdict: allow, actor_role: service, operation_kind: settlement_declaration }
  - { name: operator-approves, verdict: allow, actor_role: operator, operation_kind: approval_resolution }
`;

/** One Workbench in a process of its own, which can be killed without warning and started again on what it had stored. */
class Cell {
  readonly port = ports.pop()!; readonly door = ports.pop()!; private child?: ReturnType<typeof Bun.spawn>; private token = "";
  readonly client: { invoke(capability: string, input: unknown): Promise<unknown> }; folder = "";
  constructor(readonly name: string) {
    mkdirSync(join(root, name, "work"), { recursive: true });
    this.client = createClient({ service: createRemoteRuntimeService(connectTransport(this.url), () => this.token), caller: LOCAL_OPERATOR });
  }
  private authority?: ReturnType<typeof Bun.spawn>; private governed: Record<string, string> = {};
  /** This machine's own authority and record: a sea-forge-server with its own root, socket and policy, and its own RealityTrace. */
  async govern(): Promise<void> {
    const at = join(root, this.name), sf = join(at, "sf"), socket = join(at, "sf.sock"), data = join(at, "rt-data"), state = join(at, "rt-state");
    for (const d of [join(sf, "worlds"), join(sf, "ledger-signing"), data, state]) mkdirSync(d, { recursive: true, mode: 0o700 });
    copyFileSync(join(WORKBENCH, ".sea/interaction/interaction-model.sea"), join(sf, "worlds/interaction-model.sea"));
    // The DomainForge that agrees with this SEA-Forge about world references, which may be another than the one that reads organizations.
    const world = spawnSync(WORLD_DOMAINFORGE, ["envelope", "--emit", "cep", "--world-name", "workbench", "interaction-model.sea"], { cwd: join(sf, "worlds"), encoding: "utf8" });
    must(world.status === 0, `no world reference: ${world.stderr?.slice(0, 300)}`);
    this.allow([]);
    const uid = process.getuid!();
    writeFileSync(join(sf, "server.yaml"), JSON.stringify({ socket_path: socket, root: sf,
      identity: { bindings: [{ uid, actor_id: "cognate-service", roles: ["service"] }, { actor_id: "operator", roles: ["operator"] }] },
      gateway: { uid, actor: "cognate-service", delegable_actors: ["operator"] },
      ledger_signing: { key_dir: join(sf, "ledger-signing"), key_id: `${this.name}-ledger-1` },
      cep_authority: { enabled: true, policy: "policy.yaml", worlds: [{ name: "workbench", base: "worlds", entry: "interaction-model.sea", files: ["interaction-model.sea"] }], realitytrace: { bin: REALITYTRACE, data_home: data, state_home: state } } }));
    this.authority = Bun.spawn([SEA_FORGE!], { cwd: at, env: { ...process.env, SEA_FORGE_ROOT: sf, SEA_FORGE_SOCKET: socket }, stdout: Bun.file(join(OUT, `${this.name}-sea-forge.log`)), stderr: "inherit" });
    await until(`${this.name}'s SEA-Forge listens`, async () => existsSync(socket), 60_000, 200);
    this.governed = { COGNATE_EXECUTION_POSTURE: "contained", COGNATE_LINUX_CONTAINMENT_CONFIG: CONTAINMENT!, COGNATE_GOVERNANCE: "sea-forge", COGNATE_SEA_FORGE_SOCKET: socket, COGNATE_WORLD_REF: JSON.parse(world.stdout).scope.world_ref, COGNATE_SEA_FORGE_OPERATOR: "operator", COGNATE_REALITYTRACE_BIN: REALITYTRACE!, COGNATE_REALITYTRACE_DATA_HOME: data, COGNATE_REALITYTRACE_STATE_HOME: state };
  }
  /** SEA-Forge reads this for every question. */
  allow(resources: readonly string[]): void {
    // An address on this computer only passes the text on, so the provider that gets it is named as well.
    const model = counter ? [`context.send:workspace:127.0.0.1:${counter.port}${MODEL_ID?.includes("/") ? `/${MODEL_ID.slice(0, MODEL_ID.indexOf("/"))}` : ""}`] : [];
    writeFileSync(join(root, this.name, "sf/policy.yaml"), policy([...model, ...resources]));
  }
  async stop(): Promise<void> { await this.kill(); this.authority?.kill(); await this.authority?.exited; }
  get url(): string { return `http://127.0.0.1:${this.port}`; }
  async start(): Promise<void> {
    const code = `const { startServer } = await import(${JSON.stringify(join(WORKBENCH, "src/server.ts"))}); const app = await startServer({ home: ${JSON.stringify(join(root, this.name, "home"))}, port: ${this.port}, cellPort: ${this.door}, devAuth: true }); console.log("READY " + app.operatorSessionToken);`;
    mkdirSync(join(root, this.name, "home"), { recursive: true });
    this.child = Bun.spawn(["bun", "-e", code], { cwd: WORKBENCH, stdout: "pipe", stderr: Bun.file(join(OUT, `${this.name}.log`)), env: { ...process.env, ...this.governed, ...Object.fromEntries(["DATA", "STATE", "CONFIG", "CACHE"].map((k) => [`XDG_${k}_HOME`, join(root, this.name, `xdg-${k.toLowerCase()}`)])) } });
    const text = new TextDecoder(); let said = "";
    for await (const chunk of this.child.stdout as ReadableStream<Uint8Array>) { said += text.decode(chunk); const m = /READY (\S+)/.exec(said); if (m) { this.token = m[1]!; break; } }
    must(this.token, `${this.name} did not start`);
  }
  async kill(): Promise<void> { this.child?.kill(9); await this.child?.exited; }
  go = async (capability: string, input: unknown = {}): Promise<Any> => (await this.client.invoke(capability, input)) as Any;
  async prepare(): Promise<void> {
    ({ workspaceId: this.folder } = (await this.go("workspace.select", { path: join(root, this.name, "work") })) as { workspaceId: string });
    if (counter) await this.go("model.configure", { providerId: "journey", baseURL: `http://127.0.0.1:${counter.port}/v1`, protocol: "openai-compatible", model: MODEL_ID, apiKey: "" });
  }
  items = async (): Promise<readonly AttentionItem[]> => (await this.go("institution.attention")).items as AttentionItem[];
  answer = (i: AttentionItem, choice: string, note = "") => this.go("institution.answer", { item: i.id, choice, expectedDigest: i.digest, ...(note ? { note } : {}) });
}
const until = async <T>(what: string, look: () => Promise<T | null | undefined | false>, ms = 60_000, every = 400): Promise<T> => { let last = ""; for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(every)) { try { const got = await look(); if (got) return got; } catch (e) { last = String(e).slice(0, 300); } } throw new Error(`it never came to this: ${what}${last ? ` (${last})` : ""}`); };

const hq = new Cell("headquarters"), lab = new Cell("research-lab");
let horizon: ReturnType<typeof Bun.spawn> | undefined, browser: Awaited<ReturnType<typeof chromium.launch>> | undefined, failed = true;
try {
  // The desk as it is in this checkout, not as it was last built.
  await buildDesk();
  await Promise.all([hq.govern(), lab.govern()]);
  await Promise.all([hq.start(), lab.start()]);
  await Promise.all([hq.prepare(), lab.prepare()]);
  await hq.go("identity.connectHorizon");
  const config = await writeConfig(join(root, "horizon.toml"), { ...horizonDocument({ storePath: join(root, "horizon.sqlite"), secretPath: join(root, "launch.secret") }), server: { port: 0, bind_host: "127.0.0.1" }, workshop: { url: hq.url, key_path: join(root, "headquarters/secrets/workbench.key") } });
  const screen = Bun.spawn(["script", "-qfec", "bun run src/main.ts", "/dev/null"], { cwd: ROOT, stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, HORIZON_CONFIG: config, HORIZON_SETUP: "", HORIZON_TERMINAL_SOCKET: "", HORIZON_SECRET_FILE: join(root, "launch.secret"), HORIZON_AGENT_KEY_FILE: join(root, "agent.key") } });
  horizon = screen;
  let printed = "";
  void (async () => { const text = new TextDecoder(); for await (const chunk of screen.stdout) printed += text.decode(chunk).replaceAll("\r", ""); })();
  const shown = (what: RegExp, from = 0): Promise<string> => until(`Horizon's terminal shows ${what}`, async () => { const m = what.exec(printed.slice(from)); return m ? m[1] ?? m[0] : null; }, 60_000, 50);
  const url = await shown(/listening on (http:\S+)/);
  browser = await chromium.launch({ executablePath: binary!, headless: true });
  const page: Page = await browser.newPage({ viewport: { width: 1500, height: 1100 } });
  page.setDefaultTimeout(30_000);
  await page.goto(new URL("desk", url).href);
  await page.locator("#pairing-code, .desk").first().waitFor();
  if (await page.locator("#pairing-code").isVisible()) { await page.locator("#pairing-code").fill(await shown(/\b([2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4})\b/)); await page.locator("#pairing-code").press("Enter"); }
  await page.locator(".desk").waitFor();

  type Reply = { readonly ok: boolean; readonly message?: string; readonly organization?: OrganizationView; readonly work?: WorkView } & Any;
  const post = (place: string, body: Any): Promise<Reply> => page.evaluate(async ([to, what]) => (await (await fetch(`/desk/organization${to}`, { method: "POST", headers: { "content-type": "application/json" }, body: what })).json()) as Reply, [place, JSON.stringify(body)] as const);
  const taken = async (sent: Promise<Reply>, what: string): Promise<Reply> => { const r = await sent; must(r.ok, `${what}: ${r.message}`); return r; };
  const typeCode = async (from: number): Promise<void> => { const code = await shown(/Code: (\d{6})/, from), at = printed.length; screen.stdin.write(`${code}\n`); screen.stdin.flush(); await shown(/Confirmed\./, at); };
  /** Refused until the code shown on Horizon's own terminal is typed there. */
  const approving = async (send: () => Promise<Reply>, what: string): Promise<Reply> => { const from = printed.length, first = await send(); must(!first.ok && /onfirm/.test(first.message ?? ""), `${what} went through without a code: ${first.message ?? "ok"}`); await typeCode(from); return taken(send(), what); };
  const workOf = async (id: string): Promise<WorkView> => page.evaluate(async (q) => (await (await fetch(`/desk/organization/work?id=${q}`)).json()) as WorkView, id);
  const picture = async (name: string): Promise<void> => { await page.waitForTimeout(500); await page.screenshot({ path: join(OUT, `${name}.png`), fullPage: true }); };
  const visit = async (view: string): Promise<void> => { await page.reload(); await page.locator(".desk").waitFor(); await page.locator(`[data-view="${view}"]`).click(); };
  let clicks = 0;
  /** Answers one matter as a person does: open Needs You, read the card, choose, look at the preview, confirm. */
  /** Answers the first card of this organization, or the card of one matter. The team is named in the line above the question. */
  const answerOnScreen = async (organization: string, choice: "accept" | "reject", name?: string, matter?: string): Promise<void> => {
    await visit("decide");
    const card = matter ? page.locator(`[data-card-id="organization:${matter}"]`) : page.locator('[data-kind="organization"]').filter({ has: page.locator(".card-flag", { hasText: organization }) }).first();
    await card.waitFor();
    if (name) await picture(name);
    const id = await card.getAttribute("data-card-id");
    await card.locator(`[data-choice="${choice}"]`).click();
    const from = printed.length;
    await page.locator("[data-confirm]").click(); clicks++;
    // An answer waits for the code on Horizon's terminal, and then the button is pressed again.
    const asked = await until("the answer is taken or a code is asked for", async () => (/Code: \d{6}/.test(printed.slice(from)) ? "code" : (await page.locator(`[data-card-id="${id}"]`).count()) === 0 && "taken"), 30_000, 200);
    if (asked === "code") { await typeCode(from); await page.locator("[data-confirm]").click(); clicks++; }
    await page.locator(`[data-card-id="${id}"]`).waitFor({ state: "detached" });
  };

  const improvementCases = async (): Promise<WorkingInstitution["cases"]> => (await workOf(org.improvement!.id)).institutions.find((i) => i.institution.institutionId === running.improvement)!.cases;
  const matter = async (kind: AttentionItem["kind"]): Promise<AttentionItem | undefined> => (await hq.items()).find((i) => i.kind === kind);
  const journey = async (key: string, title: string, run: () => Promise<string>): Promise<void> => {
    part(title);
    const from = calls.length, t0 = Date.now();
    let outcome = "passed", words = "";
    try { words = await run(); }
    catch (error) { outcome = "failed"; words = error instanceof Error ? error.message : String(error); await page.screenshot({ path: join(OUT, `${key}-stopped.png`), fullPage: true }).catch(() => undefined); 
      const seen = async (what: string) => hq.go(what).catch((e: unknown) => String(e));
      writeFileSync(join(OUT, `${key}-stopped.json`), JSON.stringify({ at: new Date().toISOString(), refusals: [...refusals], attention: await seen("institution.attention"), duties: await seen("mandate.list"), changes: await seen("change.list"), improvement: await improvementCases().catch(String) }, null, 1)); }
    const model = calls.slice(from).filter((c) => c.ok).length;
    (result.journeys ??= {})[key] = { outcome, words, model_calls: model, seconds: Math.round((Date.now() - t0) / 1000) };
    tell(`${words}\n\n**${outcome === "passed" ? "Passed" : "Failed"}.** ${model} model calls answered while it ran.`);
  };

  tell("# GodSpeed AI at work on two machines\n\nThe teams and their charters are GodSpeed AI's own. A script played the people. Both Workbenches ran on this computer as separate processes with separate data and keys, and spoke to each other only through their cell doors.");

  part("Four teams are read from their charters and approved");
  const PERSON = "Sam", org: Record<string, OrganizationView> = {}, running: Record<string, string> = {};
  const facts = (instructions: string) => ({ substrate: "program", participant: "facts.present", instructions }), expert = (participant: string, instructions = "Answer in at most six short sentences.") => ({ substrate: "expert", participant, instructions }), person = (participant = PERSON) => ({ substrate: "person", participant, actorId: "operator", instructions: "" });
  const approveModel = async (name: string): Promise<void> => {
    const text = readFileSync(join(CHARTERS, `${name}.md`), "utf8");
    const o = (await taken(post("", { op: "create", title: `GodSpeed AI ${name}`, namespace: `godspeed-${name}`, origin: "existing", synthetic: false, documents: [{ id: name.toUpperCase(), title: `${name}.md`, text }] }), `create ${name}`)).organization!;
    must(o.draft.compiled.state === "compiled" && o.draft.state === "ready", `${name} is not ready: ${JSON.stringify(o.questions.filter((q) => q.blocks).map((q) => q.words))}`);
    const { world_ref } = o.draft.compiled.institution;
    org[name] = (await approving(() => post("", { id: o.id, expected_rev: o.rev, op: "approve", world_ref }), `approve ${name}`)).organization!;
  };
  const put = async (name: string, holders: Record<string, Any>): Promise<string> => {
    const o = org[name]!, bindings = o.approved!.institution.roles.map((r) => { const h = holders[r.name]; must(h, `nobody for ${r.name} of ${name}`); return { role: r.name, reason: "", ...h }; });
    const now = (await taken(post("/work", { op: "propose", id: o.id, bindings }), `propose ${name}`)).work!.institutions.find((i) => i.institution.status === "proposed")!;
    must(now.plan.canActivate, `${name} cannot start: ${now.plan.blockers.join("; ")}`);
    await approving(() => post("/work", { op: "activate", id: o.id, institution: now.institution.institutionId, digest: now.institution.digest }), `start ${name}`);
    return (running[name] = now.institution.institutionId);
  };
  const rebind = async (name: string, role: string, holder: Any): Promise<void> => {
    const now = (await workOf(org[name]!.id)).institutions.find((i) => i.institution.institutionId === running[name])!;
    await approving(() => post("/work", { op: "rebind", id: org[name]!.id, institution: running[name], expected_revision: now.institution.revision, binding: { role, reason: "", ...holder } }), `rebind ${role}`);
  };
  for (const name of ["operations", "improvement", "product", "research"]) await approveModel(name);
  tell(`${Object.values(org).map((o) => `- ${o.title}: ${o.approved!.institution.interactions.length} steps, \`${o.approved!.institution.world_ref}\``).join("\n")}\n\nEach was approved with a code typed in Horizon's own terminal.`);

  part("The second machine lets headquarters ask its research team");
  const theirs = org.research!.approved!.institution;
  const proposed = await lab.go("institution.propose", { title: "Research lab", manifest: theirs, bindings: [{ role: "ResearchAnalyst", ...(MODEL ? expert("Ada") : facts("topic")), reason: "" }, { role: "Skeptic", ...(MODEL ? expert("Bram") : { substrate: "program", participant: "facts.compare", instructions: "size >= 0" }), reason: "" }, { role: "ResearchSteward", ...person("Lena"), reason: "" }] });
  await lab.go("institution.activate", { institutionId: proposed.institutionId, expectedDigest: proposed.digest });
  const { code, id: guest } = await lab.go("cell.invite", { institutionId: proposed.institutionId, name: "GodSpeed AI headquarters", url: `http://127.0.0.1:${lab.door}`, workspaceId: lab.folder, limits: { open: 3, perDay: 20 }, expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
  await visit("organization");
  await put("operations", { OperationsAnalyst: facts(OPERATIONS_NEEDS.join(", ")), OperationsChecker: person(), ClosingGate: { substrate: "program", participant: "facts.compare", instructions: "used_percent <= 100" }, Founder: person() });
  await page.reload(); await page.locator(".desk").waitFor(); await page.locator('[data-view="organization"]').click();
  await taken(post("/together", { op: "cells" }), "asking for the other machines");
  await page.getByText("Teams on other machines").click();
  await page.getByRole("button", { name: "Use a code you were given" }).click();
  await page.getByLabel("The code").fill(code as string); await page.getByLabel("What they should call you").fill("Headquarters");
  const joining = printed.length;
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await typeCode(joining);
  await page.getByText("Connected. You can now let that team hold a role.").waitFor();
  await picture("1-other-machines");
  const { hosts } = (await taken(post("/together", { op: "cells" }), "cells")).cells, host = hosts[0].participant as string;
  must(hosts.length === 1, "joining once made more than one connection");
  const mine = (await hq.go("cell.list")) as Any, far = (await lab.go("cell.list")) as Any;
  hq.allow([`cell:${far.cellId}`]); lab.allow([`cell:${mine.cellId}/institution:${proposed.institutionId}`]);
  tell("Joined on Horizon's screen with a code from the other machine. Each machine's SEA-Forge then allowed that one other machine by name: asking it at headquarters, taking on work for that one team at the lab.");

  // With a model, Improvement reads its cost with a fixed program first. Asked to Operations, Sam would verify the reading there and
  // could then not release what rests on it: Workbench keeps whoever did part of the work from settling it. The role goes
  // back to Operations when the change is adopted, before C.
  await put("improvement", { OperationsPartner: MODEL ? facts(OPERATIONS_NEEDS.join(", ")) : { substrate: "institution", participant: running.operations!, instructions: "" }, ImprovementAnalyst: MODEL ? expert("Iris", "Answer in at most six short sentences. You answer for the cost of running. Look at the organization before you answer. When the same trouble keeps coming back in your team's cases, propose a change with your answer and cite those cases. When your work and another team's standing duty get in each other's way, report that conflict with your answer. When the records you are given show that a check a person makes was never refused for one kind of case, end your answer with one line on its own, exactly: Proposal: ask <step> only when <one comparison on one fact>.") : facts("severity"), ImprovementReviewer: MODEL ? expert("Jonas") : { substrate: "program", participant: "facts.compare", instructions: "used_percent >= 0" }, Founder: person() });
  await put("product", { ResearchPartner: { substrate: "institution", participant: host, instructions: "" }, ProductEngineer: MODEL ? expert("Pia") : facts("topic"), ProductReviewer: MODEL ? expert("Rolf") : { substrate: "program", participant: "facts.compare", instructions: "size >= 0" }, ProductSteward: person() });
  tell(`Operations measures with fixed checks and Sam verifies. ${MODEL ? "Improvement reads its cost with a fixed check until the first change is adopted, then gives that step to Operations." : "Improvement gives its first step to Operations, on the same machine."} Product gives its first step to the research lab, on the other one.`);

  part("Standing responsibilities");
  const duty = async (name: string, title: string, serves: Any, owner: string, direction: string, watches: Any[], done_when: string[], limits: Any, claims: Any[] = [], may_look = false, alongside = false): Promise<string> => {
    const w = (await taken(post("/work", { op: "duty", id: org[name]!.id, institution: running[name], terms: { title, direction, serves, owner, watches, done_when, limits, claims, priority: 5, ends: new Date(Date.now() + 7 * 86_400_000).toISOString(), workspace: hq.folder, start_now: false, may_look } }), title)).work!;
    const d = w.duties!.find((x) => x.terms.title === title && x.status === "proposed")!;
    await approving(() => post("/work", { op: "start_duty", id: org[name]!.id, institution: running[name], duty: d.mandateId, digest: d.digest, alongside }), `start ${title}`);
    return d.mandateId;
  };
  lookBack = async () => ({ attention: await hq.items(), teams: Object.fromEntries(await Promise.all(["operations", "improvement", "product"].filter((n) => org[n]).map(async (n) => [n, (await workOf(org[n]!.id)).institutions.find((i) => i.institution.institutionId === running[n])?.cases.slice(-3)] as const))) });
  const heard = (type: string) => [{ kind: "event", source: "this-computer", type, when: null }, { kind: "calendar", recurrence: { kind: "daily", time: "04:00", timezone: "UTC" } }];
  const measureOf = (name: string): Any => { const m = org[name]!.approved!.institution.measures?.[0]; return m ? { kind: "measure", name: m.name } : { kind: "step", name: org[name]!.approved!.institution.interactions[0]!.id }; };
  const watching = await duty("operations", "Keep the disk from filling up", measureOf("operations"), "Founder", "Look at every reported measurement and close it, or bring it to a person.", heard("disk.measured"), ["The measured share is written down", "Somebody checked it"], { open: 5, perDay: 200, tokens: 1_000_000 });
  await duty("improvement", "Keep the cost of running down", measureOf("improvement"), "Founder", "When a cost is reported, propose the smallest simplification that would lower it.", heard("cost.reported"), ["One simplification is written down with what it could let through"], { open: 1, perDay: 20, tokens: 4_000_000 }, [], true);
  const same = (await taken(post("/work", { op: "duty", id: org.operations!.id, institution: running.operations, terms: { title: "Watch the disk as well", direction: "Same", serves: measureOf("operations"), owner: "Founder", watches: heard("disk.measured"), done_when: ["Seen"], limits: { open: 1, perDay: 1, tokens: 1000 }, claims: [], priority: 5, ends: new Date(Date.now() + 86_400_000).toISOString(), workspace: hq.folder, start_now: false } }), "a second")).work!.duties!.find((d) => d.terms.title === "Watch the disk as well")!;
  must(same.overlaps.length > 0, "a duty for the same purpose was not noticed");
  await taken(post("/work", { op: "manage_duty", id: org.operations!.id, institution: running.operations, duty: same.mandateId, action: "end" }), "end the second");
  const dormant = (await workOf(org.operations!.id)).duties!.find((d) => d.mandateId === watching)!;
  must(dormant.state === "dormant" && dormant.used === 0, `it is not dormant: ${dormant.state}`);
  tell(`Two were started, each with a code. A third for the same purpose was noticed before it could start: “${same.overlaps[0]!.title}” serves it already (${same.overlaps[0]!.same}). With nothing to do they are dormant and have used ${dormant.used} tokens.`);

  part("B. Persistent work: asleep, woken by an event, settled, asleep again");
  const disk = statfsSync(ROOT), used = Math.round(100 * (1 - Number(disk.bavail) / Number(disk.blocks)));
  const observe = (type: string, eventId: string, f: Any) => hq.go("mandate.observe", { source: "this-computer", type, eventId, facts: f });
  const operationsCases = async (): Promise<WorkingInstitution["cases"]> => (await workOf(org.operations!.id)).institutions.find((i) => i.institution.institutionId === running.operations)!.cases;
  await observe("disk.measured", "disk-real", { used_percent: used, severity: used > 90 ? "high" : "low" });
  await observe("disk.measured", "disk-real", { used_percent: used, severity: used > 90 ? "high" : "low" });
  await until("the measurement waits for Sam", async () => (await hq.items()).length === 1);
  await answerOnScreen(org.operations!.title, "accept", "2-needs-you");
  await until("the case is settled", async () => (await operationsCases()).some((c) => c.status === "done"));
  must((await operationsCases()).length === 1, "the same event was worked twice");
  await until("it sleeps again", async () => (await workOf(org.operations!.id)).duties!.find((d) => d.mandateId === watching)!.state === "dormant");
  tell(`This computer's own disk was measured (${used}% used) and reported twice. One case was opened, Sam verified it in Needs You, a fixed gate settled it, and the responsibility went back to sleep.`);

  part("F. The organization is improved from its own records");
  const settleAll = async (n: number, prefix: string): Promise<{ asked: number; went_on: number; ms: number }> => {
    const t0 = Date.now(); let asked = 0, went_on = 0;
    for (let k = 0; k < n; k++) { const high = k % 4 === 3, percent = high ? 95 + (k % 5) : 40 + k; await observe("disk.measured", `${prefix}-${k}`, { used_percent: percent, severity: high ? "high" : "low" }); }
    await until(`${n} cases have ended`, async () => {
      for (const i of await hq.items()) {
        if (i.institution !== org.operations!.title) continue;
        if (i.kind === "stopped") { await hq.answer(i, "close"); continue; }
        // Two refusals in a row pause the responsibility until a person says to go on.
        if (i.kind === "paused") { await hq.answer(i, "resume"); went_on++; continue; }
        // The person refuses the readings of 96 in 100, which need somebody to act and not a signature.
        const c = (await operationsCases()).find((x) => x.caseId === i.caseId);
        if (!c) continue;
        await hq.answer(i, Number(c.facts.used_percent) >= 95 ? "fails" : "holds", "Checked"); asked++;
      }
      const d = (await workOf(org.operations!.id)).duties!.find((x) => x.status === "active" && x.terms.title.startsWith("Keep the disk"));
      // The last reading is refused too, and its case stays with the person until they close it.
      return d !== undefined && d.waiting === 0 && d.state === "dormant" && !(await hq.items()).some((i) => i.institution === org.operations!.title);
    }, 170_000, 250);
    return { asked, went_on, ms: Date.now() - t0 };
  };
  const first = await settleAll(40, "made-up");
  // The part above has fixed checks at work. Here the same cycle has Experts in it, twice, with a minute between in which nobody may be asked anything.
  if (MODEL) await journey("JRN-B", "JRN-B. A responsibility wakes, Experts do the work, Sam settles it, and it sleeps until the next event", async () => {
    const mine = async () => (await workOf(org.improvement!.id)).duties!.find((d) => d.institutionId === running.improvement && d.status === "active")!;
    const round = async (n: number): Promise<{ readonly caseId: string; readonly calls: number }> => {
      const from = calls.length;
      await observe("cost.reported", `cost-b${n}`, { used_percent: 40 + n, severity: "low", round: `b${n}` });
      // A case that stopped is not left behind: it would take the only place this duty has from the parts that follow.
      const clear = async (): Promise<void> => {
        const left = (await improvementCases()).find((x) => x.facts.round === `b${n}`);
        const item = left && (await hq.items()).find((i) => i.caseId === left.caseId && i.choices.some((c) => c.id === "close"));
        if (item) await hq.answer(item, "close");
      };
      const done = await until(`round ${n} is settled`, async () => {
        for (const i of (await hq.items()).filter((x) => x.institutionId === running.improvement)) {
          if (i.kind === "step" && i.choices[0]) await hq.answer(i, i.choices[0].id, "Checked");
          else if (i.kind === "paused") await hq.answer(i, "resume");
        }
        const c = (await improvementCases()).find((x) => x.facts.round === `b${n}`);
        return c?.status === "done" || c?.status === "stopped" ? c : null;
      }, 1_800_000, 2000).catch(async (e: unknown) => { await clear().catch(() => undefined); throw e; });
      if (done.status !== "done") { await clear(); throw new Error(`round ${n} stopped: ${done.reason}`); }
      const worked = done.steps.filter((x) => x.substrate === "expert" && x.status === "done"), settled = done.steps.filter((x) => x.substrate === "person" && x.status === "done");
      must(worked.length > 0 && settled.length > 0, `round ${n} had no Expert at work, or nobody else who settled it`);
      must(calls.slice(from).some((c) => c.ok), `no model answered in round ${n}`);
      return { caseId: done.caseId, calls: calls.slice(from).filter((c) => c.ok).length };
    };
    const first = await round(1);
    await until("it sleeps", async () => (await mine()).state === "dormant");
    await until("every model call has its answer", async () => calls.every((c) => !c.pending), 300_000);
    const quiet = calls.length, since = Date.now();
    await Bun.sleep(60_000);
    const during = calls.length - quiet, asleep = Math.round((Date.now() - since) / 1000);
    must(during === 0, `${during} model calls were made while it slept`);
    must((await mine()).state === "dormant", "it woke without an event");
    const second = await round(2);
    result.persistent = { first, asleep_seconds: asleep, calls_while_asleep: during, second };
    return `The first event took ${first.calls} model calls and Sam settled it. Then it slept: ${during} model calls in ${asleep} seconds. The second event opened another case, which took ${second.calls} model calls and was settled too.`;
  });

  // JRN-F: a model-backed team is given the records, not the answer; what it proposes is judged by the fixed test.
  let proposed_branch: string | null = null;
  if (MODEL && !LATE) await journey("JRN-F", "JRN-F. A team proposes a change from the records, and the fixed test judges it", async () => {
    // Another team's readings are not in the overview it may look at, so each reading is given with the end of its case's id.
    const answers = new Map<string, { readonly at: number; readonly in: string }[]>();
    for (const c of await operationsCases()) for (const s of c.steps) if (s.substrate === "person") { const k = `${s.interaction} ${s.verdict ?? s.status}`; answers.set(k, [...(answers.get(k) ?? []), { at: Number(c.facts.used_percent), in: c.caseId.slice(-6) }]); }
    const records = `Fact used_percent (end of the case's id), by step and answer. ${[...answers].map(([k, v]) => `${k} at ${v.sort((x, y) => x.at - y.at).map((r) => `${r.at} (${r.in})`).join(", ")}`).join("; ")}`;
    // A proposal that is turned down goes back to the team with what was said of it. Every try is kept, and the test stays the same.
    const tries: { readonly words: string; readonly verdict: string }[] = [];
    result.proposal = { tries };
    for (let n = 1; n <= 3; n++) try {
    const before = [...new Set(tries.filter((t) => t.verdict !== "none").map((t) => `${t.words} (${t.verdict})`))];
    await observe("cost.reported", `cost-records-${n}`, { used_percent: 60, severity: "low", try: n, ...inFacts("records", records), ...(before.length ? inFacts("turned_down", `Judged and turned down before: ${before.join("; ")}`) : {}) });
    const done = await until("Improvement finishes the case", async () => {
      for (const i of await hq.items()) {
        if (i.kind === "step" && i.choices[0]) await hq.answer(i, i.choices[0].id, "Checked");
        else if (i.kind === "paused") await hq.answer(i, "resume");
      }
      const mine = caseTold((await improvementCases()).filter((c) => Number(c.facts.try) === n), "records");
      // A case that stopped will not finish by itself, so the journey has failed now and says why.
      if (mine?.status === "stopped") return mine;
      return mine?.status === "done" ? mine : null;
    }, 900_000, 2000);
    if (done.status !== "done") {
      // Left in Needs You it would be tried again later, and take the only place the duty has from the next case.
      const left = (await hq.items()).find((i) => i.kind === "stopped" && i.caseId === done.caseId);
      if (left) await hq.answer(left, "close");
      throw new Error(`the team's case stopped before it was finished: ${done.reason}`);
    }
    const judged = (await taken(post("/work", { op: "improve", id: org.operations!.id, institution: running.operations, expected_rev: org.operations!.rev, from: { institution: running.improvement, case: done.caseId } }), "judge the proposal")).organization!;
    // Horizon makes no second entry for what it judged before, so a try without a new one is the same proposal again.
    const known = new Set((org.operations!.improvements ?? []).map((x) => x.at)), i = judged.improvements!.find((x) => !known.has(x.at));
    org.operations = judged;
    if (!i) throw new Error("it proposed again what was already turned down");
    tries.push({ words: i.words, verdict: String(i.verdict) });
    result.proposal = { tries, words: i.words, verdict: i.verdict, held_out: i.evaluation?.held_out, limits: i.limits };
    if (i.verdict !== "better" || !i.branch) continue;
    proposed_branch = i.branch;
    return `${tries.slice(0, -1).map((t) => `Turned down (${t.verdict}): ${t.words} `).join("")}${i.words} Judged by the criteria fixed in Horizon: ${i.verdict}.`;
    } catch (e) {
      // A try that came to no proposal counts as one, and is told like the others.
      tries.push({ words: e instanceof Error ? e.message : String(e), verdict: "none" });
    }
    throw new Error(`none of ${tries.length} proposals was judged better: ${tries.map((t) => `${t.words} (${t.verdict})`).join("; ")}`);
  });
  let ops = org.operations!;
  ops = org.operations = (await taken(post("/work", { op: "improve", id: ops.id, institution: running.operations, expected_rev: ops.rev }), "improve")).organization!;
  // The team's own proposal is the one adopted and measured when it passed.
  const { found, by } = measuredChange(proposed_branch, ops.improvements!);
  must(found.plan && found.verdict === "better" && found.branch, `no better arrangement was found: ${found.words} (${found.verdict})`);
  const branch = ops.branches.find((b) => b.id === found.branch)!, held = found.evaluation!.held_out;
  await page.reload(); await page.locator(".desk").waitFor(); await page.locator('[data-view="organization"]').click();
  await page.locator("[data-team] > .org-open", { hasText: /^GodSpeed AI operations/ }).first().click(); await page.getByRole("tab", { name: "Alternatives" }).click(); await page.locator(".org-tested").waitFor(); await picture("3-tested-improvement");
  ops = org.operations = (await approving(() => post("", { id: ops.id, expected_rev: ops.rev, op: "adopt", branch: branch.id, world_ref: branch.institution.world_ref }), "adopt")).organization!;
  // The old working copy stops taking new work; the new one takes the responsibility over. Each start is approved again.
  const retired = running.operations!;
  await put("operations", { OperationsAnalyst: facts(OPERATIONS_NEEDS.join(", ")), OperationsChecker: person(), ClosingGate: { substrate: "program", participant: "facts.compare", instructions: "used_percent <= 100" }, Founder: person() });
  const imp = (await workOf(org.improvement!.id)).institutions.find((i) => i.institution.institutionId === running.improvement)!;
  await approving(() => post("/work", { op: "rebind", id: org.improvement!.id, institution: running.improvement, expected_revision: imp.institution.revision, binding: { role: "OperationsPartner", substrate: "institution", participant: running.operations, instructions: "", reason: "" } }), "rebind");
  await taken(post("/work", { op: "retire", id: ops.id, institution: retired }), "retire the first copy");
  await duty("operations", "Keep the disk from filling up", measureOf("operations"), "Founder", "Look at every reported measurement and close it, or bring it to a person.", heard("disk.measured"), ["The measured share is written down", "It was checked when it matters"], { open: 5, perDay: 200, tokens: 1_000_000 });
  const second = await settleAll(40, "made-up-after");
  // The ten refused readings must still reach Sam; only the computed change is known to spare exactly the others.
  must(first.asked === 40 && second.asked >= 10 && (proposed_branch !== null || second.asked === 10), `every reading should reach Sam before, and the ten severe ones after: ${first.asked}, ${second.asked}`);
  must(second.asked < first.asked, `the person was asked as often as before: ${first.asked}, then ${second.asked}`);
  Object.assign(result, { improvement: { proposed_by: by, noticed: found.words, condition: found.plan.finding.condition, held_out: held, asked_before: first.asked, asked_after: second.asked, went_on_before: first.went_on, went_on_after: second.went_on, ms_before: first.ms, ms_after: second.ms, cases_each: 40, limits: found.limits } });
  tell(`${by === "model" ? "The team proposed" : "Horizon noticed"}: “${found.words}” It drew the change from ${found.plan.split.found.length} cases and tested it on ${held.cases} others: ${held.person_steps} requests to a person before, ${held.still_asked} with it, ${held.missed_stops} of ${held.stops} refusals missed. Sam adopted it as version ${ops.approved!.version} with a code.\n\nThe same 40 invented measurements, before and after: Sam was asked **${first.asked}** times, then **${second.asked}**. Each time two refusals in a row had paused the responsibility, Sam also said to go on (${first.went_on} times, then ${second.went_on}). Every refusal was still asked for.`);

  // Experts see the case and nothing else of this computer, so what is known has to be said. From scripts/standing-scale.ts in Workbench, 2026-12-27.
  const MEASURED = "This is all that was measured; give it to whoever looks into it: to look for due work, Workbench takes 0.6 ms and 8 reads with 30 teams, 17 ms and 56 reads with 300, and 104 ms and 542 reads with 3,000. Reading Needs You takes 1 to 7 ms at every size. Nobody has timed the page itself.";
  if (!MODEL) tell("\nThe Experts' work in A, C, D and E was left out: no model was given. Fixed checks stood in for them.");
  if (LATE) tell("\nA, C, D, E and the settling were left out on request (`--late-only`)."); else {
  part(MODEL ? "A. One person says what they want" : "A. One person gives a team a case");
  let given = "Make the desk's organization page open faster: say what the likely cause is and the smallest change worth trying.";
  if (MODEL) {
    await visit("organization");
    await page.locator("#org-want-words").fill("The organization page of Horizon feels slow to open when there are many teams. I want to know why, and I want one small change proposed for it. " + MEASURED);
    const t0 = Date.now(), read = page.waitForResponse((r) => r.url().endsWith("/desk/organization/together") && (r.request().postData() ?? "").includes('"op":"read"'), { timeout: 200_000 });
    await page.locator(".org-ask").getByRole("button", { name: "Go", exact: true }).click();
    // Words the desk can answer from what it already knows are answered with no model; the person then asks which team could.
    const elsewise = page.getByRole("button", { name: /Ask which team could/ });
    if (await elsewise.waitFor({ timeout: 3000 }).then(() => true, () => false)) await elsewise.click();
    const got = await read, { plan } = (await got.json()) as { plan?: DirectionPlan };
    result.draft = JSON.parse(got.request().postData() ?? "{}").answer;
    if (!plan) tell("The model's plan could not be read, and the page said so. Nothing was started; the team is given its case by hand.");
    await picture("4-direction");
    result.direction = { ms: Date.now() - t0, plan };
    const mine = plan?.parts.findIndex((p) => p.kind === "case" && p.institution === running.product) ?? -1;
    if (plan) tell(`A model drafted, in ${((Date.now() - t0) / 1000).toFixed(0)} s, from the teams that really work:\n${plan.parts.map((p) => `- ${p.team}, ${p.kind}: ${p.title}`).join("\n") || "- nothing"}\n${plan.dropped.map((d) => `- left out: ${d}`).join("\n")}`);
    if (plan && mine >= 0) { given = plan.parts[mine]!.text; const give = page.getByRole("button", { name: "Give it to them" }).nth(plan.parts.slice(0, mine).filter((p) => p.kind === "case").length), from = printed.length;
      // New work is proved the person's: the code from Horizon's terminal is typed and the button pressed again.
      await give.click(); await typeCode(from); await give.click(); await page.getByText(/Given to GodSpeed AI product/).waitFor(); }
    else { tell("\nIt gave Product no case, so the case was written by hand."); await approving(() => post("/work", { op: "open", id: org.product!.id, institution: running.product, text: given, facts: { topic: "speed", size: 1 }, done_when: ["One cause is named", "One small change is proposed"] }), "open"); }
  } else await approving(() => post("/work", { op: "open", id: org.product!.id, institution: running.product, text: given, facts: { topic: "speed", size: 1 }, done_when: ["One cause is named", "One small change is proposed"] }), "open");
  const product = async () => (await workOf(org.product!.id)).institutions.find((i) => i.institution.institutionId === running.product)!.cases.at(-1)!;

  /** Steps are listed by name, not in the order they are done, so they are asked for by name. */
  const stepOf = (c: { readonly steps: readonly any[] } | undefined, id: string): Any => { const s = c?.steps.find((x) => x.interaction === id); must(s, `there is no step ${id}`); return s; };

  part("C. A second team works at the same time, and asks a third, as its bindings say");
  const improving = async () => caseTold(await improvementCases(), "asked_before");
  await observe("cost.reported", "cost-1", { used_percent: 45, severity: "low", asked_before: first.asked, asked_after: second.asked });
  const partner = await until("Operations settled its part", async () => { const c = await improving(), s = c && stepOf(c, "inspect-running-cost"); return s?.status === "done" ? s : null; });
  tell(`A reported cost woke Improvement, which asked Operations. Operations opened a case of its own under its own rules, settled it without a person, and Improvement received: “${partner.output.replaceAll("\n", " ").slice(0, 200)}”`);

  part("D and E. The other machine does its part, through crashes on both sides");
  const at = async () => (await lab.go("institution.read", { institutionId: proposed.institutionId })).cases as Any[];
  await until("the lab has the case", async () => (await at()).length === 1);
  await lab.kill();
  await until("headquarters says the lab cannot be reached", async () => /cannot be reached/.test(String(stepOf(await product(), "examine-problem").note)), 90_000);
  must(stepOf(await product(), "examine-problem").status === "working", "an unreachable cell changed the step");
  await hq.kill(); await hq.start(); await lab.start();
  tell("The lab was killed while it had the case. Headquarters said it could not be reached and kept the step open; nothing was approved or done in its place. Then headquarters was killed too, and both were started again.");
  const theirsToSay = await until("the lab's steward is asked", async () => (await lab.items()).find((i) => i.step?.startsWith("publish")) ?? (await Promise.all((await lab.items()).filter((i) => i.kind === "stopped").map(async (i) => { tell(`- The lab's work stopped (“${i.because.slice(0, 160)}”); its steward tried again.`); await lab.answer(i, "again"); })), null), MODEL ? 1_200_000 : 60_000, 1000);
  must(!(await hq.items()).some((i) => i.step?.startsWith("publish")), "the lab's decision was offered at headquarters");
  await lab.answer(theirsToSay, "done", "Published for headquarters");
  const back = await until("the finding is back", async () => { const s = stepOf(await product(), "examine-problem"); return s.status === "done" ? s : null; }, 90_000);
  must((await at()).length === 1, "the lab did the work twice");
  must(back.receipt?.envelope && back.receipt.signature, "no signed receipt was kept");
  tell(`Only the lab's own steward could settle it there. The lab had one case, not two, after both crashes. Headquarters kept the lab's signed receipt, with ${back.receipt.envelope.body.evidence.length} pieces of evidence named by digest.`);

  part("The person settles, in Needs You");
  for (const [who, read, words] of [["Improvement", improving, org.improvement!.title], ["Product", product, org.product!.title]] as const) {
    let again = 0;
    const reached = await until(`${who} reaches Sam`, async () => {
      const mine = await read();
      if (mine?.steps.some((s) => s.status === "waiting")) return "waiting";
      for (const i of await hq.items()) if (i.kind === "stopped" && i.caseId === mine?.caseId) {
        // Tried twice more at most: trying until a model happens to pass would prove nothing.
        if (again === 2) return `stopped three times: ${i.because}`;
        await hq.answer(i, "again");
        again++;
        tell(`- ${i.institution} stopped (“${i.because.slice(0, 160)}”); Sam said to try again.`);
      }
      return null;
    }, MODEL ? 600_000 : 60_000, 1000);
    must(reached === "waiting", `${who} ${reached}`);
    const caseId = (await read())?.caseId;
    must(caseId, `${who} has no case to answer`);
    const stepItem = await until(`${who}'s step is in Needs You`, async () => (await hq.items()).find((i) => i.kind === "step" && i.caseId === caseId), 60_000, 500);
    await answerOnScreen(words, "accept", `5-${who.toLowerCase()}`, stepItem.id);
    const c = await until(`${who} is settled`, async () => { const x = await read(); return x?.status === "done" ? x : null; });
    tell(`- **${who}** settled. ${c.steps.filter((s) => s.substrate === "expert").map((s) => `${s.participant} (${s.interaction}, ${s.tokens ?? "?"} tokens)`).join(", ")}`);
    writeFileSync(join(OUT, `${who.toLowerCase()}-case.json`), `${JSON.stringify(c, null, 2)}\n`);
  }
  await lab.go("cell.withdraw", { id: guest });
  await approving(() => post("/work", { op: "open", id: org.product!.id, institution: running.product, text: "One more", facts: { topic: "x", size: 1 }, done_when: [] }), "open after withdrawal");
  const no = await until("the step is refused", async () => { const s = stepOf(await product(), "examine-problem"); return s.status === "failed" ? s : null; });
  tell(`\nThe lab then took its permission back. The next request was refused, and headquarters says so: “${no.note}”`);
  const again = await post("/together", { op: "join", code, name: "Headquarters" });
  must(!again.ok, "the old invitation let headquarters back in");
  tell(`The old code does not bring it back: “${again.message}”`);
  const outside = no.note;

  // The other machine withdrew its permission above, so Product's first step needs a holder here before it can work again.
  await rebind("product", "ResearchPartner", MODEL ? expert("Pia", "Look at the organization before you answer.") : facts("topic"));
  if (MODEL) {
    await journey("JRN-C", "JRN-C. Two teams find what they have in common without being told", async () => {
      // Neither is bound to the other, and what each is told names neither the other nor what they share.
      const { product, improvement } = JOURNEY_C;
      const standing = (name: "product" | "improvement", owner: string, serves: Any) =>
        duty(name, JOURNEY_C[name].title, serves, owner, JOURNEY_C[name].direction, heard(JOURNEY_C[name].event), ["What was found is written down", "What else it touches is said"], { open: 1, perDay: 6, tokens: 4_000_000 }, [], true, true); // each team already has a duty for the same measure; Sam says both should go on
      const openMatters = async () => ((await hq.go("organization.overview", {})) as { conflicts: Matter[] }).conflicts;
      const before = [...(await hq.items()).map((i) => i.id), ...(await openMatters()).map((m) => m.id)];
      const started: [string, string][] = [];
      try {
        started.push(["product", await standing("product", "ProductSteward", measureOf("product"))]);
        // Improvement already looks after its measure, so this one serves a step of its own.
        started.push(["improvement", await standing("improvement", "Founder", { kind: "step", name: org.improvement!.approved!.institution.interactions[0]!.id })]);
        // Improvement asks operations to look first, and operations does not look without what was measured.
        // Each hears of the other's matter with its next piece of work, as in any week: what is measured is measured again, and Sam
        // releases what is finished. Neither is told anything new.
        let rounds = 0;
        const found = await until("the two teams bring Sam one decision", async () => {
          const items = await hq.items(), work = { product: await workOf(org.product!.id), improvement: await workOf(org.improvement!.id) };
          const dutiesOf = (n: "product" | "improvement") => (work[n].duties ?? []).filter((d) => d.institutionId === running[n] && d.status === "active");
          const side = (n: "product" | "improvement") => ({ team: running[n]!, duties: dutiesOf(n).map((d) => d.mandateId) });
          let decision: AttentionItem | undefined;
          try { decision = oneDecision(items, before, [side("product"), side("improvement")], await openMatters()); } catch (several) { return several as Error; }
          for (const i of items) {
            if (before.includes(i.id) || ![running.product, running.improvement].includes(i.institutionId)) continue;
            const say = i.kind === "stopped" ? "close" : i.kind === "paused" ? "resume" : i.kind === "step" ? ["done", "holds"].find((c) => i.choices.some((x) => x.id === c)) : undefined;
            if (say) await hq.answer(i, say, "Read and released");
          }
          const idle = (["product", "improvement"] as const).every((n) => dutiesOf(n).find((d) => d.terms.title === JOURNEY_C[n].title)?.state === "dormant");
          // Work still under way could bring a second question, so the answer is read when both are at rest.
          if (idle && decision) return decision;
          if (idle && rounds < 5) {
            rounds++;
            await observe(product.event, `slow-${rounds}`, { ...product.measured, note: product.note });
            await observe(improvement.event, `grew-${rounds}`, { ...improvement.measured, note: improvement.note });
          }
          return null;
        }, 3_000_000, 5000);
        if (found instanceof Error) throw found;
        // Whatever one team brought up by itself is no part of the decision, and is shown to whoever reads the record.
        const matters = (await openMatters()).filter((m) => !before.includes(m.id));
        result.found_together = { rounds, decision: found, matters };
        return `After ${rounds} rounds of work, and without being told, they brought Sam one decision: ${found.asks} ${found.because.slice(0, 500)}`;
      } finally {
        // Ended, so that the four responsibilities of G are not refused as looking after the same thing.
        for (const [name, id] of started) await taken(post("/work", { op: "manage_duty", id: org[name]!.id, institution: running[name], duty: id, action: "end" }), `end ${name}`);
      }
    });
  }

  await journey("JRN-G", "JRN-G. Four standing responsibilities together under one person", async () => {
    await put("research", { ResearchAnalyst: MODEL ? expert("Ada") : facts("topic"), Skeptic: MODEL ? expert("Bram") : { substrate: "program", participant: "facts.compare", instructions: "size >= 0" }, ResearchSteward: person() });
    // Operations measured with a fixed program until now. With a model, each of the four teams is model-backed.
    if (MODEL) await rebind("operations", "OperationsAnalyst", expert("Otto", "State the measured value from the case in one sentence."));
    await duty("product", "Keep the desk usable", measureOf("product"), "ProductSteward", "Look into each reported defect and propose one fix.", heard("defect.reported"), ["One cause is named"], { open: 1, perDay: 6, tokens: 4_000_000 });
    await duty("research", "Keep claims checked", measureOf("research"), "ResearchSteward", "Test each reported claim and say what would refute it.", heard("claim.made"), ["The claim and its weakest point are written down"], { open: 1, perDay: 6, tokens: 4_000_000 });
    const four = ["operations", "improvement", "product", "research"] as const;
    const casesOf = async (n: string): Promise<WorkingInstitution["cases"]> => (await workOf(org[n]!.id)).institutions.find((i) => i.institution.institutionId === running[n])?.cases ?? [];
    const before = Object.fromEntries(await Promise.all(four.map(async (n) => [n, (await casesOf(n)).map((c) => c.caseId)] as const)));
    // GodSpeed's own records: the last changes made to this repository.
    const records = spawnSync("git", ["log", "-5", "--format=%h %s"], { encoding: "utf8" }).stdout.trim().slice(0, 600);
    must(records, "this repository's history could not be read");
    await observe("disk.measured", "disk-g", { used_percent: used, severity: used > 90 ? "high" : "low" });
    await observe("cost.reported", "cost-g", { used_percent: 45, severity: "low", ...inFacts("records", records) });
    await observe("defect.reported", "defect-1", { topic: "speed", size: 1, ...inFacts("records", records) });
    await observe("claim.made", "claim-1", { topic: "speed", size: 1, ...inFacts("records", records) });
    let missing: string[] = [];
    const worked = new Set<string>();
    const state = await until("all four have worked and something waits for Sam", async () => {
      const teams = await Promise.all(four.map(async (n) => ({ name: n, before: before[n]!, cases: await casesOf(n), dutyActive: (await workOf(org[n]!.id)).duties?.some((d) => d.institutionId === running[n] && d.status === "active") ?? false })));
      const waiting = await hq.items();
      missing = everWorked(worked, stillMissing({ teams, waiting: waiting.length, outside, model: Boolean(MODEL) }), teams);
      return missing.length === 0 ? { waiting } : null;
    }, MODEL ? 1_800_000 : 120_000, 2000).catch((error: unknown) => { throw new Error(`${error instanceof Error ? error.message : String(error)}; still missing: ${missing.join("; ")}`); });
    return `Four responsibilities were active and each worked a new case. ${state.waiting.length} matters wait for Sam. Outside authority: “${outside}”`;
  });
  }
  await visit("organization"); await page.locator("[data-team] > .org-open", { hasText: /^GodSpeed AI operations/ }).first().click(); await page.getByRole("tab", { name: "At work" }).click(); await page.waitForTimeout(800); await picture("6-at-work");

  if (HOLD) {
    await lab.go("cell.withdraw", { id: guest });
    await approving(() => post("/work", { op: "open", id: org.product!.id, institution: running.product, text: "Find out why the organization page is slow with many teams", facts: { topic: "speed", size: 1 }, done_when: ["One cause is named"] }), "open");
    await observe("disk.measured", "disk-tonight", { used_percent: 93, severity: "high" });
    await observe("cost.reported", "cost-tonight", { used_percent: 92, severity: "low", note: "Almost all of the cost is writing every disk measurement to the record." });
    await until("something waits for a person", async () => (await hq.items()).length >= 2, 120_000);
    await lab.stop(); // it withdrew, and is no part of what follows
    // What lets another browser in stays in the run's own folder, for this user only, and goes with it.
    const paired = join(root, "paired.json"); writeFileSync(paired, JSON.stringify(await page.context().storageState()), { mode: 0o600 });
    writeFileSync(HOLD, JSON.stringify({ paired, horizon: url, workbench: hq.url }));
    console.log("held");
    await until("it is let go", async () => !existsSync(HOLD), 7_200_000, 1000);
  }
  if (MODEL && !HOLD) await journey("G", "G. An agent proposes a change with evidence, and a person answers it", async () => {
    const note = "The same as last time: almost all of the cost is writing every disk measurement to the record, and nobody reads the ordinary ones.";
    for (let k = 2; k <= 5 && !(await matter("change")); k++) {
      const before = (await improvementCases()).length;
      // Low enough that Operations does not ask Sam to verify it: who did part of the work may not release it, and Sam is the only person here.
      await observe("cost.reported", `cost-${k}`, { used_percent: 45, severity: "low", note });
      let again = 0;
      await until(`cost report ${k} is worked and ended`, async () => {
        for (const i of await hq.items()) {
          if (i.kind === "change" || i.kind === "conflict") continue;
          if (i.kind === "stopped") { tell(`- ${i.institution} stopped (“${i.because.slice(0, 160)}”).`); await hq.answer(i, again++ < 2 ? "again" : "close"); }
          else if (i.kind === "paused") await hq.answer(i, "resume");
          else if (i.kind === "step" && i.choices[0]) await hq.answer(i, i.choices[0].id, "Checked");
        }
        const cases = await improvementCases();
        return cases.length > before && cases.every((c) => c.status === "done" || c.status === "stopped") && !(await hq.items()).some((i) => i.kind === "stopped");
      }, 1_500_000, 2000); // an Expert that looks at the records several times, on a model that takes most of a minute an answer
    }
    const listed = ((await hq.go("change.list")).changes ?? []) as Any[];
    result.changes = listed;
    const said = listed.map((c) => `- ${c.kind} by ${c.by.holder}, ${c.status}: ${c.reason} (shows ${c.shows}; ${c.evidence.length} cases) ${c.because}`).join("\n");
    const item = await matter("change");
    must(item, listed.length ? `the agent proposed, and Workbench put nothing to a person:\n${said}` : "the model proposed no change");
    const proposed = listed.find((c) => item.id === c.id || item.id === `change:${c.id}`), done = new Set((await improvementCases()).filter((c) => c.status === "done").map((c) => c.caseId));
    must(proposed && proposed.by.institution === running.improvement, `what waits is not Improvement's proposal:\n${said}`);
    must(proposed.evidence.filter((e: Any) => e.shows && done.has(e.caseId)).length >= 3, `it does not rest on three finished cases of the team that show it:\n${said}`);
    await answerOnScreen(org.improvement!.title, "accept", "7-proposed-change", item.id);
    const after = await until("the change is decided", async () => (((await hq.go("change.list")).changes ?? []) as Any[]).find((c) => (item.id === c.id || item.id === `change:${c.id}`) && c.status !== "waiting"), 90_000);
    return `${said}\n\nThe person was asked: “${item.asks}” and answered “${item.choices[0]!.label}”. It is now ${after.status}. ${after.because}`;
  });

  if (MODEL && !HOLD) await journey("H", "H. Two responsibilities clash, and a person settles it", async () => {
    let item = await matter("conflict");
    if (item) {
      await answerOnScreen(item.institution, "accept", "8-clash", item.id);
      return `An Expert reported it, in work it did before this part began. The person was asked: “${item.asks}” (${item.because}) and answered “${item.choices[0]?.label}”.`;
    }
    tell("No Expert reported a clash. What follows is one the products find by themselves, from what two responsibilities claim; no model is in it.");
    const confirmed = async (send: () => Promise<Reply>, what: string): Promise<void> => { const from = printed.length, first = await send(); if (first.ok) return; must(/onfirm/.test(first.message ?? ""), `${what}: ${first.message}`); await typeCode(from); await taken(send(), what); };
    await confirmed(() => post("/work", { op: "resource", id: org.operations!.id, institution: running.operations, resource: "founder-hours", amount: 1, why: "Sam has one hour for this each day" }), "one hour");
    for (const [name, title] of [["operations", "Review the disk weekly"], ["improvement", "Review the cost weekly"]] as const)
      await duty(name, title, { kind: "step", name: org[name]!.approved!.institution.interactions.at(-1)!.id }, "Founder", "Look once and write down what you see.", [{ kind: "event", source: "this-computer", type: `${name}.review`, when: null }], ["It is written down"], { open: 1, perDay: 2, tokens: 1_000_000 }, [{ resource: "founder-hours", amount: 1 }]);
    // Improvement's Experts take a while over it, and hold the hour as long. Operations would be done at once and hold nobody up.
    await observe("improvement.review", "cost-review-1", { used_percent: 40, severity: "low" });
    await until("the first review is under way", async () => (await improvementCases()).some((c) => !["done", "stopped"].includes(c.status)));
    await observe("operations.review", "disk-review-1", { used_percent: 40, severity: "low" });
    item = await until("the clash is put to a person", async () => (await hq.items()).find((i) => i.kind === "conflict" || (i.kind === "resource" && i.choices.some((c) => c.id === "first"))), 90_000);
    await answerOnScreen(item.institution, "accept", "8-clash", item.id);
    return `The person was asked: “${item.asks}” (${item.because}) and answered “${item.choices[0]?.label}”.`;
  });
  const spent = calls.filter((c) => c.ok), sorted = spent.map((c) => c.ms).sort((a, b) => a - b);
  Object.assign(result, { model: MODEL ? { id: MODEL_ID, calls: calls.length, failed: calls.length - spent.length, coordinating: calls.filter((c) => c.coordinating).length, p50_ms: sorted[Math.floor(sorted.length / 2)] ?? null } : null, tool_refusals: [...refusals], on_screen_answers: clicks, seconds: Math.round((Date.now() - began) / 1000) });
  if (MODEL) tell(`\n${calls.length} model calls to ${MODEL_ID}, ${calls.length - spent.length} of them failed; ${result.model.coordinating} were made by coordinators and ${calls.length - result.model.coordinating} by the workers and the draft.`);
  failed = Object.values<Any>(result.journeys ?? {}).some((j) => j.outcome === "failed");
} catch (error) {
  tell(`\n**Stopped.** ${error instanceof Error ? error.message : String(error)}`);
  const state = await (lookBack as (() => Promise<unknown>) | null)?.().catch((e: unknown) => String(e));
  writeFileSync(join(OUT, "stopped.json"), JSON.stringify({ at: new Date().toISOString(), state, calls }, null, 1));
  const page = browser?.contexts()[0]?.pages()[0]; await page?.screenshot({ path: join(OUT, "stopped.png"), fullPage: true }).catch(() => undefined);
} finally {
  Object.assign(result, { ok: !failed });
  writeFileSync(join(OUT, "REPORT.md"), `${report.join("\n")}\n`); writeFileSync(join(OUT, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
  await browser?.close(); horizon?.kill(); await horizon?.exited; await hq.stop(); await lab.stop(); counter?.stop(true);
  rmSync(root, { recursive: true, force: true });
}
console.log(`\n${failed ? "FAILED" : "PASSED"}. Report and pictures: ${OUT}`);
process.exit(failed ? 1 : 0);
