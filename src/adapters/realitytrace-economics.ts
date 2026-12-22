/**
 * Read-only RealityTrace reader for the case-economics view (HC-06).
 *
 * Runs exactly these commands of RealityTrace's CLI, none of which writes or rebuilds anything:
 *   realitytrace repo list --json
 *   realitytrace ledger verify --repo <id> --json   (stage 1: "record intact", and the ledger's record count)
 *   realitytrace ledger export --repo <id> --json
 *   realitytrace projections export --repo <id> --canonical-json
 * (`query evidence`, `delta` and `context` rebuild projections, so they are never run here.)
 * Nothing it returns is stored; the pure model arranges it for display.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import type { EconomicsConfig, RecordSource } from "../config/types.ts";
import { redact } from "./redact.ts";
import { economicsModel, type EconomicsModel } from "../economics/model.ts";

export type { EconomicsReadout, EconomicsRepo, EconomicsSkipped } from "../economics/readout.ts";
import type { EconomicsReadout, EconomicsRepo, EconomicsSkipped } from "../economics/readout.ts";

export type PathExists = (path: string) => boolean;

export interface EconomicsSource {
  read(): Promise<EconomicsReadout> | EconomicsReadout;
}

export interface RunResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly error?: string;
  /** `stop()` ended the command, or a stopped runner refused it: the reader is closing, so the rest of a read must not be attempted. A command that ran out of time is an ordinary failure of that command alone. */
  readonly closed?: boolean;
}
export type Runner = (bin: string, args: readonly string[], env: Record<string, string>) => RunResult | Promise<RunResult>;

/** The only commands this reader may run; a test asserts nothing else is spawned. */
export const READ_ONLY_COMMANDS = [["repo", "list"], ["ledger", "export"], ["projections", "export"], ["ledger", "verify"]] as const;

const MAX_BUFFER_BYTES = 512 * 1024 * 1024;

/** A runner that can be shut: `stop` ends the commands in flight and refuses every later one. */
export type StoppableRunner = Runner & {
  /** Stop every command not yet settled, with anything it started. They only read, so nothing is left half-written. Returns how many were stopped. */
  stop(): number;
};

const CLOSING = "the desk is closing";

/** How long a killed group is waited for before its command settles anyway (dead processes nobody has collected yet still count as members). */
const GROUP_WAIT = { tries: 200, ms: 5 };

/**
 * The real runner; `timeoutMs` exists so a test can prove a hung binary is stopped without waiting a minute.
 *
 * One owner per command: each runs in its own process group and is tracked from spawn until it settles, which is when its direct child
 * has exited, its pipes are closed and nothing is left in the group. So `stop()` and the time limit still reach a descendant that
 * outlived the direct child. If the desk itself is killed by force nobody is left to call `stop()`: a command, which only reads, then
 * runs to its own end. The outcome is decided once, at settlement: an answer, or why there is none.
 */
export const makeSpawnRunner = (timeoutMs = 60_000, maxBuffer = MAX_BUFFER_BYTES): StoppableRunner => {
  /** The commands not yet settled: each entry ends one, and answers whether it was this call that did. */
  const unsettled = new Set<() => boolean>();
  let stopped = false;
  const none = (error: string, closed: boolean): RunResult => ({ status: null, stdout: "", stderr: "", error, ...(closed ? { closed } : {}) });
  const run: Runner = (bin, args, env) => new Promise<RunResult>((resolve) => {
    if (stopped) {
      resolve(none(CLOSING, true));
      return;
    }
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(bin, [...args], { env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    } catch (err) {
      resolve(none(err instanceof Error ? err.message : String(err), false));
      return;
    }

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let failure: { readonly reason: string; readonly closed: boolean } | null = null;
    let code: number | null = null;
    let exited = false;
    let drained = false;
    let settling = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    /** Signals the whole group; false when nothing is left in it. */
    const signalGroup = (signal: "SIGKILL" | 0): boolean => {
      if (child.pid === undefined) return false;
      try {
        process.kill(-child.pid, signal);
        return true;
      } catch {
        return false;
      }
    };

    const finish = (result: RunResult) => {
      if (timer !== null) clearTimeout(timer);
      unsettled.delete(cutShort);
      resolve(result);
    };

    const settle = () => {
      // Pipes destroyed by a failure count as closed.
      if (settling || !exited || !(drained || failure !== null)) return;
      settling = true;
      if (timer !== null) clearTimeout(timer);
      signalGroup("SIGKILL"); // whatever the command left behind
      const whenGroupGone = (tries: number) => {
        if (tries > 0 && signalGroup(0)) {
          setTimeout(() => whenGroupGone(tries - 1), GROUP_WAIT.ms);
          return;
        }
        finish(failure !== null ? none(failure.reason, failure.closed) : { status: code, stdout: Buffer.concat(stdoutChunks).toString("utf8"), stderr: Buffer.concat(stderrChunks).toString("utf8") });
      };
      whenGroupGone(GROUP_WAIT.tries);
    };

    const fail = (reason: string, closed: boolean): boolean => {
      if (failure !== null) return false;
      failure = { reason, closed };
      child.stdout?.destroy();
      child.stderr?.destroy();
      signalGroup("SIGKILL");
      settle();
      return true;
    };
    const cutShort = () => fail(CLOSING, true);
    unsettled.add(cutShort);

    if (timeoutMs > 0) timer = setTimeout(() => fail("ETIMEDOUT", false), timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      if (failure !== null) return;
      stdoutBytes += chunk.length;
      if (stdoutBytes > maxBuffer) fail("stdout maxBuffer length exceeded", false);
      else stdoutChunks.push(chunk);
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      if (failure !== null) return;
      stderrBytes += chunk.length;
      if (stderrBytes > maxBuffer) fail("stderr maxBuffer length exceeded", false);
      else stderrChunks.push(chunk);
    });

    child.on("error", (err) => finish(none(err.message, false)));
    child.on("exit", () => {
      exited = true;
      settle();
    });
    child.on("close", (status) => {
      exited = true;
      drained = true;
      code = status;
      settle();
    });
  });
  return Object.assign(run, {
    stop(): number {
      stopped = true;
      let count = 0;
      for (const end of [...unsettled]) if (end()) count += 1;
      return count;
    },
  });
};
const spawnRunner: Runner = makeSpawnRunner();

/**
 * For a script: a runner whose commands end with it. Each command has its own process group, so Ctrl-C in the terminal reaches the
 * script and not the command.
 */
export function scriptRunner(): StoppableRunner {
  const run = makeSpawnRunner();
  for (const [signal, exitCode] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const) {
    process.once(signal, () => {
      run.stop();
      process.exit(exitCode);
    });
  }
  return run;
}

const brief = (text: string): string => redact(text).trim().replace(/\s+/g, " ").slice(0, 240);

/** What a failure to start or finish the binary means, in words (the raw message follows for the curious). */
function explain(error: string): string {
  if (/ENOENT/.test(error)) return `the record keeper program was not found (${brief(error)})`;
  if (/EACCES/.test(error)) return `the record keeper program cannot be run (${brief(error)})`;
  if (/ETIMEDOUT/.test(error)) return `the record keeper did not answer in time and was stopped (${brief(error)})`;
  if (/ENOBUFS|maxBuffer/i.test(error)) return `the record keeper's answer was too large to read (${brief(error)})`;
  return brief(error);
}

/** Told of every repository a listing names, including those the view then leaves out. */
export type ListedSink = (repos: readonly { readonly repo_id: string; readonly path: string | null }[]) => void;

export function realityTraceEconomics(config: EconomicsConfig | undefined, run: Runner = spawnRunner, pathExists: PathExists = existsSync, onListed: ListedSink = () => {}): EconomicsSource {
  return {
    async read(): Promise<EconomicsReadout> {
      if (!config) return { state: "not_configured" };
      const env: Record<string, string> = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "/" };
      if (config.data_home) env.XDG_DATA_HOME = config.data_home;
      if (config.state_home) env.XDG_STATE_HOME = config.state_home;

      /** Closing ends the whole read: a partial one would be shown as `ok` or `empty`. */
      class ReadCut extends Error {}
      const call = async (args: string[]): Promise<{ ok: true; json: unknown } | { ok: false; message: string }> => {
        assertReadOnly(args);
        const result = await run(config.realitytrace_bin, args, env);
        if (result.closed) throw new ReadCut(`realitytrace ${args.slice(0, 2).join(" ")}: ${explain(result.error ?? CLOSING)}`);
        if (result.error) return { ok: false, message: `realitytrace ${args.slice(0, 2).join(" ")}: ${explain(result.error)}` };
        if (result.status !== 0) return { ok: false, message: `realitytrace ${args.slice(0, 2).join(" ")} failed (exit ${result.status}): ${brief(result.stderr || result.stdout)}` };
        try {
          return { ok: true, json: JSON.parse(result.stdout) };
        } catch {
          return { ok: false, message: `realitytrace ${args.slice(0, 2).join(" ")} printed no JSON` };
        }
      };

      const readAll = async (): Promise<EconomicsReadout> => {
        const listed = await call(["repo", "list", "--json"]);
        if (!listed.ok) return { state: "unavailable", message: listed.message };
        if (!isObject(listed.json) || !Array.isArray(listed.json.repos)) return { state: "unavailable", message: "realitytrace repo list answered in a shape Horizon does not know, so nothing is shown from it" };
        const all = listed.json.repos;
      onListed(all.filter(isObject).filter((repo) => typeof repo.repo_id === "string").map((repo) => ({ repo_id: repo.repo_id as string, path: typeof repo.filesystem_path === "string" ? repo.filesystem_path : null })));
        const enrolled = all.filter(isObject).filter((repo) => typeof repo.repo_id === "string" && (repo.state === undefined || repo.state === "enrolled"));
        const present = enrolled.filter((repo) => typeof repo.filesystem_path !== "string" || pathExists(repo.filesystem_path));
        const skipped = { without_agent_activity: 0, missing_folder: enrolled.length - present.length };

        const repos: EconomicsRepo[] = [];
        for (const repo of present) {
          const repo_id = repo.repo_id as string;
          const path = typeof repo.filesystem_path === "string" ? repo.filesystem_path : null;
          const ledger = await call(["ledger", "export", "--repo", repo_id, "--json"]);
          if (!ledger.ok) {
            repos.push({ repo_id, path, model: null, error: ledger.message });
            continue;
          }
          const rows = rowsOf(ledger.json);
          if (rows === null) {
            repos.push({ repo_id, path, model: null, error: "realitytrace ledger export answered in a shape Horizon does not know, so nothing is shown from it" });
            continue;
          }
          if (economicsModel(rows, []).audit.agent_events === 0) {
            skipped.without_agent_activity += 1;
            continue;
          }
          // Residuals are a bonus: a failed projection export leaves them empty and says so, it never hides the ledger.
          const projection = await call(["projections", "export", "--repo", repo_id, "--canonical-json"]);
          const residualRows = projection.ok ? rowsOf(projection.json) : null;
          const model = economicsModel(rows, residualRows ?? []);
          const error = !projection.ok ? `${projection.message} (residuals unavailable)` : residualRows === null ? "unavailable: unexpected answer from the record keeper (residuals unavailable)" : null;
          repos.push({ repo_id, path, model, error });
        }
        return { state: repos.some((repo) => repo.model !== null) ? "ok" : "empty", repos, skipped };
      };
      try {
        return await readAll();
      } catch (error) {
        if (error instanceof ReadCut) return { state: "unavailable", message: error.message };
        throw error;
      }
    },
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** `ledger export --json` may be a bare array or wrapped in a result object; take the array either way. */
function rowsOf(json: unknown): unknown[] | null {
  if (Array.isArray(json)) return json;
  if (isObject(json)) {
    for (const key of ["entries", "rows", "data"]) if (Array.isArray(json[key])) return json[key] as unknown[];
  }
  // Valid JSON that is not a list of records is not an empty ledger: say so.
  return null;
}

function assertReadOnly(args: readonly string[]): void {
  if (!READ_ONLY_COMMANDS.some(([a, b]) => args[0] === a && args[1] === b)) throw new Error(`ECONOMICS: refusing to run non-read-only realitytrace command '${args.slice(0, 2).join(" ")}'`);
}

// ---------------------------------------------------------------------------------------------- stage 1: per-source reads

/**
 * Reads of one `[[records.sources]]` entry for the comparison view. Same allow-list, same runner, same
 * environment rules as the economics reader; `personal` has no paths, so RealityTrace's own default location is read.
 */
export interface RecordReader {
  repos(): Promise<{ readonly ok: true; readonly repos: readonly { repo_id: string; path: string | null }[] } | { readonly ok: false; readonly message: string }> | { readonly ok: true; readonly repos: readonly { repo_id: string; path: string | null }[] } | { readonly ok: false; readonly message: string };
  ledger(repoId: string): Promise<{ readonly ok: true; readonly rows: unknown[] } | { readonly ok: false; readonly message: string }> | { readonly ok: true; readonly rows: unknown[] } | { readonly ok: false; readonly message: string };
  /** `ledger verify`: whether the hash chain holds and how many records it covers. */
  verify(repoId: string): Promise<{ readonly ok: true; readonly intact: boolean; readonly records: number | null; readonly divergence: string | null } | { readonly ok: false; readonly message: string }> | { readonly ok: true; readonly intact: boolean; readonly records: number | null; readonly divergence: string | null } | { readonly ok: false; readonly message: string };
}

export function recordReader(source: Pick<RecordSource, "data_home" | "state_home">, bin: string, run: Runner = spawnRunner): RecordReader {
  const env: Record<string, string> = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "/" };
  if (source.data_home) env.XDG_DATA_HOME = source.data_home;
  if (source.state_home) env.XDG_STATE_HOME = source.state_home;
  const call = async (args: string[]): Promise<{ ok: true; json: unknown } | { ok: false; message: string }> => {
    assertReadOnly(args);
    const result = await run(bin, args, env);
    if (result.error) return { ok: false, message: `realitytrace ${args.slice(0, 2).join(" ")}: ${explain(result.error)}` };
    if (result.status !== 0) return { ok: false, message: `realitytrace ${args.slice(0, 2).join(" ")} failed (exit ${result.status}): ${brief(result.stderr || result.stdout)}` };
    try {
      return { ok: true, json: JSON.parse(result.stdout) };
    } catch {
      return { ok: false, message: `realitytrace ${args.slice(0, 2).join(" ")} printed no JSON` };
    }
  };
  return {
    async repos() {
      const listed = await call(["repo", "list", "--json"]);
      if (!listed.ok) return listed;
      if (!isObject(listed.json) || !Array.isArray(listed.json.repos)) return { ok: false, message: "realitytrace repo list answered in a shape Horizon does not know" };
      const repos = listed.json.repos
        .filter(isObject)
        .filter((repo) => typeof repo.repo_id === "string" && (repo.state === undefined || repo.state === "enrolled"))
        .map((repo) => ({ repo_id: repo.repo_id as string, path: typeof repo.filesystem_path === "string" ? repo.filesystem_path : null }));
      return { ok: true, repos };
    },
    async ledger(repoId) {
      const out = await call(["ledger", "export", "--repo", repoId, "--json"]);
      if (!out.ok) return out;
      const rows = rowsOf(out.json);
      return rows === null ? { ok: false, message: "realitytrace ledger export answered in a shape Horizon does not know" } : { ok: true, rows };
    },
    async verify(repoId) {
      const out = await call(["ledger", "verify", "--repo", repoId, "--json"]);
      if (!out.ok) return out;
      const doc = isObject(out.json) ? out.json : {};
      return {
        ok: true,
        intact: doc.ok === true,
        records: typeof doc.verified_count === "number" ? doc.verified_count : null,
        divergence: doc.first_divergence === null || doc.first_divergence === undefined ? null : brief(JSON.stringify(doc.first_divergence)),
      };
    },
  };
}
