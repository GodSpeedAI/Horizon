// A connection lost after a request went out is not a refusal; one that never opened is.
import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { connectWorkshop, workshopFailure } from "../src/adapters/workshop.ts";

const key = join(mkdtempSync(join(tmpdir(), "hz-drop-")), "k");
writeFileSync(key, "x");
chmodSync(key, 0o600);

const fail = async (url: string) => {
  const connection = connectWorkshop({ url, key_path: key } as never, { actor: { id: "a", kind: "user" }, tenant: "local" })!;
  try {
    await connection.client.invoke("expert.converse", {});
  } catch (error) {
    return workshopFailure(error, { write: true });
  }
  throw new Error("the call unexpectedly worked");
};

test("dropped after the request was sent: it may or may not have happened", async () => {
  const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data(socket) { socket.end(); } } });
  try {
    expect(await fail(`http://127.0.0.1:${server.port}`)).toMatchObject({ kind: "unreachable", maybe_done: true });
  } finally {
    server.stop(true);
  }
});

test("never connected: nothing was handed over", async () => {
  const gone = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const closed = gone.port;
  gone.stop(true);
  for (const url of [`http://127.0.0.1:${closed}`, "http://nothing.invalid:8123"]) {
    expect(await fail(url)).toMatchObject({ kind: "unreachable", maybe_done: false });
  }
});
