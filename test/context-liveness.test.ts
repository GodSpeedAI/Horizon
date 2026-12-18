/** The desk's "Reference library" line is an observation of a real process, never a constant and never the configuration. */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ContextKernelAdapter } from "../src/adapters/context-kernel.ts";
import { contextAdapterOf, contextLiveness } from "../src/capabilities/context.ts";
import { partsOf } from "../src/ui/desk/model.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A server process that answers one line, and only when it was started as `serve --database <path>`. */
function server(reply: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "horizon-ck-"));
  dirs.push(dir);
  const file = join(dir, "kernel.ts");
  writeFileSync(
    file,
    `if (process.argv.slice(2).join(" ") !== "serve --database library.db") process.exit(2);
for await (const _ of console) { console.log(${JSON.stringify(JSON.stringify(reply))}); break; }`,
  );
  return file;
}
const healthy = { jsonrpc: "2.0", id: 1, result: { retrieval: { default_mode: "hybrid" }, service: { healthy: true } } };
/** `bun <file> …argv`, as a shebang script would start it. */
function started(reply: unknown, args: readonly string[]) {
  const file = server(reply);
  const run = join(file, "..", "kernel");
  writeFileSync(run, `#!/bin/sh\nexec "${process.execPath}" "${file}" "$@"\n`, { mode: 0o755 });
  return contextAdapterOf({ command: [run, ...args], corpus_id: "docs" })!;
}
const words = (library: boolean) =>
  partsOf({ rules: true, cases: true, records: true, workshop: { state: "ok", days_left: null }, library }).parts.map((p) => p.words);

describe("the reference library's status", () => {
  test("a configured server that answers is connected, with or without `serve` in the configured command", async () => {
    for (const args of [["serve", "--database", "library.db"], ["--database", "library.db"]]) {
      const library = contextLiveness(started(healthy, args));
      expect(library.connected()).toBe(false); // nothing is claimed before it answered
      await library.refresh();
      expect(library.connected()).toBe(true);
    }
    expect(words(true)).toContain("Reference library: connected");
    expect(words(false)).toContain("Reference library: Not connected");
  });

  test("an error reply, an unhealthy server and a command that does not start are not connected", async () => {
    const failing = [
      started({ jsonrpc: "2.0", id: 1, error: { code: -32601, message: "unknown tool" } }, ["--database", "library.db"]),
      started({ ...healthy, result: { ...healthy.result, service: { healthy: false } } }, ["--database", "library.db"]),
      contextAdapterOf({ command: ["/nonexistent/context-kernal"], corpus_id: "docs" })!,
    ];
    for (const adapter of failing) {
      const library = contextLiveness(adapter);
      await library.refresh();
      expect(library.connected()).toBe(false);
    }
  });

  test("nothing configured stays not connected", async () => {
    const library = contextLiveness(contextAdapterOf(undefined));
    await library.refresh();
    expect(library.connected()).toBe(false);
  });

  test("a read never waits, asks at most once per interval, and notices a server that stopped", async () => {
    let now = 0, up = true, asked = 0;
    const adapter = { status: async () => { asked += 1; return { ok: up, detail: "" }; } } as unknown as ContextKernelAdapter;
    const library = contextLiveness(adapter, { now: () => now, maxAgeMs: 1000 });
    await library.refresh();
    for (let i = 0; i < 5; i += 1) expect(library.connected()).toBe(true);
    expect(asked).toBe(1);
    up = false;
    now = 1000;
    expect(library.connected()).toBe(true); // the last observation, while the next one is asked for
    await library.refresh();
    expect(asked).toBe(2);
    expect(library.connected()).toBe(false);
  });
});
