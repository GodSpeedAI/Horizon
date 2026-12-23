// A Workbench client follows events on a request that stays open. One client per question used up every request the
// process may have open to one host (256), and the desk lost Workbench until it was started again.
import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { closeWorkshop, connectWorkshop } from "../src/adapters/workshop.ts";

const key = join(mkdtempSync(join(tmpdir(), "hz-one-")), "k");
const caller = { actor: { id: "a", kind: "user" }, tenant: "local" } as const;
const allow = () => { writeFileSync(key, "x"); chmodSync(key, 0o600); };

test("asking many times keeps one connection's worth of requests open", async () => {
  allow();
  let open = 0;
  const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { open() { open += 1; }, close() { open -= 1; }, data() { /* never answers */ } } });
  const config = { url: `http://127.0.0.1:${server.port}`, key_path: key } as never;
  try {
    const first = connectWorkshop(config, caller);
    for (let i = 0; i < 40; i++) expect(connectWorkshop(config, caller)).toBe(first);
    await Bun.sleep(300);
    expect(open).toBeGreaterThan(0);
    expect(open).toBeLessThan(5);
    // Another identity is another connection, and what was let go of is not handed out again.
    expect(connectWorkshop(config, { ...caller, actor: { id: "b", kind: "user" } })).not.toBe(first);
    closeWorkshop(config);
    const again = connectWorkshop(config, caller);
    expect(again).not.toBe(first);
    // Without its key there is no connection, kept or not.
    rmSync(key);
    expect(connectWorkshop(config, caller)).toBeNull();
  } finally {
    closeWorkshop(config);
    server.stop(true);
  }
});
