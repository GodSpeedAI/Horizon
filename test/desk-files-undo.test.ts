// File writes and deletes need no confirmation, so they must be easy to take back: Horizon keeps what was there in a private
// folder of its own before it changes anything, and refuses the change when it cannot.
import { afterEach, describe, expect, test } from "bun:test";
import { chmod, link, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CannotKeep, fileHistory, type FileHistory } from "../src/desk/file-history.ts";
import { serveDeskFiles } from "../src/desk/workspace-files.ts";
import { startDeskApp, type DeskApp } from "./support/desk-app.ts";

const before = { HORIZON_WORKSPACE_ROOT: process.env.HORIZON_WORKSPACE_ROOT, HORIZON_WORKSPACE_WRITABLE: process.env.HORIZON_WORKSPACE_WRITABLE };
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const [key, value] of Object.entries(before)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function workspace() {
  const base = await mkdtemp(join(tmpdir(), "horizon-undo-"));
  const dir = join(base, "ws");
  const outside = join(base, "outside");
  await mkdir(join(dir, "docs", "deep"), { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(join(dir, "a.md"), "first");
  await writeFile(join(dir, "docs", "deep", "b.md"), "bee");
  await writeFile(join(outside, "secret.txt"), "top secret");
  process.env.HORIZON_WORKSPACE_ROOT = dir;
  process.env.HORIZON_WORKSPACE_WRITABLE = "1";
  cleanups.push(() => rm(base, { recursive: true, force: true }));
  return { base, dir, outside };
}

async function desk() {
  const made = await workspace();
  const app: DeskApp = await startDeskApp();
  cleanups.push(() => app.stop());
  const rootId = ((await app.get("/desk/files/roots")) as { roots: { id: string }[] }).roots[0]!.id;
  const op = async (body: Record<string, unknown>) => {
    const response = await app.post("/desk/files/op", { rootId, ...body });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  const version = async (path: string) => ((await app.get(`/desk/files/read?path=${path}`)) as { version: string }).version;
  const restore = async (id: string, headers: Record<string, string> = {}) => {
    const response = await fetch(`${app.base}/desk/files/restore`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ rootId, id }) });
    return { status: response.status, body: (await response.json().catch(() => ({}))) as Record<string, any> };
  };
  const history = async () => ((await app.get(`/desk/files/history?rootId=${rootId}`)) as { changes: { id: string; words: string; path: string }[] }).changes;
  const store = join(app.root, "desk", "file-history");
  return { ...made, app, rootId, op, version, restore, history, store };
}

const text = (path: string) => readFile(path, "utf8");
const there = (path: string) => lstat(path).then(() => true, () => false);

describe("taking back a change to a file", () => {
  test("a save keeps the old text, privately and outside the folder, and undo puts it back without losing the new one", async () => {
    const d = await desk();
    const saved = await d.op({ op: "write", path: "a.md", content: "second", expectedVersion: await d.version("a.md") });
    expect(saved.status).toBe(200);
    expect(typeof saved.body.undo).toBe("string");
    expect(d.store.startsWith(d.dir)).toBe(false);
    expect((await stat(d.store)).mode & 0o777).toBe(0o700);

    // Edited again outside Horizon: undo keeps that too.
    await writeFile(join(d.dir, "a.md"), "third, by someone else");
    const undone = await d.restore(saved.body.undo);
    expect(undone.status).toBe(200);
    expect(await text(join(d.dir, "a.md"))).toBe("first");
    expect((await d.restore(undone.body.undo)).status).toBe(200);
    expect(await text(join(d.dir, "a.md"))).toBe("third, by someone else");
  });

  test("a deleted file and a deleted folder come back, folders above them included", async () => {
    const d = await desk();
    const file = await d.op({ op: "delete", path: "a.md", expectedVersion: await d.version("a.md") });
    const folder = await d.op({ op: "delete", path: "docs" });
    expect([file.status, folder.status]).toEqual([200, 200]);
    expect([await there(join(d.dir, "a.md")), await there(join(d.dir, "docs"))]).toEqual([false, false]);
    expect((await d.history()).map((c) => c.words)).toEqual(["Deleted folder docs", "Deleted a.md"]);
    expect((await d.restore(file.body.undo)).status).toBe(200);
    expect((await d.restore(folder.body.undo)).status).toBe(200);
    expect(await text(join(d.dir, "a.md"))).toBe("first");
    expect(await text(join(d.dir, "docs", "deep", "b.md"))).toBe("bee");
  });

  test("restoring over a newer file saves the newer one first", async () => {
    const d = await desk();
    const gone = await d.op({ op: "delete", path: "a.md", expectedVersion: await d.version("a.md") });
    await writeFile(join(d.dir, "a.md"), "newer");
    const back = await d.restore(gone.body.undo);
    expect(await text(join(d.dir, "a.md"))).toBe("first");
    expect((await d.restore(back.body.undo)).status).toBe(200);
    expect(await text(join(d.dir, "a.md"))).toBe("newer");
  });

  test("rename, copy and create can be undone", async () => {
    const d = await desk();
    const renamed = await d.op({ op: "rename", path: "a.md", destPath: "docs/moved.md" });
    const copied = await d.op({ op: "copy", path: "docs/deep", destPath: "deep-copy" });
    const made = await d.op({ op: "createFile", path: "new.md", content: "draft" });
    const folder = await d.op({ op: "createDirectory", path: "empty" });

    await writeFile(join(d.dir, "a.md"), "someone made another a.md");
    const back = await d.restore(renamed.body.undo);
    expect(back.status).toBe(200);
    expect(await text(join(d.dir, "a.md"))).toBe("first");
    expect(await there(join(d.dir, "docs", "moved.md"))).toBe(false);
    expect((await d.history()).some((c) => c.path === "a.md" && c.words === "Replaced a.md")).toBe(true);

    for (const made_ of [copied, made, folder]) expect((await d.restore(made_.body.undo)).status).toBe(200);
    expect([await there(join(d.dir, "deep-copy")), await there(join(d.dir, "new.md")), await there(join(d.dir, "empty"))]).toEqual([false, false, false]);
    expect((await d.restore(made.body.undo)).status).toBe(409);
  });

  test("when the old content cannot be kept, nothing is changed and it says so", async () => {
    const d = await desk();
    await mkdir(join(d.app.root, "desk"), { recursive: true });
    await writeFile(d.store, "not a folder");
    const write = await d.op({ op: "write", path: "a.md", content: "second", expectedVersion: await d.version("a.md") });
    const del = await d.op({ op: "delete", path: "docs" });
    const move = await d.op({ op: "rename", path: "a.md", destPath: "z.md" });
    for (const refused of [write, del, move]) {
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(refused.body.error).toContain("nothing was changed");
    }
    expect(await text(join(d.dir, "a.md"))).toBe("first");
    expect(await text(join(d.dir, "docs", "deep", "b.md"))).toBe("bee");
  });

  test("a restore cannot leave the folder: links, made-up ids and edited records are refused", async () => {
    const d = await desk();
    const deep = await d.op({ op: "delete", path: "docs/deep/b.md", expectedVersion: await d.version("docs/deep/b.md") });
    const file = await d.op({ op: "delete", path: "a.md", expectedVersion: await d.version("a.md") });

    await rm(join(d.dir, "docs"), { recursive: true });
    await symlink(d.outside, join(d.dir, "docs"));
    expect((await d.restore(deep.body.undo)).status).toBe(403);
    await symlink(join(d.outside, "secret.txt"), join(d.dir, "a.md"));
    expect((await d.restore(file.body.undo)).status).toBe(403);
    expect(await readdir(d.outside)).toEqual(["secret.txt"]);
    expect(await text(join(d.outside, "secret.txt"))).toBe("top secret");

    expect((await d.restore("../../x")).status).toBe(404);
    const record = join(d.store, file.body.undo, "entry.json");
    const entry = JSON.parse(await text(record));
    for (const path of ["../outside/new.txt", join(d.outside, "new.txt"), ".git/config"]) {
      await writeFile(record, JSON.stringify({ ...entry, path }));
      expect([400, 403]).toContain((await d.restore(file.body.undo)).status);
    }
    expect(await readdir(d.outside)).toEqual(["secret.txt"]);
  });

  test("an agent, a presenting desk and an unpaired browser can neither list nor restore", async () => {
    const d = await desk();
    const gone = await d.op({ op: "delete", path: "a.md", expectedVersion: await d.version("a.md") });
    const agent = { "x-horizon-source": "page-agent" };
    expect((await d.restore(gone.body.undo, agent)).status).toBe(403);
    expect((await fetch(`${d.app.base}/desk/files/history?rootId=${d.rootId}`, { headers: agent })).status).toBe(403);
    expect((await d.restore(gone.body.undo, { "x-test-no-session": "1" })).status).toBe(403);
    expect((await fetch(`${d.app.base}/desk/presenting`, { method: "POST", redirect: "manual", body: new URLSearchParams({ on: "1" }) })).status).toBe(303);
    expect((await d.restore(gone.body.undo)).status).toBe(403);
    expect((await fetch(`${d.app.base}/desk/files/history?rootId=${d.rootId}`)).status).toBe(403);
    expect(await there(join(d.dir, "a.md"))).toBe(false);
  });

  test("the kept copies are bounded by size, count and age, oldest first", async () => {
    const { base, dir } = await workspace();
    const store = join(base, "history");
    const history = fileHistory(store, { maxChangeBytes: 100, maxTotalBytes: 25, maxEntries: 3, maxAgeMs: 60_000 });
    const roots = [{ id: "r", name: "ws", path: dir, writable: true }];
    const call = async (path: string, body?: unknown) => {
      const url = new URL(`http://desk${path}`);
      const response = await serveDeskFiles(new Request(url, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), url, roots, history);
      return { status: response.status, body: (await response.json()) as Record<string, any> };
    };
    const remove = async (name: string, size: number) => {
      await writeFile(join(dir, name), "x".repeat(size));
      const { version } = (await call(`/desk/files/read?path=${name}`)).body;
      return call("/desk/files/op", { op: "delete", rootId: "r", path: name, expectedVersion: version });
    };
    const listed = async () => (await call("/desk/files/history?rootId=r")).body.changes.map((c: any) => c.path);
    for (const name of ["1", "2", "3"]) expect((await remove(name, 10)).status).toBe(200);
    expect(await listed()).toEqual(["3", "2"]);
    for (const name of ["4", "5"]) await remove(name, 1);
    expect(await listed()).toEqual(["5", "4", "3"]);
    const big = await remove("big", 101);
    expect([big.status, big.body.error.includes("nothing was changed")]).toEqual([413, true]);
    expect(await there(join(dir, "big"))).toBe(true);
    for (const id of await readdir(store)) {
      const record = join(store, id, "entry.json");
      await writeFile(record, JSON.stringify({ ...JSON.parse(await text(record)), at: "2000-01-01T00:00:00.000Z" }));
    }
    expect(await listed()).toEqual([]);
    await remove("6", 1);
    expect((await readdir(store)).length).toBe(1);
  });
});

/** The files routes over a history with its own limits, without a whole server. */
async function bare(limits: Parameters<typeof fileHistory>[1] = {}, wrap: (history: FileHistory) => FileHistory = (h) => h) {
  const made = await workspace();
  const store = join(made.base, "history");
  const history = wrap(fileHistory(store, limits));
  const roots = [{ id: "r", name: "ws", path: made.dir, writable: true }];
  const call = async (path: string, body?: unknown) => {
    const url = new URL(`http://desk${path}`);
    const response = await serveDeskFiles(new Request(url, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), url, roots, history);
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  const op = (body: Record<string, unknown>) => call("/desk/files/op", { rootId: "r", ...body });
  const restore = (id: string) => call("/desk/files/restore", { rootId: "r", id });
  const version = async (path: string) => (await call(`/desk/files/read?path=${path}`)).body.version as string;
  return { ...made, store, call, op, restore, version };
}

describe("what undo has to keep true", () => {
  test("a restore that fails after moving the newer file aside puts it back", async () => {
    let failing = false;
    let keeps = 0;
    const d = await bare({}, (history) => ({
      ...history,
      keep: (...args) => {
        if (failing && ++keeps === 2) return Promise.reject(new CannotKeep(false));
        return history.keep(...args);
      },
    }));
    const renamed = await d.op({ op: "rename", path: "a.md", destPath: "b.md" });
    await writeFile(join(d.dir, "a.md"), "newer");
    failing = true;
    const back = await d.restore(renamed.body.undo);
    expect(back.status).toBeGreaterThanOrEqual(400);
    expect(await text(join(d.dir, "a.md"))).toBe("newer");
    expect(await text(join(d.dir, "b.md"))).toBe("first");
  });

  test("taking back a restore that replaced something brings that back too", async () => {
    const d = await bare();
    const renamed = await d.op({ op: "rename", path: "a.md", destPath: "b.md" });
    await writeFile(join(d.dir, "a.md"), "newer");
    const back = await d.restore(renamed.body.undo);
    expect([back.status, await text(join(d.dir, "a.md")), await there(join(d.dir, "b.md"))]).toEqual([200, "first", false]);
    const again = await d.restore(back.body.undo);
    expect([again.status, await text(join(d.dir, "a.md")), await text(join(d.dir, "b.md"))]).toEqual([200, "newer", "first"]);
    const once = await d.restore(again.body.undo);
    expect([once.status, await text(join(d.dir, "a.md")), await there(join(d.dir, "b.md"))]).toEqual([200, "first", false]);
  });

  test("a restore that fails part way where nothing was leaves nothing behind", async () => {
    const d = await bare();
    await mkdir(join(d.dir, "f", "locked"), { recursive: true });
    await writeFile(join(d.dir, "f", "locked", "a"), "readable");
    await chmod(join(d.dir, "f", "locked"), 0o500);
    await writeFile(join(d.dir, "f", "z"), "unreadable");
    const gone = await d.op({ op: "delete", path: "f" });
    const saved = join(d.store, gone.body.undo, "saved");
    await chmod(join(saved, "z"), 0o000);
    cleanups.push(async () => void (await chmod(join(saved, "locked"), 0o700).catch(() => undefined)));
    const back = await d.restore(gone.body.undo);
    expect(back.status).toBeGreaterThanOrEqual(400);
    expect(await there(join(d.dir, "f"))).toBe(false);
  });

  test("a copy that could not be taken back is not made", async () => {
    const d = await bare({ maxChangeBytes: 100 });
    await writeFile(join(d.dir, "big"), "x".repeat(101));
    const copied = await d.op({ op: "copy", path: "big", destPath: "big2" });
    expect([copied.status, copied.body.error.includes("nothing was changed")]).toEqual([413, true]);
    expect(await there(join(d.dir, "big2"))).toBe(false);
  });

  test("a kept hard-linked file does not change when its other name is edited", async () => {
    const d = await bare();
    await link(join(d.dir, "a.md"), join(d.dir, "twin.md"));
    await link(join(d.dir, "docs", "deep", "b.md"), join(d.dir, "twin-b.md"));
    const file = await d.op({ op: "delete", path: "a.md", expectedVersion: await d.version("a.md") });
    const folder = await d.op({ op: "delete", path: "docs" });
    await writeFile(join(d.dir, "twin.md"), "edited since");
    await writeFile(join(d.dir, "twin-b.md"), "edited since");
    expect((await d.restore(file.body.undo)).status).toBe(200);
    expect((await d.restore(folder.body.undo)).status).toBe(200);
    expect(await text(join(d.dir, "a.md"))).toBe("first");
    expect(await text(join(d.dir, "docs", "deep", "b.md"))).toBe("bee");
  });

  test("the limits hold when a kept folder is read-only inside", async () => {
    const d = await bare({ maxTotalBytes: 15 });
    for (const name of ["one", "two", "three"]) {
      await mkdir(join(d.dir, name, "locked"), { recursive: true });
      await writeFile(join(d.dir, name, "locked", "f"), "x".repeat(10));
      await chmod(join(d.dir, name, "locked"), 0o500);
      expect((await d.op({ op: "delete", path: name })).status).toBe(200);
    }
    const kept = await readdir(d.store);
    expect(kept.length).toBe(1);
    await chmod(join(d.store, kept[0]!, "saved", "locked"), 0o700);
  });

  test("when old copies cannot be cleared, the change is refused and nothing is lost", async () => {
    const d = await bare({ maxEntries: 1 });
    expect((await d.op({ op: "createFile", path: "n1", content: "" })).status).toBe(200);
    // The oldest kept change cannot be removed while its folder is locked.
    const oldest = join(d.store, (await readdir(d.store))[0]!);
    await chmod(oldest, 0o500);
    cleanups.push(() => chmod(oldest, 0o700).catch(() => undefined));
    const refused = await d.op({ op: "delete", path: "a.md", expectedVersion: await d.version("a.md") });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(await text(join(d.dir, "a.md"))).toBe("first");
  });
});
