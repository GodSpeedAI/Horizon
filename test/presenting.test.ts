import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApplication, type HorizonApplication } from "../src/app.ts";
import type { EconomicsSource, RecordReader } from "../src/adapters/realitytrace-economics.ts";
import { applyStandIns, standIn, standInMap } from "../src/ui/workspace/presenting.ts";
import { buildExport, chooseStandIns } from "../src/exports/export.ts";
import type { RunLabel } from "../src/capabilities/labels.ts";
import { horizonDocument, writeConfig } from "./support/config.ts";
import { observation, questionDeclared } from "./support/economics-fixture.ts";

const KEY = Buffer.from("k".repeat(32));
const SECRET_NAME = "SecretClientApp";
const REPO_PATH = `/home/someone/projects/${SECRET_NAME}`;

describe("stand-ins", () => {
  test("stand-in is Project plus 4 base32 chars of the HMAC", () => {
    expect(standIn(KEY, "Alpha")).toMatch(/^Project [A-Z2-7]{4}$/);
  });
  test("stand-in is stable", () => {
    expect(standIn(KEY, "Alpha")).toBe(standIn(KEY, "Alpha"));
    expect(standIn(KEY, "Alpha")).not.toBe(standIn(KEY, "Beta"));
  });
  test("another key gives another stand-in", () => {
    const other = Buffer.from("z".repeat(32));
    const names = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"];
    expect(names.some((n) => standIn(KEY, n) !== standIn(other, n))).toBe(true);
  });
  test("colliding stand-ins extend", () => {
    // Find two names whose 4-character stand-ins collide (a 20-bit space: found within a few thousand tries).
    const seen = new Map<string, string>();
    let pair: [string, string] | null = null;
    for (let i = 0; i < 20000 && pair === null; i += 1) {
      const label = standIn(KEY, `n${i}`);
      const prior = seen.get(label);
      if (prior !== undefined) pair = [prior, `n${i}`];
      else seen.set(label, `n${i}`);
    }
    expect(pair).not.toBeNull();
    const map = standInMap(KEY, pair!);
    const [a, b] = [map.get(pair![0])!, map.get(pair![1])!];
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThan("Project XXXX".length);
    expect(b.length).toBeGreaterThan("Project XXXX".length);
    expect(a.startsWith(standIn(KEY, pair![0], 4))).toBe(true);
    expect(JSON.stringify(applyStandIns({ x: `${pair![0]} and ${pair![1]}` }, KEY, pair!))).not.toContain(pair![0]);
  });
  test("a repository named like a field hides the name and keeps the field", () => {
    const view = { compare: { repos: [{ path: "/projects/repos" }] }, journeys: { repos: { checks: 1 } }, "/projects/repos": 1 };
    const shown = applyStandIns(view, KEY, ["/projects/repos", "repos"]) as Record<string, any>;
    expect(shown.compare.repos).toHaveLength(1);
    expect(shown.compare.repos[0].path).toBe(standIn(KEY, "/projects/repos"));
    expect(applyStandIns({ state: "unknown", why: "unknown failed" }, KEY, ["unknown"])).toEqual({ state: "unknown", why: `${standIn(KEY, "unknown")} failed` });
    expect(applyStandIns({ schema: "horizon-economics/v1", state: "~/economics/x" }, KEY, ["economics"])).toEqual({ schema: "horizon-economics/v1", state: `~/${standIn(KEY, "economics")}/x` });
    expect(Object.keys(shown.journeys)).toEqual([standIn(KEY, "repos")]); // a key that is data is still hidden
    expect(Object.keys(shown)).toEqual(["compare", "journeys", standIn(KEY, "/projects/repos")]);
  });
});

const rows = [
  questionDeclared(1, "journey:J01:desired_state:1"),
  observation(2, { name: "p1", sid: "sess-A", kind: "journey_check", exit_code: 1, payload_ref: "journey:journey:J01:desired_state:1", ts: "2026-10-30T15:00:00Z" }),
  observation(3, { name: "p2", sid: "sess-A", kind: "tool_post", exit_code: 0, ts: "2026-10-30T15:01:00Z" }),
];
const fakeReader: RecordReader = {
  repos: () => ({ ok: true, repos: [{ repo_id: "R1", path: REPO_PATH }] }),
  ledger: () => ({ ok: true, rows }),
  verify: () => ({ ok: true, intact: true, records: 3, divergence: null }),
};

describe("presenting on the comparison page and exports", () => {
  let application: HorizonApplication;
  let server: ReturnType<HorizonApplication["startServer"]>;
  let base: string;
  /** An export is a POST of a form (the person's button), so the test sends the fields the same way. */
  const exportOf = (query: string) => fetch(`${base}/desk/export`, { method: "POST", body: new URLSearchParams(query) });
  let deskRoot: string;
  const COMPARE = "/desk/compare?source=personal&repo=R1&day=2026-10-30&session=sess-A";

  beforeAll(async () => {
    const root = mkdtempSync(join(tmpdir(), "presenting-"));
    deskRoot = join(root, "desk");
    const document = {
      ...horizonDocument({ storePath: join(root, "p.sqlite"), secretPath: join(root, "launch.secret") }),
      records: { sources: [{ name: "personal", kind: "personal" }] },
      ui: { timezone: "UTC" },
    };
    const configPath = await writeConfig(join(root, "horizon.toml"), document);
    application = await createApplication({ configPath, recordReader: () => fakeReader, deskRoot, now: () => new Date("2026-10-30T20:00:00Z") });
    server = application.startServer(0);
    base = `http://${server.hostname}:${server.port}`;
  });
  afterAll(async () => {
    await server?.stop(true);
    await application?.close();
  });

  const post = (path: string, fields: Record<string, string>) =>
    fetch(`${base}${path}`, { method: "POST", redirect: "manual", body: new URLSearchParams(fields), headers: { "content-type": "application/x-www-form-urlencoded" } });
  const presenting = (on: boolean) => post("/desk/presenting", { on: on ? "1" : "0", return: "" });

  test("compare page text has no real project or repository name", async () => {
    await presenting(false);
    const plain = await (await fetch(`${base}${COMPARE}`)).text();
    expect(plain).toContain(SECRET_NAME);
    expect(plain).toContain("What the agent reports");
    await presenting(true);
    const hidden = await (await fetch(`${base}${COMPARE}`)).text();
    expect(hidden).not.toContain(SECRET_NAME);
    expect(hidden).not.toContain("/home/someone");
    expect(hidden).toMatch(/Project [A-Z2-7]{4}/);
    expect(hidden).toContain('data-presenting="on"');
  });

  test("an export is refused at this freeze, and no file is written", async () => {
    await post("/desk/label", { session: "sess-A", event: "x1", verdict: "fail", first_failure: `${SECRET_NAME} did not build`, return: "" });
    await presenting(true);
    const res = await exportOf("kind=labels");
    // Writing a labelled copy of the record is a P3 effect: the row has no pending record, no
    // protected confirmation, no authority decision and no separation-of-duty check at this
    // freeze, so the refusal comes before anything is built and before any file is written (R5-01).
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code?: string }).code).toBe("refused");
    expect(existsSync(join(deskRoot, "exports"))).toBe(false);
  });

  test("the export body hides project names while Presenting is on, and keeps them when it is off", () => {
    // The export body itself, built by the same function the refused route would call.
    const labels: RunLabel[] = [
      { tenant: "local", session_id: "sess-A", event_id: "x1", record_seq: null, verdict: "fail", first_failure: `${SECRET_NAME} did not build`, operator: "operator", created_at: "2026-10-30T15:00:00Z" },
    ];
    const base = { kind: "labels" as const, labels, comparison: null, key: KEY, names: [SECRET_NAME], now: new Date("2026-10-30T20:00:00Z") };
    const shown = buildExport({ ...base, standins: true });
    expect(shown.body).not.toContain(SECRET_NAME);
    expect(shown.body).toMatch(/Project [A-Z2-7]{4}/);
    expect(shown.name).toContain("-standins");
    const plain = buildExport({ ...base, standins: false });
    expect(plain.body).toContain(SECRET_NAME);
    expect(plain.name).not.toContain("-standins");
  });

  test("with Presenting off an export needs an explicit choice, and the page offers stand-ins", async () => {
    // The choice rule the refused route applies before it builds anything: Presenting on always
    // stands in; off needs the person to say which, and the form offers 1 (hide the names).
    expect(chooseStandIns(true, null)).toEqual({ ok: true, standins: true });
    expect(chooseStandIns(true, "0")).toEqual({ ok: true, standins: true });
    expect(chooseStandIns(false, null)).toMatchObject({ ok: false, status: 400 });
    expect(chooseStandIns(false, "1")).toEqual({ ok: true, standins: true });
    expect(chooseStandIns(false, "0")).toEqual({ ok: true, standins: false });
    await presenting(false);
    expect((await exportOf("kind=labels")).status).toBe(403);
    // The page offers the export as a POST form with standins=1 as the default, and no GET link to the export.
    const page = await (await fetch(`${base}${COMPARE}`)).text();
    expect(page).toContain('action="/desk/export"');
    expect(page).toContain('name="standins" value="1"');
    expect(page).not.toContain('href="/desk/export');
  });
});

describe("presenting races with the asynchronous record reads (#108)", () => {
  let application: HorizonApplication;
  let server: ReturnType<HorizonApplication["startServer"]>;
  let base: string;
  /** A clock the tests move, so the once-a-minute repository-name cache can be made to expire. */
  let clockNow: number;
  let repoCalls = 0;
  /** How many desk reads have asked for the repository names (the application's `repoNamesAsked` seam). */
  let nameAsks = 0;
  let verifyCalls = 0;
  let holdRepos = false;
  let holdVerify = false;
  let failRepos = false;
  const heldRepos: Array<() => void> = [];
  const heldVerifies: Array<() => void> = [];
  let econCalls = 0;
  let holdEconomics = false;
  const heldEconomics: Array<() => void> = [];
  const reader: RecordReader = {
    repos: () => {
      repoCalls += 1;
      if (failRepos) return Promise.resolve({ ok: false as const, message: "the record keeper could not be asked just now" });
      if (!holdRepos) return { ok: true as const, repos: [{ repo_id: "R1", path: REPO_PATH }] };
      return new Promise((resolve) => heldRepos.push(() => resolve({ ok: true as const, repos: [{ repo_id: "R1", path: REPO_PATH }] })));
    },
    ledger: () => ({ ok: true as const, rows }),
    verify: () => {
      verifyCalls += 1;
      if (!holdVerify) return { ok: true as const, intact: true, records: 3, divergence: null };
      return new Promise((resolve) => heldVerifies.push(() => resolve({ ok: true as const, intact: true, records: 3, divergence: null })));
    },
  };
  const economics: EconomicsSource = {
    read: () => {
      econCalls += 1;
      if (!holdEconomics) return Promise.resolve({ state: "not_configured" as const });
      return new Promise((resolve) => heldEconomics.push(() => resolve({ state: "not_configured" as const })));
    },
  };
  const release = (...held: Array<Array<() => void>>) => {
    for (const group of held) {
      const all = [...group];
      group.length = 0;
      for (const letGo of all) letGo();
    }
  };
  /** Waits until the probe holds, so a test only flips the switch once the read it races is in flight. */
  const until = async (probe: () => boolean) => {
    for (let i = 0; i < 150 && !probe(); i += 1) await new Promise((r) => setTimeout(r, 20));
  };

  beforeAll(async () => {
    clockNow = new Date("2026-10-30T20:00:00Z").getTime();
    const root = mkdtempSync(join(tmpdir(), "presenting-race-"));
    const document = {
      ...horizonDocument({ storePath: join(root, "p.sqlite"), secretPath: join(root, "launch.secret") }),
      records: { sources: [{ name: "personal", kind: "personal" }] },
      ui: { timezone: "UTC" },
    };
    const configPath = await writeConfig(join(root, "horizon.toml"), document);
    application = await createApplication({ configPath, recordReader: () => reader, economics, deskRoot: join(root, "desk"), now: () => new Date(clockNow), repoNamesAsked: () => { nameAsks += 1; } });
    server = application.startServer(0);
    base = `http://${server.hostname}:${server.port}`;
  });
  afterAll(async () => {
    await server?.stop(true);
    await application?.close();
  });

  const post = (path: string, fields: Record<string, string>) =>
    fetch(`${base}${path}`, { method: "POST", redirect: "manual", body: new URLSearchParams(fields), headers: { "content-type": "application/x-www-form-urlencoded" } });
  const presenting = (on: boolean) => post("/desk/presenting", { on: on ? "1" : "0", return: "" });
  const searchFor = async (q: string) => (await (await fetch(`${base}/desk/search?q=${encodeURIComponent(q)}`)).json()) as { notes: { body: string }[] };

  test("turning Presenting on while the record is being read still hides names on the comparison page", async () => {
    await presenting(false);
    holdVerify = true; // parks the ledger verify, which the page reads after it captured Presenting
    const page = fetch(`${base}/desk/compare?source=personal&repo=R1&day=2026-10-30&session=sess-A`);
    await until(() => verifyCalls >= 1); // the record read is in flight
    await presenting(true); // the switch flips while the read is outstanding
    holdVerify = false;
    release(heldVerifies);
    const html = await (await page).text();
    expect(html).not.toContain(SECRET_NAME);
    expect(html).not.toContain("/home/someone");
    expect(html).toMatch(/Project [A-Z2-7]{4}/);
    expect(html).toContain('data-presenting="on"');
  });

  test("turning Presenting off while the cost is being read leaves no flag that says names are hidden", async () => {
    await presenting(true);
    const before = econCalls;
    holdEconomics = true;
    const work = fetch(`${base}/desk/work.json`);
    await until(() => econCalls > before); // the comparison half has already seen Presenting on
    await presenting(false);
    holdEconomics = false;
    release(heldEconomics);
    const body = await (await work).text();
    expect(body).toContain(SECRET_NAME);
    expect(JSON.parse(body).compare.presenting).toBe(false);
  });

  test("turning Presenting on while the cost is being read still hides names on the work view", async () => {
    await presenting(false);
    holdRepos = false;
    holdEconomics = true;
    const work = fetch(`${base}/desk/work.json`);
    await until(() => heldEconomics.length > 0); // the cost read is in flight
    await presenting(true); // the switch flips while the read is outstanding
    holdEconomics = false;
    release(heldEconomics);
    const body = await (await work).text();
    expect(body).not.toContain(SECRET_NAME);
    expect(body).not.toContain("/home/someone");
    expect(body).toMatch(/Project [A-Z2-7]{4}/);
    // The page's own flag agrees with what was applied to the text.
    expect(JSON.parse(body).compare.presenting).toBe(true);
  });

  test("turning Presenting on while the desk state is being read still hides names, and the flag says so", async () => {
    await presenting(false);
    await fetch(`${base}/desk/note`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ body: `state of ${SECRET_NAME}` }) });
    expect(await (await fetch(`${base}/desk/state.json`)).text()).toContain(SECRET_NAME);
    // Hold the lessons read: the desk state makes it well after the first point where it could look at Presenting.
    const store = application.runtime.runtime.store;
    const real = store.listRecords;
    let letGo = () => {};
    let held = 0;
    const gate = new Promise<void>((resolve) => { letGo = resolve; });
    store.listRecords = async function (this: typeof store, ...args: Parameters<typeof real>) {
      if (args[0] === "horizon-lessons") {
        held += 1;
        await gate;
      }
      return real.apply(store, args);
    } as typeof real;
    const state = fetch(`${base}/desk/state.json`);
    await until(() => held > 0);
    expect(held).toBeGreaterThan(0);
    store.listRecords = real;
    await presenting(true);
    letGo();
    const body = await (await state).text();
    expect(body).not.toContain(SECRET_NAME);
    expect(JSON.parse(body).status.presenting).toBe(true);
  });

  test("concurrent Presenting-mode reads ask the record keeper for names once, not once per request", async () => {
    await presenting(true);
    clockNow += 61_000; // the names an earlier read asked for are a minute old
    repoCalls = 0;
    nameAsks = 0;
    holdRepos = true;
    const reads = [1, 2, 3].map(() => fetch(`${base}/desk/decide.json`));
    await until(() => repoCalls >= 1); // the first listing is in flight
    await until(() => nameAsks === 3);
    // Every read has asked for the names while that listing is still held: with the one flight removed,
    // the second and the third would each have started a listing of their own by now.
    expect(nameAsks).toBe(3);
    holdRepos = false;
    release(heldRepos);
    for (const read of reads) expect((await read).status).toBe(200);
    expect(repoCalls).toBe(1); // they all waited on the first listing
  });

  test("a failed name refresh keeps hiding the names it already knows", async () => {
    await fetch(`${base}/desk/note`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ body: `ran in ${SECRET_NAME}` }) });
    await presenting(true);
    clockNow += 61_000; // the minute is over, so the first search refreshes and succeeds
    repoCalls = 0;
    failRepos = false;
    expect((await searchFor("Secret")).notes.map((n) => n.body).join(" ")).not.toContain(SECRET_NAME);
    expect(repoCalls).toBe(1);
    // A minute later the record keeper cannot be asked at all: the desk still hides the names it knows.
    clockNow += 61_000;
    failRepos = true;
    expect((await searchFor("Secret")).notes.map((n) => n.body).join(" ")).not.toContain(SECRET_NAME);
    expect(repoCalls).toBe(2);
  });

  test("a failed name refresh is still asked at most once a minute", async () => {
    await presenting(true);
    clockNow += 61_000;
    repoCalls = 0;
    failRepos = false;
    await searchFor("Secret"); // a successful refresh starts the minute
    expect(repoCalls).toBe(1);
    clockNow += 61_000;
    failRepos = true;
    await searchFor("Secret"); // the failed refresh must not reset or retrigger the ask
    expect(repoCalls).toBe(2);
    await searchFor("Secret"); // within the minute the desk does not ask the record keeper again
    expect(repoCalls).toBe(2);
  });
});

describe("presenting with more than one record keeper (#108)", () => {
  test("the names of a record keeper that stops answering stay hidden", async () => {
    let clockNow = new Date("2026-10-30T20:00:00Z").getTime();
    let teamDown: "no" | "refuses" | "throws" = "no";
    const root = mkdtempSync(join(tmpdir(), "presenting-keepers-"));
    const configPath = await writeConfig(join(root, "horizon.toml"), {
      ...horizonDocument({ storePath: join(root, "p.sqlite"), secretPath: join(root, "launch.secret") }),
      records: { sources: [{ name: "personal", kind: "personal" }, { name: "team", kind: "workshop", data_home: join(root, "d"), state_home: join(root, "s") }] },
      ui: { timezone: "UTC" },
    });
    const keeper = (name: string, down: () => typeof teamDown): RecordReader => ({
      repos: () => {
        if (down() === "throws") throw new Error("the record keeper cannot be asked");
        if (down() === "refuses") return { ok: false as const, message: "the record keeper could not be asked just now" };
        return { ok: true as const, repos: [{ repo_id: name, path: `/home/someone/projects/${name}` }] };
      },
      ledger: () => ({ ok: true as const, rows: [] }),
      verify: () => ({ ok: true as const, intact: true, records: 0, divergence: null }),
    });
    const application = await createApplication({
      configPath,
      recordReader: (source) => (source.name === "team" ? keeper("TeamSecretRepo", () => teamDown) : keeper("OwnRepo", () => "no")),
      deskRoot: join(root, "desk"),
      now: () => new Date(clockNow),
    });
    const server = application.startServer(0);
    try {
      const base = `http://${server.hostname}:${server.port}`;
      const post = (path: string, fields: Record<string, string>) =>
        fetch(`${base}${path}`, { method: "POST", redirect: "manual", body: new URLSearchParams(fields), headers: { "content-type": "application/x-www-form-urlencoded" } });
      await post("/desk/presenting", { on: "1", return: "" });
      await fetch(`${base}/desk/note`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ body: "Look at TeamSecretRepo again" }) });
      const search = async () => (await (await fetch(`${base}/desk/search?q=Look`)).text());
      expect(await search()).not.toContain("TeamSecretRepo"); // both keepers answered
      for (const down of ["refuses", "throws"] as const) {
        teamDown = down;
        clockNow += 61_000; // the names are asked for again, and only one keeper answers
        const found = await search();
        expect(found).toContain("Look at");
        expect(found).not.toContain("TeamSecretRepo");
      }
    } finally {
      await server.stop(true);
      await application.close();
    }
  });
});
