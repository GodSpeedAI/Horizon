/**
 * Model of one RealityTrace command and of the names a desk hides (#108, all review rounds).
 *
 * Commands: what the program leaves running, what ends it and when. In every row no process of the command survives it, a command that
 * was stopped or timed out has no answer (so no read built on it is `ok` or `empty`), and any other command answers truthfully.
 * Names: listings that shrink, refuse, throw and finish out of order. Nothing ever listed is shown while Presenting is on.
 */
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeSpawnRunner, realityTraceEconomics, type EconomicsSource, type RecordReader } from "../src/adapters/realitytrace-economics.ts";
import { createApplication } from "../src/app.ts";
import { horizonDocument, writeConfig } from "./support/config.ts";
import { observation } from "./support/economics-fixture.ts";

const settled = async (probe: () => boolean, ms = 5_000): Promise<boolean> => {
  for (const end = Date.now() + ms; !probe(); ) {
    if (Date.now() > end) return false;
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  return true;
};
/** True when nothing lives under `pid`; Linux keeps a killed process visible until it is collected. */
const gone = (pid: number): boolean => {
  try {
    return /^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8"));
  } catch {
    return true;
  }
};
const pidIn = (file: string): number => Number(readFileSync(file, "utf8").trim());

/** What the program does with its answer and its descendant. */
const PROGRAMS = {
  /** Answers and exits; nothing else runs. */
  alone: `ANSWER`,
  /** Answers and exits, leaving a descendant that holds none of its pipes. */
  "quiet descendant": `sleep 30 >/dev/null 2>&1 & echo $! > "$0.child"; ANSWER`,
  /** Answers and exits, leaving a descendant that keeps its pipes open. */
  "holding descendant": `sleep 30 & echo $! > "$0.child"; ANSWER`,
  /** Never answers. */
  hangs: `sleep 30 & echo $! > "$0.child"; wait`,
} as const;
type Program = keyof typeof PROGRAMS;
type End = "none" | "refused" | "stop while running" | "stop after the child exits" | "time limit";

interface CommandRow {
  readonly program: Program;
  readonly end: End;
  /** `null`: the command has an answer. */
  readonly closed: RegExp | null;
}
const ROWS: readonly CommandRow[] = [
  { program: "alone", end: "none", closed: null },
  { program: "quiet descendant", end: "none", closed: null },
  { program: "alone", end: "refused", closed: /closing/ },
  { program: "hangs", end: "stop while running", closed: /closing/ },
  { program: "holding descendant", end: "stop while running", closed: /closing/ },
  { program: "hangs", end: "time limit", closed: /ETIMEDOUT/ },
  { program: "holding descendant", end: "time limit", closed: /ETIMEDOUT/ },
  { program: "holding descendant", end: "stop after the child exits", closed: /closing/ },
];

const REPOS = `{"repos":[{"repo_id":"R1","filesystem_path":"/tmp"}]}`;
const LEDGER = `[]`;
const AGENT_LEDGER = JSON.stringify([observation(10, { name: "e1", ts: "2026-10-30T10:00:00Z" })]);

function program(body: string) {
  const dir = mkdtempSync(join(tmpdir(), "rk-model-"));
  const bin = join(dir, "realitytrace");
  writeFileSync(bin, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(bin, 0o755);
  return { dir, bin };
}
const ENV = { PATH: "/usr/bin:/bin" };

describe("one command, from spawn until it settles", () => {
  for (const row of ROWS) {
    test(`${row.program}, ended by: ${row.end}`, async () => {
      const f = program(`echo $$ > "$0.pid"; ${PROGRAMS[row.program].replace("ANSWER", "echo answer")}`);
      const run = makeSpawnRunner(row.end === "time limit" ? 700 : 20_000);
      if (row.end === "refused") run.stop();
      const result = Promise.resolve(run(f.bin, [], ENV));
      if (row.end === "stop while running") {
        expect(await settled(() => existsSync(`${f.bin}.child`))).toBe(true);
        expect(run.stop()).toBe(1);
      }
      if (row.end === "stop after the child exits") {
        expect(await settled(() => existsSync(`${f.bin}.child`) && gone(pidIn(`${f.bin}.pid`)))).toBe(true);
        expect(gone(pidIn(`${f.bin}.child`))).toBe(false); // the descendant outlived the direct child
        expect(run.stop()).toBe(1); // and the command is still the runner's to end
      }
      const out = await result;
      for (const file of [`${f.bin}.pid`, `${f.bin}.child`]) {
        if (existsSync(file)) expect(await settled(() => gone(pidIn(file)), 1_000)).toBe(true);
      }
      if (row.closed === null) expect(out).toEqual({ status: 0, stdout: "answer\n", stderr: "" });
      else {
        expect(out).toMatchObject({ status: null, stdout: "" });
        expect(out.closed === true).toBe(row.end !== "time limit"); // running out of time ends one command, not the reader
        expect(out.error).toMatch(row.closed);
      }
      expect(run.stop()).toBe(0); // settled: nothing is left to end
      rmSync(f.dir, { recursive: true, force: true });
    }, 30_000);
  }

  // The same ends, on the last command of a whole cost read: the one place a partial answer could pass for a full one.
  for (const at of ["repo list", "ledger export", "projections export"] as const) {
    for (const end of ["stop", "time limit"] as const) {
      // Closing ends the whole read. Running out of time ends one command: what it was for says so, and the rest is still shown.
      const shown = end === "stop" || at === "repo list" ? "unavailable" : at === "ledger export" ? "an error on that repository" : "shown without residuals";
      test(`a cost read ended by ${end} during ${at} is ${shown}`, async () => {
        const f = program(`case "$1 $2" in
  "${at}") echo $$ > "$0.pid"; exec sleep 30;;
  "repo list") echo '${REPOS}';;
  "ledger export") echo '${AGENT_LEDGER}';;
  *) echo '${LEDGER}';;
esac`);
        const run = makeSpawnRunner(end === "time limit" ? 700 : 20_000);
        const read = Promise.resolve(realityTraceEconomics({ realitytrace_bin: f.bin }, run, () => true).read());
        expect(await Promise.race([settled(() => existsSync(`${f.bin}.pid`)), read.then(() => false)])).toBe(true);
        if (end === "stop") run.stop();
        const out = await read;
        if (out.state === "unavailable" || out.state === "not_configured") expect([out.state, shown]).toEqual(["unavailable", "unavailable"]);
        else {
          expect(out.repos).toHaveLength(1);
          expect(out.repos[0]!.model !== null).toBe(shown === "shown without residuals");
          expect(out.repos[0]!.error).toContain("did not answer in time");
          expect(shown).not.toBe("unavailable");
        }
        expect(await settled(() => gone(pidIn(`${f.bin}.pid`)), 1_000)).toBe(true);
      }, 30_000);
    }
  }
});

test("a script told to stop ends the command it is waiting for", async () => {
  const f = program(`echo $$ > "$0.pid"; exec sleep 30`);
  const script = Bun.spawn(["bun", "-e", `import { scriptRunner } from ${JSON.stringify(join(import.meta.dir, "../src/adapters/realitytrace-economics.ts"))}; await scriptRunner()(${JSON.stringify(f.bin)}, [], { PATH: process.env.PATH });`], { stdout: "ignore", stderr: "ignore" });
  expect(await settled(() => existsSync(`${f.bin}.pid`))).toBe(true);
  script.kill("SIGINT");
  expect(await script.exited).toBe(130);
  expect(await settled(() => gone(pidIn(`${f.bin}.pid`)), 1_000)).toBe(true);
  rmSync(f.dir, { recursive: true, force: true });
}, 30_000);

type Answer = "both" | "fewer" | "empty" | "refuses" | "throws";

describe("names are only ever added", () => {
  const ORDERS: readonly (readonly Answer[])[] = [
    ["both", "fewer", "empty"],
    ["both", "refuses", "throws"],
    ["fewer", "both", "fewer"],
    ["empty", "both", "empty"],
  ];
  for (const order of ORDERS) {
    test(`listings answering ${order.join(", ")}, the last asked finishing first`, async () => {
      let clockNow = new Date("2026-10-30T20:00:00Z").getTime();
      const root = mkdtempSync(join(tmpdir(), "rk-names-"));
      const repo = (name: string) => ({ repo_id: name, path: `/home/someone/${name}` });
      const held: Array<() => void> = [];
      let hold = false;
      let answer: Answer = "both";
      const listing = () => {
        const now = answer;
        const result = () => {
          if (now === "refuses") return { ok: false as const, message: "not just now" };
          return { ok: true as const, repos: now === "both" ? [repo("AlphaSecret"), repo("BravoSecret")] : now === "fewer" ? [repo("AlphaSecret")] : [] };
        };
        if (now === "throws") throw new Error("cannot be asked");
        return hold ? new Promise<ReturnType<typeof result>>((resolve) => held.push(() => resolve(result()))) : result();
      };
      const reader: RecordReader = { repos: listing, ledger: () => ({ ok: true as const, rows: [] }), verify: () => ({ ok: true as const, intact: true, records: 0, divergence: null }) };
      // The cost read is a listing as well: it alone names this repository.
      const economics: EconomicsSource = { read: () => ({ state: "empty" as const, repos: [{ ...repo("CharlieSecret"), model: null, error: null }], skipped: { without_agent_activity: 0, missing_folder: 0 } }) };
      const configPath = await writeConfig(join(root, "horizon.toml"), {
        ...horizonDocument({ storePath: join(root, "p.sqlite"), secretPath: join(root, "launch.secret") }),
        records: { sources: [{ name: "personal", kind: "personal" }] },
        ui: { timezone: "UTC" },
      });
      const application = await createApplication({ configPath, recordReader: () => reader, economics, deskRoot: join(root, "desk"), now: () => new Date(clockNow) });
      const server = application.startServer(0);
      try {
        const base = `http://${server.hostname}:${server.port}`;
        await fetch(`${base}/desk/presenting`, { method: "POST", redirect: "manual", body: new URLSearchParams({ on: "1", return: "" }), headers: { "content-type": "application/x-www-form-urlencoded" } });
        await fetch(`${base}/desk/note`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ body: "Look: AlphaSecret BravoSecret CharlieSecret" }) });
        const seen = new Set<string>();
        const shownNames = async (path: string, init?: RequestInit) => {
          const text = await (await fetch(`${base}${path}`, init)).text();
          for (const name of seen) expect(text).not.toContain(name);
        };
        const cost = () => shownNames("/desk/economics", { headers: { accept: "application/json" } });
        for (const step of order) {
          answer = step;
          clockNow += 61_000;
          // A page and a name refresh ask at once; what they are told is released in reverse.
          hold = step !== "throws";
          const asked = step === "throws" ? [] : [fetch(`${base}/desk/compare?source=personal`), fetch(`${base}/desk/search?q=Look`)];
          if (asked.length > 0) expect(await settled(() => held.length >= 2)).toBe(true);
          hold = false;
          for (const release of held.splice(0).reverse()) release();
          if (step === "both") seen.add("AlphaSecret").add("BravoSecret");
          if (step === "fewer") seen.add("AlphaSecret");
          for (const response of await Promise.all(asked)) {
            const text = await response.text();
            for (const name of seen) expect(text).not.toContain(name);
          }
          // Later listings on the same page load may still be held; let them go.
          for (const release of held.splice(0).reverse()) release();
          await shownNames("/desk/search?q=Look");
          await cost();
          seen.add("CharlieSecret");
          await shownNames("/desk/search?q=Look");
          // The work and comparison pages ask the record keeper themselves; the built-in reader answers a failure, it does not throw.
          if (step !== "throws") {
            await shownNames("/desk/work.json");
            await shownNames("/desk/compare?source=personal");
          }
        }
      } finally {
        await server.stop(true);
        await application.close();
      }
    }, 30_000);
  }

  // The built-in cost read: its listing names repositories the view never shows (no agent activity), or never finishes.
  for (const ledger of ["holds no agent activity", "cannot be read in time"] as const) {
    test(`a repository only the cost read listed stays hidden when its ledger ${ledger}`, async () => {
      const f = program(`case "$1 $2" in
  "repo list") echo '{"repos":[{"repo_id":"R9","filesystem_path":"/tmp/DeltaSecret"}]}';;
  *) ${ledger === "holds no agent activity" ? "echo '[]'" : "exit 1"};;
esac`);
      mkdirSync("/tmp/DeltaSecret", { recursive: true });
      const configPath = await writeConfig(join(f.dir, "horizon.toml"), {
        ...horizonDocument({ storePath: join(f.dir, "p.sqlite"), secretPath: join(f.dir, "launch.secret") }),
        records: { sources: [{ name: "personal", kind: "personal" }] },
        economics: { realitytrace_bin: f.bin },
        ui: { timezone: "UTC" },
      });
      const reader: RecordReader = { repos: () => ({ ok: true as const, repos: [] }), ledger: () => ({ ok: true as const, rows: [] }), verify: () => ({ ok: true as const, intact: true, records: 0, divergence: null }) };
      const application = await createApplication({ configPath, recordReader: () => reader, deskRoot: join(f.dir, "desk") });
      const server = application.startServer(0);
      try {
        const base = `http://${server.hostname}:${server.port}`;
        await fetch(`${base}/desk/presenting`, { method: "POST", redirect: "manual", body: new URLSearchParams({ on: "1", return: "" }), headers: { "content-type": "application/x-www-form-urlencoded" } });
        await fetch(`${base}/desk/note`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ body: "Look: DeltaSecret" }) });
        await (await fetch(`${base}/desk/economics`, { headers: { accept: "application/json" } })).text();
        const found = await (await fetch(`${base}/desk/search?q=Look`)).text();
        expect(found).toContain("Look: ");
        expect(found).not.toContain("DeltaSecret");
      } finally {
        await server.stop(true);
        await application.close();
      }
    }, 30_000);
  }
});
