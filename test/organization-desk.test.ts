/** The desk's side of the organization view: what leaves while presenting, its own terminal, and the small rules of the screen. */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { OrganizationCompiler } from "../src/adapters/domainforge-cli.ts";
import { changeOrganization } from "../src/capabilities/organization.ts";
import type { Institution, Interaction } from "../src/domain/organization/manifest.ts";
import { lanesOf } from "../src/ui/desk/organization/Lanes.tsx";
import { readWithAgent } from "../src/ui/desk/organization/client.ts";
import { documentId, resultName, slugOf, stepId } from "../src/ui/desk/organization/names.ts";
import { factsAsked, firstScenario, shared } from "../src/ui/desk/organization/scenario.ts";
import { turns } from "../src/ui/desk/organization/turns.ts";
import { nothingFound } from "../src/ui/desk/organization/words.ts";
import { inForeground, openOwnTerminal } from "../src/ui/desk/own-terminal.ts";
import { rowsOf, type Pull } from "../examples/organizations/godspeed/records-from-github.ts";
import { startDeskApp } from "./support/desk-app.ts";

setDefaultTimeout(30_000);
const ROOT = join(import.meta.dir, "..");
const CHARTER = readFileSync(join(ROOT, "examples/organizations/research/documents/CHARTER.md"), "utf8");
const step = (id: string, performed_by: string | null, more: Partial<Interaction> = {}): Interaction => ({ id, semantic_ref: `r::${id}`, declaration_key: `concept:${id}`, resource: id, from: "A", to: "A", performed_by, kind: "work", after: [], reviews: null, when: null, requires_person: false, within_minutes: null, evidence: null, basis: "declared", source: [], ...more });
const institution = (interactions: readonly Interaction[], namespace = "institute", world_ref = `world:${namespace}`): Institution => ({ schema_version: "domainforge-institution/v1", status: "proposed", namespace, world_ref, units: [], roles: ["Analyst", "Skeptic"].map((name) => ({ name, semantic_ref: `r::${name}`, units: [], performs: [], reviews: [], independent_of: [], may_be: [] })), interactions, policies: [], measures: [], gaps: [] });
const create = { op: "create", title: "Secret institute", namespace: "institute", origin: "designed", synthetic: true, documents: [{ id: "CHARTER", title: "CHARTER.md", text: CHARTER }] };

test("Presenting turned on while an organization is being answered keeps the answer here", async () => {
  let base = "", turnOn = false, worldRef = "";
  const present = async (on: string): Promise<void> => { await fetch(`${base}/desk/presenting`, { method: "POST", redirect: "manual", body: new URLSearchParams({ on, return: "" }) }); };
  const late = async (): Promise<void> => { if (turnOn) await present("1"); };
  const compiler: OrganizationCompiler = { compile: async (sea, namespace) => {
    await late();
    worldRef = `world:${namespace}@sha256:${createHash("sha256").update(sea).digest("hex")}`;
    return { state: "compiled", institution: institution([step("draft-finding", "Analyst")], namespace, worldRef), event_map: { schema_version: "domainforge-event-map/v1", namespace, world_ref: worldRef, operations: [], concepts: [] } };
  } };
  const app = await startDeskApp({ organizationCompiler: compiler, workshop: () => ({ kind: "ready", client: { invoke: async () => { await late(); return { institutions: [] }; } } as never }) });
  base = app.base;
  try {
    const ports = { store: app.application.runtime.runtime.store, who: { tenant: app.application.caller.tenant, operator: app.application.caller.actor.id }, now: () => new Date("2026-11-06T10:00:00Z"), compiler, confirm: async () => null };
    const made = await changeOrganization(ports, create);
    const o = await changeOrganization(ports, { op: "approve", id: made.id, expected_rev: made.rev, world_ref: worldRef });
    const asks: (() => Promise<Response>)[] = [
      () => fetch(`${base}/desk/organization?id=${o.id}`),
      () => fetch(`${base}/desk/organization?id=${o.id}&ask=reading`),
      () => app.post("/desk/organization", { ...create, namespace: "another" }),
      () => fetch(`${base}/desk/organization/work?id=${o.id}`),
      () => app.post("/desk/organization/work", { op: "propose", id: o.id, bindings: [{ role: "Analyst", substrate: "person", participant: "Ada", instructions: "", reason: "" }] }),
    ];
    for (const [n, ask] of asks.entries()) {
      turnOn = false; await present("0");
      // The reading request is answered from the store and the compiler, the work answers also from Workbench.
      turnOn = true;
      const reply = await ask(), text = await reply.text();
      expect([n, reply.status, text]).toEqual([n, 403, ""]);
    }
  } finally { await app.stop(); }
});

test("a question too long to ask is answered as too long, never as an empty one", async () => {
  const app = await startDeskApp({ workshop: () => ({ kind: "ready", client: {} as never }) });
  try {
    const reply = await app.post("/desk/ask", { words: "w".repeat(70_000), request: crypto.randomUUID() });
    expect(reply.status).toBe(413);
    expect(await reply.text()).not.toContain("Say what you want");
  } finally { await app.stop(); }
});

test("documents too long for the agent are refused before anything is sent", async () => {
  const real = globalThis.fetch, sent: string[] = [];
  globalThis.fetch = (async (url: string) => { sent.push(url); return Response.json({ ok: true, words: "w".repeat(70_000) }); }) as unknown as typeof fetch;
  try {
    expect(await readWithAgent("o", () => true)).toMatchObject({ ok: false, message: expect.stringContaining("too long") });
    expect(sent.filter((u) => u === "/desk/ask")).toEqual([]);
  } finally { globalThis.fetch = real; }
});

describe("the terminal Horizon was started in", () => {
  test("is read only when this process is known to be in front", () => {
    const linux = (group: number, front: number) => ({ platform: "linux", stat: () => `9 (bun (x)) S 1 ${group} 9 34816 ${front} 0`, ps: () => "" });
    const other = (out: string) => ({ platform: "darwin", stat: () => { throw new Error("no /proc"); }, ps: () => out });
    expect([inForeground(linux(5, 5)), inForeground(linux(5, 6)), inForeground(other(" 5  5\n")), inForeground(other("5 6")), inForeground(other("")), inForeground({ ...other(""), ps: () => { throw new Error("no ps"); } })]).toEqual([true, false, true, false, false, false]);
    const tty = Object.assign(new PassThrough(), { isTTY: true }) as unknown as NodeJS.ReadStream;
    expect(openOwnTerminal(tty, () => false)).toBeNull();
    const open = openOwnTerminal(tty, () => true);
    expect(open).not.toBeNull();
    open!.close();
  });

  test.skipIf(!Bun.which("script") || process.platform !== "linux").each([["", "while it still reads its terminal"], ["\x04", "after Ctrl+D, which alone does not end it"]])("Ctrl+C ends a Horizon started without serve (first sent: %j, %s)", async (first) => {
    const data = mkdtempSync(join(tmpdir(), "own-terminal-")), config = join(data, "horizon.toml");
    const { horizonDocument, writeConfig } = await import("./support/config.ts");
    await writeConfig(config, { ...horizonDocument({ storePath: join(data, "d.sqlite"), secretPath: join(data, "launch.secret") }), server: { port: 0, bind_host: "127.0.0.1" } });
    const proc = Bun.spawn(["script", "-qfec", `bun run src/main.ts`, "/dev/null"], { cwd: ROOT, stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, HORIZON_CONFIG: config, HORIZON_SETUP: "", HORIZON_TERMINAL_SOCKET: "", HORIZON_SECRET_FILE: join(data, "launch.secret"), HORIZON_AGENT_KEY_FILE: join(data, "agent.key") } });
    let printed = "";
    void (async () => { const text = new TextDecoder(); for await (const chunk of proc.stdout) printed += text.decode(chunk); })();
    try {
      for (const end = Date.now() + 20_000; !printed.includes("semantics") && Date.now() < end; ) await Bun.sleep(50);
      expect(printed).toContain("listening on");
      proc.stdin.write(first); proc.stdin.flush();
      await Bun.sleep(500);
      expect(proc.exitCode).toBeNull();
      proc.stdin.write("\x03"); proc.stdin.flush();
      expect(await Promise.race([proc.exited.then(() => "ended"), Bun.sleep(10_000).then(() => "still running")])).toBe("ended");
    } finally { proc.kill(); rmSync(data, { recursive: true, force: true }); }
  });
});

describe("names made from what a person typed", () => {
  test("documents, namespaces, steps and results are always valid", () => {
    expect([documentId("_policy.md"), documentId("___.md"), documentId(`${"a".repeat(39)} b.md`)]).toEqual(["policy", "document", "a".repeat(39)]);
    expect(slugOf(`${"a".repeat(47)} b`, "organization")).toBe("a".repeat(47));
    expect([slugOf("2024 Plant", "organization"), slugOf("文", "organization"), slugOf("2024", "records")]).toEqual(["plant", "organization", "records"]);
    expect(stepId(`${"a".repeat(39)} b`)).toBe("a".repeat(39));
    for (const name of ["2nd review", "n".repeat(60), "Check: the (lot)", "文"]) expect(resultName(name)).toMatch(/^[A-Za-z][A-Za-z0-9 _-]{0,59}$/);
  });
});

describe("the numbers a comparison rests on", () => {
  const when = (...all: string[]): Institution => institution(all.map((w, n) => step(`s${n}`, "Analyst", { when: w })));
  const sum = (chances: Record<string, number>): number => Object.values(chances).reduce((a, b) => a + b, 0);
  test("every value any arrangement names is there, with one that none names", () => {
    const base = when("risk = high"), other = when("risk = medium", "kind = other", 'class = "medical device"', "size > 5", "size = 6", "size = 4");
    const asked = factsAsked([base, other]);
    expect(Object.keys(asked.risk!)).toEqual(["high", "medium", "other"]);
    expect(Object.keys(asked.kind!)).toEqual(["other", "other 2"]);
    expect(Object.keys(asked.class!)).toEqual(["medical device", "other"]);
    expect(Object.keys(asked.size!).map(Number).some((n) => n !== 6 && n !== 4)).toBe(true);
    for (const chances of Object.values(asked)) expect(sum(chances)).toBeCloseTo(1, 9);
    const kept = firstScenario(base, []), later = firstScenario(base, [other], { ...kept, facts: { risk: { high: 0.6, other: 0.4 } } });
    expect(Object.keys(later.facts.risk!).sort()).toEqual(["high", "medium", "other"]);
    expect(later.facts.risk!.high! / later.facts.risk!.other!).toBeCloseTo(1.5, 9);
    expect(sum(later.facts.risk!)).toBeCloseTo(1, 9);
    expect(firstScenario(base, [other], later).facts).toEqual(later.facts);
  });
  test("changing one chance of several keeps the sum at 1", () => {
    const next = shared({ high: 0.2, medium: 0.2, other: 0.6 }, "medium", 0.5);
    expect(next.medium).toBe(0.5);
    expect(sum(next)).toBeCloseTo(1, 9);
    expect(next.other! / next.high!).toBeCloseTo(3, 9);
    expect(sum(shared({ a: 1, b: 0, c: 0 }, "a", 0.4))).toBeCloseTo(1, 9);
  });
});

test("a step nobody is named for still has a place in the drawing", () => {
  const drawn = lanesOf(institution([step("draft", "Analyst"), step("sign", null, { after: ["draft"] })]));
  expect(drawn.place.has("sign")).toBe(true);
  expect(drawn.lanes.map((l) => l.role)).toContain("");
});

test("an answer asked for before the person moved on is told apart", () => {
  const looking = turns(), first = looking.here();
  expect(first()).toBe(true);
  looking.leave();
  expect([first(), looking.here()()]).toEqual([false, true]);
});

test("a search that stopped early is not called complete", () => {
  expect(nothingFound({ complete: true, states: 4, situations: 1 })).toContain("in any order");
  expect(nothingFound({ complete: false, states: 200_001, situations: 1 })).toContain("may be one it did not reach");
  expect(nothingFound(null)).not.toContain("any order");
});

describe("records from GitHub", () => {
  const pull: Pull = { number: 7, createdAt: "2026-12-01T10:00:00Z", mergedAt: "2026-12-01T12:00:00Z", url: "https://github.com/o/r/pull/7", author: { login: "ada" }, mergedBy: { login: "bo" }, checks: [] };
  const run = (conclusion: string, completedAt: string, isRequired: boolean) => ({ __typename: "CheckRun" as const, conclusion, completedAt, isRequired });
  const claim = (checks: Pull["checks"]) => rowsOf({ ...pull, checks }, null).rows.find((r) => r[2] === "claim")?.slice(5, 7);
  test("a commit status counts, and only required checks when GitHub marks any", () => {
    expect(claim([{ __typename: "StatusContext", state: "SUCCESS", createdAt: "2026-12-01T11:00:00Z", isRequired: true }])).toEqual(["2026-12-01T11:00:00Z", "done"]);
    expect(claim([run("SUCCESS", "2026-12-01T11:00:00Z", true), run("FAILURE", "2026-12-01T11:30:00Z", false)])).toEqual(["2026-12-01T11:00:00Z", "done"]);
    const none = rowsOf({ ...pull, checks: [run("FAILURE", "2026-12-01T11:30:00Z", false)] }, null);
    expect([none.all, none.rows.find((r) => r[2] === "claim")![6]]).toEqual([true, "failed"]);
  });
  test("the linked issue is the one at that address", () => {
    const made = rowsOf(pull, { createdAt: "2026-11-30T10:00:00Z", url: "https://github.com/o/other/issues/10", author: { login: "cy" } });
    expect(made.rows[0]).toEqual(["pr-7/issue", "pr-7", "open-case", "cy", "FDECaseLead", "2026-11-30T10:00:00Z", "done", "https://github.com/o/other/issues/10"]);
  });
});
