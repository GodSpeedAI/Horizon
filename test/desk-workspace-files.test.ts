import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { configuredDeskRoots } from "../src/desk/workspace-files.ts";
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

async function withWorkspaceApp(writable = false, inner: readonly string[] = []): Promise<{ app: DeskApp; dir: string }> {
  const base = await mkdtemp(join(tmpdir(), "horizon-files-"));
  const dir = join(base, "ws");
  const outside = join(base, "outside");
  await mkdir(join(dir, "src", "nested"), { recursive: true });
  await mkdir(join(dir, ".git"), { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
  await writeFile(join(dir, "README.md"), "# Horizon Workspace\n");
  await writeFile(join(dir, "src", "nested", "index.ts"), "export const v = 42;\n");
  await writeFile(join(outside, "secret.txt"), "top secret");
  await symlink(join(outside, "secret.txt"), join(dir, "escape.txt"));

  process.env.HORIZON_WORKSPACE_ROOT = [dir, ...inner.map((name) => join(dir, name))].join(delimiter);
  if (writable) process.env.HORIZON_WORKSPACE_WRITABLE = "1";
  else delete process.env.HORIZON_WORKSPACE_WRITABLE;
  const app = await startDeskApp();
  cleanups.push(async () => {
    await app.stop();
    await rm(base, { recursive: true, force: true });
  });
  return { app, dir };
}

describe("Horizon /desk/files operator-only workspace API", () => {
  test("refuses unpaired browsers and lists/reads authorized workspace safely", async () => {
    const { app } = await withWorkspaceApp(false);

    // Unpaired browser is refused
    const bare = await fetch(`${app.base}/desk/files/roots`, { headers: { "x-test-no-session": "1" } });
    expect(bare.status).toBe(401);

    const roots = (await app.get("/desk/files/roots")) as { roots: { id: string; readOnly: boolean }[] };
    expect(roots.roots.length).toBe(1);
    expect(roots.roots[0]!.readOnly).toBe(true);

    const rootId = roots.roots[0]!.id;
    const list = (await app.get("/desk/files/list?")) as { entries: { name: string; kind: string }[] };
    const names = list.entries.map((e) => e.name);
    expect(names).not.toContain(".git");
    expect(names[0]).toBe("src");
    expect(list.entries.find((e) => e.name === "escape.txt")?.kind).toBe("symlink");

    const readme = (await app.get("/desk/files/read?path=README.md")) as { text: string; language: string };
    expect(readme.text).toBe("# Horizon Workspace\n");
    expect(readme.language).toBe("markdown");

    // Traversal, .git, symlink escape, and read-only mutation are refused
    const trav = await fetch(`${app.base}/desk/files/read?path=../outside/secret.txt`);
    expect(trav.status).toBe(403);
    const esc = await fetch(`${app.base}/desk/files/read?path=escape.txt`);
    expect(esc.status).toBe(403);
    const git = await fetch(`${app.base}/desk/files/read?path=.git/HEAD`);
    expect(git.status).toBe(403);
    const roMut = await app.post("/desk/files/op", { op: "createFile", rootId, path: "nope.txt", content: "x" });
    expect(roMut.status).toBe(403);
  });

  test("when explicitly writable, performs real create, rename, copy, write and delete on disk", async () => {
    const { app, dir } = await withWorkspaceApp(true);
    const rootId = (await app.get("/desk/files/roots") as {roots:{id:string}[]}).roots[0]!.id;

    expect((await app.post("/desk/files/op", { op: "createDirectory", rootId, path: "docs" })).status).toBe(200);
    expect((await app.post("/desk/files/op", { op: "createFile", rootId, path: "docs/note.md", content: "v1" })).status).toBe(200);
    expect(await readFile(join(dir, "docs", "note.md"), "utf8")).toBe("v1");

    expect((await app.post("/desk/files/op", { op: "rename", rootId, path: "docs/note.md", destPath: "docs/renamed.md" })).status).toBe(200);
    expect(await readFile(join(dir, "docs", "renamed.md"), "utf8")).toBe("v1");

    expect((await app.post("/desk/files/op", { op: "copy", rootId, path: "docs/renamed.md", destPath: "docs/copy.md" })).status).toBe(200);
    expect(await readFile(join(dir, "docs", "copy.md"), "utf8")).toBe("v1");

    const expectedVersion = (await app.get("/desk/files/read?path=docs/copy.md") as { version:string }).version;
    expect((await app.post("/desk/files/op", {op:"rename",rootId,path:"docs/copy.md",destPath:"README.md"})).status).toBe(409);
    expect((await app.post("/desk/files/op", {op:"write",rootId,path:"docs/copy.md",content:"oops"})).status).toBe(409);
    expect((await app.post("/desk/files/op", { op: "write", expectedVersion, rootId, path: "docs/copy.md", content: "v2" })).status).toBe(200);
    expect((await app.post("/desk/files/op", {op:"write",expectedVersion,rootId,path:"docs/copy.md",content:"oops"})).status).toBe(409);
    expect(await readFile(join(dir, "docs", "copy.md"), "utf8")).toBe("v2");

    // A delete carries the revision the person confirmed: the earlier one no longer names this file.
    expect((await app.post("/desk/files/op", { op: "delete", rootId, path: "docs/copy.md", expectedVersion })).status).toBe(409);
    expect(await readFile(join(dir, "docs", "copy.md"), "utf8")).toBe("v2");
    const confirmed = (await app.get("/desk/files/read?path=docs/copy.md") as { version: string }).version;
    expect((await app.post("/desk/files/op", { op: "delete", rootId, path: "docs/copy.md", expectedVersion: confirmed })).status).toBe(200);
    const afterDel = await fetch(`${app.base}/desk/files/read?path=docs/copy.md`);
    expect(afterDel.status).toBe(404);
  });

  test("keeps odd names and characters, and refuses a delete that names no revision", async () => {
    const { app, dir } = await withWorkspaceApp(true);
    const rootId = ((await app.get("/desk/files/roots")) as { roots: { id: string }[] }).roots[0]!.id;
    const op = (body: unknown) => app.post("/desk/files/op", body as Record<string, unknown>);

    await writeFile(join(dir, "..notes.txt"), "dots");
    expect((await app.get("/desk/files/read?path=..notes.txt") as { text: string }).text).toBe("dots");

    // A real replacement character at the end is text; only a character cut by the size limit is left out.
    await writeFile(join(dir, "mark.txt"), "a\uFFFD");
    expect((await app.get("/desk/files/read?path=mark.txt") as { text: string }).text).toBe("a\uFFFD");
    await writeFile(join(dir, "long.txt"), "x".repeat(512 * 1024 - 1) + "é");
    const long = (await app.get("/desk/files/read?path=long.txt")) as { text: string; truncated: boolean };
    expect([long.truncated, long.text.length, long.text.endsWith("x")]).toEqual([true, 512 * 1024 - 1, true]);

    expect((await op({ op: "delete", rootId, path: "mark.txt" })).status).toBe(400);
    expect(await readFile(join(dir, "mark.txt"), "utf8")).toBe("a\uFFFD");
    expect((await op({ op: "delete", rootId, path: "src" })).status).toBe(200);

    // A file too large to show still has a revision to confirm.
    await writeFile(join(dir, "huge.bin"), Buffer.alloc(16 * 1024 * 1024 + 1));
    const huge = (await app.get("/desk/files/read?path=huge.bin")) as { version: string };
    expect((await op({ op: "delete", rootId, path: "huge.bin", expectedVersion: huge.version })).status).toBe(200);

    expect((await op(null)).status).toBe(400);
  });

  test("one change at a time, also between a root and a folder inside it that is a root too", async () => {
    const { app, dir } = await withWorkspaceApp(true, ["src"]);
    const roots = ((await app.get("/desk/files/roots")) as { roots: { id: string }[] }).roots;
    await writeFile(join(dir, "src", "shared.txt"), "one");
    const expectedVersion = ((await app.get("/desk/files/read?path=src/shared.txt")) as { version: string }).version;
    const save = (rootId: string, path: string, content: string) => app.post("/desk/files/op", { op: "write", rootId, path, content, expectedVersion });
    const results = await Promise.all([save(roots[0]!.id, "src/shared.txt", "two"), save(roots[1]!.id, "shared.txt", "three")]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });
});

test("the folder attached in setup is shown to read, and a named folder takes its place", () => {
  const before = process.env.HORIZON_WORKSPACE_ROOT;
  try {
    delete process.env.HORIZON_WORKSPACE_ROOT;
    delete process.env.HORIZON_WORKSPACE_WRITABLE;
    expect(configuredDeskRoots()).toEqual([]);
    expect(configuredDeskRoots(`/srv/a${delimiter}b `).map((r) => r.path)).toEqual([`/srv/a${delimiter}b `]);
    expect(configuredDeskRoots("/srv/work").map((r) => [r.path, r.writable])).toEqual([["/srv/work", false]]);
    process.env.HORIZON_WORKSPACE_ROOT = "/srv/named";
    expect(configuredDeskRoots("/srv/work").map((r) => r.path)).toEqual(["/srv/named"]);
  } finally { if (before === undefined) delete process.env.HORIZON_WORKSPACE_ROOT; else process.env.HORIZON_WORKSPACE_ROOT = before; }
});
