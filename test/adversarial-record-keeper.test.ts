// Annex J.1, record keeper row: the two RealityTrace adapters against a fake `realitytrace` script.
// The rule each test proves: the honest state in plain words, never stale data shown as current, never a lost or
// doubled write, never a leaked key.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RealityTraceError, RealityTraceObligation } from "../src/adapters/realitytrace-obligation.ts";
import { makeSpawnRunner, realityTraceEconomics, recordReader, type StoppableRunner } from "../src/adapters/realitytrace-economics.ts";
import { createApplication } from "../src/app.ts";
import { horizonDocument, writeConfig } from "./support/config.ts";
import { agentEvent, sampleLedger, tok } from "./support/economics-fixture.ts";

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) {
    try {
      chmodSync(join(d, "data"), 0o700);
    } catch {
      // already gone or never made
    }
    rmSync(d, { recursive: true, force: true });
  }
});

/** A fake `realitytrace`: `script` is a shell body that sees $1 $2 as the subcommand. */
function fake(script: string) {
  const dir = mkdtempSync(join(tmpdir(), "horizon-rtk-"));
  dirs.push(dir);
  mkdirSync(join(dir, "data"));
  mkdirSync(join(dir, "state"));
  const bin = join(dir, "realitytrace");
  writeFileSync(bin, `#!/bin/sh\n${script}\n`);
  chmodSync(bin, 0o755);
  const paths = { data_home: join(dir, "data"), state_home: join(dir, "state") };
  return {
    dir,
    bin,
    ...paths,
    econ: (timeoutMs?: number, exists: (p: string) => boolean = () => true) => realityTraceEconomics({ realitytrace_bin: bin, ...paths }, timeoutMs ? makeSpawnRunner(timeoutMs) : undefined, exists),
    econWith: (run: StoppableRunner) => realityTraceEconomics({ realitytrace_bin: bin, ...paths }, run),
    reader: (timeoutMs?: number) => recordReader(paths, bin, timeoutMs ? makeSpawnRunner(timeoutMs) : undefined),
    obligation: (timeoutMs?: number) => new RealityTraceObligation({ bin, dataHome: paths.data_home, stateHome: paths.state_home, repoDir: join(dir, "repo"), ...(timeoutMs ? { timeoutMs } : {}) }),
  };
}

const REPOS = `{"repos":[{"repo_id":"R1","filesystem_path":"/tmp","state":"enrolled"}]}`;
const withLedger = (ledger: string, extra = "") => `case "$1 $2" in
  "repo list") echo '${REPOS}';;
  "ledger export")
${ledger}
  ;;
  "projections export") echo '[]';;
  ${extra}
esac`;
const ledgerJson = (rows: unknown[]) => `cat <<'EOF_LEDGER'\n${JSON.stringify(rows)}\nEOF_LEDGER`;

describe("record keeper: the program itself", () => {
  test("binary missing", async () => {
    const f = fake("true");
    rmSync(f.bin);
    const read = await f.econ().read();
    expect(read.state).toBe("unavailable");
    expect((read as { message: string }).message).toContain("the record keeper program was not found");
    expect(await f.reader().repos()).toMatchObject({ ok: false });
    await expect(f.obligation().repo()).rejects.toBeInstanceOf(RealityTraceError);
    await expect(f.obligation().declare({ intentId: "i", statement: "s", target: "t", criteria: { minimum_relevance: "low", minimum_reliability: "low" } })).rejects.toThrow(/realitytrace/);
  });

  test("non-zero exit", async () => {
    const f = fake(`echo "store is locked by another process" >&2; exit 3`);
    const read = await f.econ().read();
    expect(read).toMatchObject({ state: "unavailable" });
    expect((read as { message: string }).message).toContain("failed (exit 3): store is locked by another process");
    expect(await f.reader().ledger("R1")).toEqual({ ok: false, message: "realitytrace ledger export failed (exit 3): store is locked by another process" });
    await expect(f.obligation().repo()).rejects.toThrow("failed (exit 3): store is locked by another process");
  });

  test("timeout: a hung program is stopped and the wait is said in words", async () => {
    const f = fake(`echo $$ > "$0.pid"; exec sleep 30`);
    const started = Date.now();
    const read = await f.econ(400).read();
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(read.state).toBe("unavailable");
    expect((read as { message: string }).message).toContain("did not answer in time and was stopped");
    const pid = Number(readFileSync(`${f.bin}.pid`, "utf8").trim());
    expect(() => process.kill(pid, 0)).toThrow();
    // The writer side: the same, and the child is gone.
    const g = fake(`echo $$ > "$0.pid"; exec sleep 30`);
    await expect(g.obligation(400).declare({ intentId: "i", statement: "s", target: "t", criteria: { minimum_relevance: "low", minimum_reliability: "low" } })).rejects.toThrow(/timed out after/);
    expect(() => process.kill(Number(readFileSync(`${g.bin}.pid`, "utf8").trim()), 0)).toThrow();
  });

  test("non-blocking: another request / timer runs while a slow RealityTrace is in flight (#108)", async () => {
    const f = fake(`sleep 0.4; echo '{"repos":[]}'`);
    const started = Date.now();
    const slowRead = f.econ(5_000).read();
    let otherAnsweredAt = 0;
    await new Promise<void>((resolve) => {
      setTimeout(() => {
        otherAnsweredAt = Date.now() - started;
        resolve();
      }, 30);
    });
    const read = await slowRead;
    const totalMs = Date.now() - started;
    expect(read.state).toBe("empty");
    expect(otherAnsweredAt).toBeLessThan(250);
    expect(totalMs).toBeGreaterThanOrEqual(350);
  });

  /** Waits until `probe` holds, for a bounded time; answers whether it did. */
  const settled = async (probe: () => boolean, ms = 5_000): Promise<boolean> => {
    for (const end = Date.now() + ms; !probe(); ) {
      if (Date.now() > end) return false;
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
    }
    return true;
  };
  /** True when nothing lives under `pid` any more. Linux keeps a killed process visible until it is reaped; it no longer lives. */
  const gone = (pid: number): boolean => {
    try {
      return /^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8"));
    } catch {
      return true; // no such process
    }
  };

  test("shutdown: a read still in flight is stopped, with anything it started", async () => {
    const run = makeSpawnRunner(60_000);
    const f = fake(`echo $$ > "$0.pid"; sleep 30 & echo $! > "$0.child"; wait`);
    const read = f.econWith(run).read(); // a minute: only a stop ends it early
    expect(await settled(() => existsSync(`${f.bin}.pid`) && existsSync(`${f.bin}.child`))).toBe(true);
    const started = Date.now();
    expect(run.stop()).toBe(1);
    const pid = Number(readFileSync(`${f.bin}.pid`, "utf8").trim());
    const child = Number(readFileSync(`${f.bin}.child`, "utf8").trim());
    expect(await settled(() => gone(pid) && gone(child))).toBe(true);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(await read).toMatchObject({ state: "unavailable" });
    expect(run.stop()).toBe(0); // nothing is left to stop
  });

  // One read is a sequence of commands: a listing, then one export per repository. Killing the command in
  // flight must not let the sequence start its next one, which no later stop would reach.
  const TWO_REPOS_FIRST_EXPORT_HANGS = `case "$1 $2" in
  "repo list") echo '{"repos":[{"repo_id":"R1","filesystem_path":"/tmp"},{"repo_id":"R2","filesystem_path":"/tmp"}]}';;
  "ledger export") echo "$4" >> "$0.asked"; [ "$4" != R1 ] || { echo $$ > "$0.pid"; exec sleep 30; };;
esac`;

  test("shutdown: the rest of a read never starts after the stop", async () => {
    const run = makeSpawnRunner(60_000);
    const f = fake(TWO_REPOS_FIRST_EXPORT_HANGS);
    const read = f.econWith(run).read();
    expect(await settled(() => existsSync(`${f.bin}.pid`))).toBe(true);
    expect(run.stop()).toBe(1);
    const out = (await read) as { state: string; message?: string };
    expect(out.state).toBe("unavailable");
    expect(readFileSync(`${f.bin}.asked`, "utf8").trim()).toBe("R1"); // the second repository was never asked for
    // And nothing the desk asks of the record keeper from here on starts a program.
    expect(await run(f.bin, ["repo", "list", "--json"], { PATH: "/usr/bin:/bin" })).toMatchObject({ error: expect.stringContaining("the desk is closing") });
    expect(readFileSync(`${f.bin}.asked`, "utf8").trim()).toBe("R1");
  });

  test("closing the application stops a RealityTrace read that is still in flight", async () => {
    const f = fake(TWO_REPOS_FIRST_EXPORT_HANGS);
    const configPath = await writeConfig(join(f.dir, "horizon.toml"), {
      ...horizonDocument({ storePath: join(f.dir, "workbench.sqlite"), secretPath: join(f.dir, "launch.secret") }),
      records: { sources: [{ name: "personal", kind: "personal" }] },
      ui: { timezone: "UTC" },
      // The application builds its own cost reader, so `close` is what has to stop it.
      economics: { realitytrace_bin: f.bin, data_home: f.data_home, state_home: f.state_home },
    });
    const application = await createApplication({
      configPath,
      recordReader: () => ({
        repos: () => ({ ok: true as const, repos: [{ repo_id: "R1", path: "/tmp" }] }),
        ledger: () => ({ ok: true as const, rows: [] }),
        verify: () => ({ ok: true as const, intact: true, records: 0, divergence: null }),
      }),
      deskRoot: join(f.dir, "desk"),
    });
    const server = application.startServer(0);
    const work = fetch(`http://${server.hostname}:${server.port}/desk/work.json`).catch(() => null);
    expect(await settled(() => existsSync(`${f.bin}.pid`))).toBe(true);
    const pid = Number(readFileSync(`${f.bin}.pid`, "utf8").trim());
    await application.close();
    expect(gone(pid)).toBe(true);
    expect(readFileSync(`${f.bin}.asked`, "utf8").trim()).toBe("R1"); // the rest of the read never started
    // The request that waited on the read is answered before the stores close under it, and its answer says so.
    const answer = await work;
    if (answer === null) throw new Error("the request that waited on the read did not answer");
    expect(answer.status).toBe(200);
    expect(((await answer.json()) as { cost: { readout: { state: string } } }).cost.readout.state).toBe("unavailable");
  });

  test("output that is not JSON", async () => {
    const f = fake(`echo "Welcome to realitytrace 9.9! (banner, not data)"`);
    expect(await f.econ().read()).toEqual({ state: "unavailable", message: "realitytrace repo list printed no JSON" });
    expect(await f.reader().repos()).toEqual({ ok: false, message: "realitytrace repo list printed no JSON" });
    await expect(f.obligation().repo()).rejects.toThrow("printed no JSON");
  });

  test("valid JSON of the wrong shape is not an empty record", async () => {
    // repo list answers a bare list: not "no repositories".
    const a = fake(`echo '["R1","R2"]'`);
    const aRead = await a.econ().read();
    expect(aRead).toMatchObject({ state: "unavailable" });
    expect((aRead as { message: string }).message).toContain("shape Horizon does not know");
    expect(await a.reader().repos()).toMatchObject({ ok: false });
    // ledger export answers an object with no list of rows: that repository carries an error, not "no activity".
    const b = fake(withLedger(`echo '{"status":"ok","note":"no rows key"}'`));
    const read = await b.econ().read();
    expect(read).toMatchObject({ state: "empty" });
    const repo = (read as unknown as { repos: { error: string | null; model: unknown }[] }).repos[0]!;
    expect(repo.model).toBeNull();
    expect(repo.error).toContain("shape Horizon does not know");
    expect((read as { skipped: { without_agent_activity: number } }).skipped.without_agent_activity).toBe(0);
    expect(await b.reader().ledger("R1")).toMatchObject({ ok: false });
    // rows that are not records at all are not counted as activity either.
    const c = fake(withLedger(ledgerJson([1, "two", null, [3]])));
    expect(await c.econ().read()).toMatchObject({ state: "empty", skipped: { without_agent_activity: 1 } });
    // the writer side: an answer missing what it needs is refused, not guessed.
    const d = fake(`case "$1 $2" in "repo list") echo '{"repos":[]}';; "repo enroll") echo '{"repo_id":"R1"}';; *) echo '{}';; esac`);
    await expect(d.obligation().declare({ intentId: "i", statement: "s", target: "t", criteria: { minimum_relevance: "low", minimum_reliability: "low" } })).rejects.toThrow("returned no ledger position");
  });
});

describe("record keeper: enrolling", () => {
  test("an existing repo is found by its filesystem path, not enrolled again", async () => {
    const f = fake(`case "$1 $2" in
  "repo list") echo '{"repos":[{"repo_id":"R7","filesystem_path":"'"$(dirname "$0")"'/repo","state":"enrolled"}]}';;
  "repo enroll") echo enrolled >> "$0.enrolled"; echo '{"repo_id":"R9"}';;
  *) echo '{}';;
esac`);
    expect(await f.obligation().repo()).toBe("R7");
    expect(await f.obligation().repo()).toBe("R7");
    expect(existsSync(`${f.bin}.enrolled`)).toBe(false);
  });
});

describe("record keeper: the record", () => {
  test("a truncated ledger is reported, never shown as the record", async () => {
    const whole = JSON.stringify(sampleLedger());
    const f = fake(withLedger(`printf '%s' '${whole.slice(0, Math.floor(whole.length / 2)).replace(/'/g, "")}'`));
    const read = await f.econ().read();
    const repo = (read as unknown as { repos: { error: string | null; model: unknown }[] }).repos[0]!;
    expect(repo.model).toBeNull();
    expect(repo.error).toBe("realitytrace ledger export printed no JSON");
    expect(await f.reader().ledger("R1")).toEqual({ ok: false, message: "realitytrace ledger export printed no JSON" });
    // And a verify that was cut off says so too.
    const g = fake(`printf '{"ok":tr'`);
    expect(await g.reader().verify("R1")).toEqual({ ok: false, message: "realitytrace ledger verify printed no JSON" });
  });

  test("a broken chain (one row edited) is reported as not intact, with where", async () => {
    const f = fake(`case "$1 $2" in "ledger verify") echo '{"ok":false,"verified_count":41,"first_divergence":{"append_ordinal":42,"expected":"aa","found":"bb"}}';; esac`);
    const verdict = await f.reader().verify("R1");
    expect(verdict).toMatchObject({ ok: true, intact: false, records: 41 });
    expect((verdict as { divergence: string }).divergence).toContain('"append_ordinal":42');
    // An intact chain says so and counts its records; a missing "ok" is never read as intact.
    const g = fake(`echo '{"verified_count":10}'`);
    expect(await g.reader().verify("R1")).toMatchObject({ ok: true, intact: false });
    const h = fake(`echo '{"ok":true,"verified_count":10}'`);
    expect(await h.reader().verify("R1")).toEqual({ ok: true, intact: true, records: 10, divergence: null });
  });

  test("50MB output is read whole or refused in words, and never hangs or crashes", async () => {
    // About 50 MB (1.2M rows of 42 bytes) of valid JSON rows that are not agent events.
    const f = fake(withLedger(`printf '['; yes '{"record_kind":"filler.row","payload":{}},' | head -n 1200000; printf '{"record_kind":"filler.row"}]'`));
    const started = Date.now();
    const read = await f.econ().read();
    expect(Date.now() - started).toBeLessThan(60_000);
    // Read in full: the repository has no agent activity, and that is counted, not hidden.
    expect(read).toMatchObject({ state: "empty", skipped: { without_agent_activity: 1 } });
    // Output larger than the reader allows is refused in words (here the cap is exercised through the runner result).
    const refused = realityTraceEconomics({ realitytrace_bin: "x" }, () => ({ status: null, stdout: "", stderr: "", error: "spawnSync x ENOBUFS" }));
    const message = ((await refused.read()) as { message: string }).message;
    expect(message).toContain("answer was too large to read");
  }, 120_000);

  test("an unknown record kind is ignored, not guessed at, and does not hide the known rows", async () => {
    const rows = [...sampleLedger().slice(0, 6), { append_ordinal: 99, record_kind: "future.kind.v9", ledger_id: "L1", entry_hash: "x", payload: { anything: true, extensions: { agent_event: agentEvent({ name: "ghost", tokens: tok(7777, 0) }) } } }, { append_ordinal: 100, record_kind: 42, payload: "weird" }];
    const f = fake(withLedger(ledgerJson(rows)));
    const read = await f.econ().read();
    expect(read.state).toBe("ok");
    const model = (read as unknown as { repos: { model: { audit: { agent_events: number } } }[] }).repos[0]!.model;
    // Only observation rows count: the unknown kind's embedded event is not taken as fact.
    expect(model.audit.agent_events).toBe(2);
    expect(JSON.stringify(model)).not.toContain("7777");
  });

  test("record dir not readable", async () => {
    const f = fake(`cat "$XDG_DATA_HOME/ledger.json" 2>"$XDG_STATE_HOME/err" || { cat "$XDG_STATE_HOME/err" >&2; exit 1; }`);
    writeFileSync(join(f.data_home, "ledger.json"), "[]");
    chmodSync(f.data_home, 0o000);
    try {
      const read = await f.econ().read();
      expect(read.state).toBe("unavailable");
      expect((read as { message: string }).message).toContain("failed (exit 1)");
      expect((read as { message: string }).message).toContain("Permission denied");
      expect(await f.reader().repos()).toMatchObject({ ok: false });
    } finally {
      chmodSync(f.data_home, 0o700);
    }
  });

  test("a key in the program's error text is cut off at a short brief, not passed through whole", async () => {
    const key = "x".repeat(600);
    const f = fake(`echo "${key}" >&2; exit 1`);
    const read = await f.econ().read();
    expect((read as { message: string }).message.length).toBeLessThan(400);
  });
});
