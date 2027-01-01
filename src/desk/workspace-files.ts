/**
 * Operator-only, root-contained workspace filesystem routes for Horizon's Desk Files Explorer.
 *
 * Security invariants (fail-closed):
 * - Activated only when `HORIZON_WORKSPACE_ROOT` is set, the operator has attached a project, or explicit `roots` are given.
 * - Callers MUST already be authenticated as a paired human operator, non-agent (`page === null`),
 *   and not in presenting mode (enforced in `app.ts` before invoking `serveDeskFiles`).
 * - Relative paths only: leading slashes, drive letters, `~`, NUL bytes, and `..` escapes are refused.
 * - `.git` and `.cognate` are hidden from listings and refused on read/write.
 * - Every resolved target is checked with `realpath()` against the real root so symlinks cannot escape.
 * - Mutations (`POST /desk/files/op`) are refused (403) unless `writable` is explicitly enabled
 *   (`HORIZON_WORKSPACE_WRITABLE=1`).
 * - Nothing is confirmed, so everything can be taken back: before a change, what is there is kept in a private folder
 *   (`file-history.ts`), and a change that cannot be kept is refused. `GET /desk/files/history` lists them and
 *   `POST /desk/files/restore` takes one back, saving whatever is there now first.
 */
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { cp, lstat, mkdir, open, readdir, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import * as nodePath from "node:path";
import { CannotKeep, move, removeTree, type Entry, type FileHistory } from "./file-history.ts";

export const HORIZON_MAX_LIST_ENTRIES = 500;
export const HORIZON_MAX_READ_BYTES = 512 * 1024;
const MAX_LOAD_BYTES = 16 * 1024 * 1024;
const BLOCKED_TOP_DIRS = new Set([".git", ".cognate"]);

export interface DeskWorkspaceRoot {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly writable: boolean;
}

const LANGUAGES: Readonly<Record<string, string>> = {
  ts: "typescript",
  tsx: "tsx",
  js: "javascript",
  jsx: "jsx",
  json: "json",
  md: "markdown",
  py: "python",
  rs: "rust",
  go: "go",
  css: "css",
  html: "html",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  sh: "shell",
  sql: "sql",
  txt: "text",
  sea: "sea",
};

function languageFor(name: string): string | undefined {
  const lower = name.toLowerCase();
  if (lower === "dockerfile") return "dockerfile";
  if (lower === "justfile") return "just";
  if (lower === "makefile") return "makefile";
  const dot = lower.lastIndexOf(".");
  return dot < 0 ? undefined : LANGUAGES[lower.slice(dot + 1)];
}

function underOrEqual(target: string, parent: string): boolean {
  const rel = nodePath.relative(nodePath.resolve(parent), nodePath.resolve(target));
  return rel !== ".." && !rel.startsWith(`..${nodePath.sep}`) && !nodePath.isAbsolute(rel);
}

function cleanRelative(raw: unknown, allowEmpty: boolean): string {
  const val = raw === undefined || raw === null ? "" : raw;
  if (typeof val !== "string") throw new DeskFileError(400, "path must be a relative string");
  if (val.includes("\0")) throw new DeskFileError(400, "invalid path");
  if (val.startsWith("/") || val.startsWith("\\") || /^[A-Za-z]:/.test(val) || val.startsWith("~")) {
    throw new DeskFileError(400, "absolute paths are not allowed");
  }
  const parts: string[] = [];
  for (const part of val.split(/[\\/]+/)) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) throw new DeskFileError(403, "path leaves workspace root");
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  if (parts.some((part) => BLOCKED_TOP_DIRS.has(part.toLowerCase()))) {
    throw new DeskFileError(403, `${parts[0]} is protected and cannot be accessed`);
  }
  if (parts.length === 0 && !allowEmpty) throw new DeskFileError(400, "a file path is required");
  return parts.join("/");
}

class DeskFileError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function assertRealContained(rootPath: string, absPath: string, allowMissingLeaf = false): Promise<void> {
  const realRoot = await realpath(rootPath).catch(() => {
    throw new DeskFileError(404, "workspace root not found");
  });
  let checkPath = absPath;
  if (allowMissingLeaf) {
    checkPath = nodePath.dirname(absPath);
  }
  let realTarget: string;
  try {
    realTarget = await realpath(checkPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") throw new DeskFileError(404, "no such file or folder in workspace");
    throw new DeskFileError(403, "cannot access path");
  }
  // Refuse links even if they currently resolve inside the root (protected aliases and loops).
  const expected = nodePath.join(realRoot, nodePath.relative(rootPath, checkPath));
  if (realTarget !== expected || !underOrEqual(realTarget, realRoot)) {
    throw new DeskFileError(403, "path resolves outside workspace root (symbolic link refused)");
  }
}

export const LOCAL_ENVIRONMENT = "horizon-local";

/** The folders the operator named for this desk, or else the project they attached during setup. */
export function configuredDeskRoots(attached?: string): readonly DeskWorkspaceRoot[] {
  const named = process.env.HORIZON_WORKSPACE_ROOT?.trim();
  // Only the named list is split. The attached project is one folder, whatever characters its name has.
  const paths = named ? named.split(nodePath.delimiter).map((p) => p.trim()).filter(Boolean) : attached ? [attached] : [];
  const writable = process.env.HORIZON_WORKSPACE_WRITABLE === "1";
  return paths.map((p) => {
      const resolved = nodePath.resolve(p);
      return {
        id: "workspace-" + digest(resolved).slice(0, 24),
        name: nodePath.basename(resolved) || "workspace",
        path: resolved,
        writable,
      };
    });
}

function digest(data: string | Uint8Array) {
  return createHash("sha256").update(data).digest("hex");
}

let changing = false;
/** One change at a time for the whole desk. Roots may overlap, so a lock for each root would let two changes meet in one file. */
async function exclusive<T>(action: () => Promise<T>): Promise<T> {
  if (changing) throw new DeskFileError(409, "Another change is in progress. Retry after it finishes.");
  changing = true;
  try {
    return await action();
  } finally {
    changing = false;
  }
}

/** Writes a file that must not exist yet. A write that fails part way leaves nothing behind. */
async function writeNew(path: string, bytes: string | Buffer, mode?: number): Promise<void> {
  const file = await open(path, "wx", mode);
  try {
    await file.writeFile(bytes);
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  } finally {
    await file.close();
  }
}

/** The revision of a file of any size, read in pieces. */
async function fileDigest(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const piece of createReadStream(path)) hash.update(piece as Buffer);
  return hash.digest("hex");
}

async function requireAbsent(path: string) {
  try {
    await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  throw new DeskFileError(409, "A resource with that name already exists.");
}

async function checkTree(path: string) {
  const info = await lstat(path);
  if (info.isFile()) return;
  if (!info.isDirectory()) throw new DeskFileError(403, "Links and special files cannot be copied or moved.");
  for (const name of await readdir(path)) {
    if (BLOCKED_TOP_DIRS.has(name.toLowerCase())) throw new DeskFileError(403, "Folder contains protected resources.");
    await checkTree(nodePath.join(path, name));
  }
}

const JSON_HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

/** What is at `path`, or null when nothing is. A link is returned as a link. */
const found = (path: string) =>
  lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  });

/** The folders above `rel`, made if missing. Any of them that is a link or a file refuses. */
async function parentsFor(rootPath: string, rel: string): Promise<void> {
  let at = rootPath;
  for (const part of rel.split("/").slice(0, -1)) {
    at = nodePath.join(at, part);
    const info = await found(at);
    if (info === null) await mkdir(at);
    else if (!info.isDirectory()) throw new DeskFileError(403, "path resolves outside workspace root (symbolic link refused)");
  }
  await assertRealContained(rootPath, nodePath.join(rootPath, ...rel.split("/")), true);
}

const named = (info: { isDirectory(): boolean }, path: string): string => (info.isDirectory() ? `folder ${path}` : path);

/**
 * Takes one kept change back. Whatever is at the place now is kept first, so this never destroys anything, and the returned id
 * takes this back in turn.
 */
async function takeBack(root: DeskWorkspaceRoot, history: FileHistory, entry: Entry, allowed: (abs: string) => void): Promise<string> {
  const at = (stored: string) => {
    const rel = cleanRelative(stored, false);
    const abs = nodePath.join(root.path, ...rel.split("/"));
    allowed(abs);
    return { rel, abs };
  };
  const target = at(entry.path);
  const gone = new DeskFileError(409, "It is no longer there, so there is nothing to take back.");
  /** Keeps what is at `abs` by moving it away, and says how to bring it back. */
  const setAside = async (rel: string, abs: string, words: string): Promise<string> => {
    await assertRealContained(root.path, abs, true);
    await checkTree(abs);
    return history.keep({ kind: "content", rootId: root.id, path: rel, words }, { path: abs, take: (to) => move(abs, to) }, [entry.id]);
  };

  if (entry.kind === "created") {
    if ((await found(target.abs)) === null) throw gone;
    await assertRealContained(root.path, target.abs, false);
    return setAside(target.rel, target.abs, `Removed ${target.rel}`);
  }
  if (entry.kind === "moved") {
    const from = at(entry.from);
    if ((await found(from.abs)) === null) throw gone;
    await assertRealContained(root.path, from.abs, false);
    await checkTree(from.abs);
    await parentsFor(root.path, target.rel);
    const displaced = (await found(target.abs)) === null ? undefined : await setAside(target.rel, target.abs, `Replaced ${target.rel}`);
    try {
      // The undo keeps its own copy of what was moved aside, so taking it back brings that back too.
      const aside = displaced === undefined ? undefined : history.saved(displaced);
      const undo = await history.keep(
        { kind: "moved", rootId: root.id, path: from.rel, from: target.rel, words: `Moved ${from.rel} back to ${target.rel}` },
        aside === undefined ? undefined : { path: aside, take: (to) => cp(aside, to, { recursive: true }) },
        [entry.id, ...(displaced === undefined ? [] : [displaced])],
      );
      try {
        await rename(from.abs, target.abs);
        const replaced = history.saved(entry.id);
        if ((await found(replaced)) !== null)
          await cp(replaced, from.abs, { recursive: true, errorOnExist: true, force: false }).catch(async (error: unknown) => {
            if ((error as NodeJS.ErrnoException).code !== "ERR_FS_CP_EEXIST") await removeTree(from.abs);
            await rename(target.abs, from.abs);
            throw error;
          });
      } catch (error) {
        await history.discard(undo);
        throw error;
      }
      return undo;
    } catch (error) {
      // Put what was moved aside back; its record goes with it.
      if (displaced !== undefined) {
        await move(history.saved(displaced), target.abs);
        await history.discard(displaced);
      }
      throw error;
    }
  }
  const saved = history.saved(entry.id);
  if ((await found(saved)) === null) throw new DeskFileError(404, "The kept copy is gone.");
  await parentsFor(root.path, target.rel);
  const current = await found(target.abs);
  const undo =
    current === null
      ? await history.keep({ kind: "created", rootId: root.id, path: target.rel, words: `Restored ${target.rel}` }, undefined, [entry.id])
      : await setAside(target.rel, target.abs, `Restored ${named(current, target.rel)}`);
  try {
    await cp(saved, target.abs, { recursive: true, errorOnExist: true, force: false });
  } catch (error) {
    // Take the partial copy away, unless something else made what is there, and put what was there back; its record goes with it.
    if (current !== null || (error as NodeJS.ErrnoException).code !== "ERR_FS_CP_EEXIST") await removeTree(target.abs);
    if (current !== null) await move(history.saved(undo), target.abs);
    await history.discard(undo);
    throw error;
  }
  return undo;
}

export async function serveDeskFiles(
  request: Request,
  url: URL,
  roots: readonly DeskWorkspaceRoot[] = configuredDeskRoots(),
  /** Where earlier versions are kept. Without it nothing is changed. */
  history?: FileHistory,
): Promise<Response> {
  try {
    if (url.pathname === "/desk/files/roots" && request.method === "GET") {
      return Response.json(
        {
          roots: roots.map((r) => ({
            id: r.id,
            name: r.name,
            environmentId: LOCAL_ENVIRONMENT,
            rootPath: r.path,
            readOnly: !r.writable,
            capabilities: {
              read: true,
              write: r.writable,
              createFile: r.writable,
              createDirectory: r.writable,
              rename: r.writable,
              delete: r.writable,
              move: r.writable,
              copy: r.writable,
              revealInOs: false,
              gitStatus: false,
            },
          })),
        },
        { headers: JSON_HEADERS },
      );
    }

    const resolveRoot = (rootId: string | null | undefined): DeskWorkspaceRoot => {
      const found = rootId ? roots.find((r) => r.id === rootId) : roots[0];
      if (!found) throw new DeskFileError(404, "no workspace root configured");
      return found;
    };

    /** The kept copies are Horizon's, also when a folder shown here happens to contain them. */
    const notHistory = (abs: string): void => {
      if (history !== undefined && (underOrEqual(abs, history.folder) || underOrEqual(history.folder, abs))) {
        throw new DeskFileError(403, "That holds Horizon's own copies of earlier versions and cannot be changed here.");
      }
    };

    if (url.pathname === "/desk/files/history" && request.method === "GET") {
      const root = resolveRoot(url.searchParams.get("rootId"));
      const changes = (await history?.list(root.id)) ?? [];
      return Response.json({ changes: changes.map(({ id, at, words, path }) => ({ id, at, words, path })) }, { headers: JSON_HEADERS });
    }

    if (url.pathname === "/desk/files/restore" && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as { rootId?: unknown; id?: unknown } | null;
      if (typeof body?.rootId !== "string" || typeof body.id !== "string" || !request.headers.get("content-type")?.startsWith("application/json"))
        throw new DeskFileError(400, "A workspace and JSON request are required.");
      const root = resolveRoot(body.rootId);
      if (!root.writable) throw new DeskFileError(403, "workspace is read-only under current Horizon authority");
      const id = body.id;
      return await exclusive(async () => {
        const entry = await history?.read(id);
        if (history === undefined || entry === null || entry === undefined || entry.rootId !== root.id) throw new DeskFileError(404, "That change is no longer kept.");
        const undo = await takeBack(root, history, entry, notHistory);
        return Response.json({ ok: true, path: entry.path, undo, words: "Done." }, { headers: JSON_HEADERS });
      });
    }

    if (url.pathname === "/desk/files/list" && request.method === "GET") {
      const root = resolveRoot(url.searchParams.get("rootId"));
      const rel = cleanRelative(url.searchParams.get("path") ?? "", true);
      const abs = rel ? nodePath.join(root.path, ...rel.split("/")) : root.path;
      await assertRealContained(root.path, abs, false);
      const st = await stat(abs).catch(() => {
        throw new DeskFileError(404, "no such folder in workspace");
      });
      if (!st.isDirectory()) throw new DeskFileError(400, "path is not a folder");
      const rawEntries = await readdir(abs, { withFileTypes: true });
      const visible = rawEntries.filter((e) => !BLOCKED_TOP_DIRS.has(e.name.toLowerCase()) && !e.name.includes("\\"));
      visible.sort(
        (a, b) =>
          Number(b.isDirectory()) - Number(a.isDirectory()) ||
          a.name.localeCompare(b.name, undefined, { numeric: true }),
      );
      const entries = await Promise.all(
        visible.slice(0, HORIZON_MAX_LIST_ENTRIES).map(async (e) => {
          const entryRel = rel ? `${rel}/${e.name}` : e.name;
          const entryAbs = nodePath.join(abs, e.name);
          const ls = await lstat(entryAbs).catch(() => undefined);
          if (ls?.isSymbolicLink()) return { name: e.name, path: entryRel, kind: "symlink" as const };
          if (e.isDirectory()) return { name: e.name, path: entryRel, kind: "directory" as const };
          return {
            name: e.name,
            path: entryRel,
            kind: "file" as const,
            ...(ls?.size !== undefined ? { size: ls.size } : {}),
          };
        }),
      );
      entries.sort((a, b) => {
        const ad = a.kind === "directory" ? 0 : 1;
        const bd = b.kind === "directory" ? 0 : 1;
        if (ad !== bd) return ad - bd;
        return a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.name.localeCompare(b.name);
      });
      return Response.json(
        {
          rootId: root.id,
          path: rel,
          entries: entries.slice(0, HORIZON_MAX_LIST_ENTRIES),
          truncated: visible.length > HORIZON_MAX_LIST_ENTRIES,
        },
        { headers: JSON_HEADERS },
      );
    }

    if (url.pathname === "/desk/files/read" && request.method === "GET") {
      const root = resolveRoot(url.searchParams.get("rootId"));
      const rel = cleanRelative(url.searchParams.get("path"), false);
      const abs = nodePath.join(root.path, ...rel.split("/"));
      await assertRealContained(root.path, abs, false);
      const st = await stat(abs).catch(() => {
        throw new DeskFileError(404, "no such file in workspace");
      });
      if (!st.isFile()) throw new DeskFileError(400, "path is not a file");
      const language = languageFor(nodePath.basename(abs));

      if (st.size > MAX_LOAD_BYTES) {
        return Response.json(
          {
            size: st.size,
            binary: false,
            truncated: true,
            version: await fileDigest(abs),
            readOnly: !root.writable,
            ...(language ? { language } : {}),
          },
          { headers: JSON_HEADERS },
        );
      }
      const bytes = await readFile(abs);
      const version = digest(bytes);
      let invalid = false;
      try {
        new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        invalid = true;
      }
      if (invalid || bytes.includes(0)) {
        return Response.json(
          {
            size: st.size,
            binary: true,
            truncated: false,
            version,
            readOnly: !root.writable,
            ...(language ? { language } : {}),
          },
          { headers: JSON_HEADERS },
        );
      }
      const truncated = bytes.length > HORIZON_MAX_READ_BYTES;
      // A cut can fall inside a character. In stream mode the decoder holds that piece back, and a real U+FFFD stays.
      let text = new TextDecoder("utf-8").decode(truncated ? bytes.subarray(0, HORIZON_MAX_READ_BYTES) : bytes, { stream: truncated });
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      return Response.json(
        {
          size: st.size,
          text,
          binary: false,
          truncated,
          version,
          readOnly: !root.writable,
          ...(language ? { language } : {}),
        },
        { headers: JSON_HEADERS },
      );
    }

    if (url.pathname === "/desk/files/op" && request.method === "POST") {
      const parsed: unknown = await request.json().catch(() => null);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new DeskFileError(400, "A JSON object is required.");
      const body = parsed as {
        readonly op?: string;
        readonly rootId?: string;
        readonly path?: string;
        readonly destPath?: string;
        readonly content?: string;
        readonly expectedVersion?: string;
      };
      const root = resolveRoot(body.rootId);
      if (!root.writable) {
        throw new DeskFileError(403, "workspace is read-only under current Horizon authority");
      }
      if (!body.rootId || !request.headers.get("content-type")?.startsWith("application/json"))
        throw new DeskFileError(400, "A workspace and JSON request are required.");
      if (
        (body.op === "write" || body.op === "createFile") &&
        (typeof body.content !== "string" || Buffer.byteLength(body.content) > HORIZON_MAX_READ_BYTES)
      )
        throw new DeskFileError(400, "Expected text up to 512 KiB.");
      return await exclusive(async () => {
        const op = body.op;
        if (history === undefined) throw new CannotKeep(false);
        /** Records the change, makes it, and drops the record if it did not happen. */
        const recorded = async (change: Parameters<FileHistory["keep"]>[0], make: () => Promise<unknown>): Promise<string> => {
          const undo = await history.keep(change);
          try {
            await make();
          } catch (error) {
            await history.discard(undo);
            throw error;
          }
          return undo;
        };
        if (op === "createFile") {
          const rel = cleanRelative(body.path, false);
          const abs = nodePath.join(root.path, ...rel.split("/"));
          await assertRealContained(root.path, abs, true);
          notHistory(abs);
          const undo = await recorded({ kind: "created", rootId: root.id, path: rel, words: `Created ${rel}` }, () =>
            writeNew(abs, typeof body.content === "string" ? body.content : "").catch((e: NodeJS.ErrnoException) => {
              if (e.code === "EEXIST") throw new DeskFileError(409, "a file with that name already exists");
              throw new DeskFileError(500, e.message);
            }),
          );
          return Response.json({ ok: true, path: rel, undo }, { headers: JSON_HEADERS });
        }
        if (op === "createDirectory") {
          const rel = cleanRelative(body.path, false);
          const abs = nodePath.join(root.path, ...rel.split("/"));
          await assertRealContained(root.path, abs, true);
          notHistory(abs);
          const undo = await recorded({ kind: "created", rootId: root.id, path: rel, words: `Created folder ${rel}` }, () =>
            mkdir(abs, { recursive: false }).catch((e: NodeJS.ErrnoException) => {
              if (e.code === "EEXIST") throw new DeskFileError(409, "a folder with that name already exists");
              throw new DeskFileError(500, e.message);
            }),
          );
          return Response.json({ ok: true, path: rel, undo }, { headers: JSON_HEADERS });
        }
        if (op === "rename") {
          const oldRel = cleanRelative(body.path, false);
          const newRel = cleanRelative(body.destPath, false);
          const oldAbs = nodePath.join(root.path, ...oldRel.split("/"));
          const newAbs = nodePath.join(root.path, ...newRel.split("/"));
          await assertRealContained(root.path, oldAbs, false);
          await assertRealContained(root.path, newAbs, true);
          await requireAbsent(newAbs);
          await checkTree(oldAbs);
          notHistory(oldAbs);
          notHistory(newAbs);
          const undo = await recorded({ kind: "moved", rootId: root.id, path: oldRel, from: newRel, words: `Renamed ${oldRel} to ${newRel}` }, () => rename(oldAbs, newAbs));
          return Response.json({ ok: true, path: newRel, undo }, { headers: JSON_HEADERS });
        }
        if (op === "copy") {
          const srcRel = cleanRelative(body.path, false);
          const destRel = cleanRelative(body.destPath, false);
          const srcAbs = nodePath.join(root.path, ...srcRel.split("/"));
          const destAbs = nodePath.join(root.path, ...destRel.split("/"));
          await assertRealContained(root.path, srcAbs, false);
          await assertRealContained(root.path, destAbs, true);
          await requireAbsent(destAbs);
          await checkTree(srcAbs);
          notHistory(srcAbs);
          notHistory(destAbs);
          // Undoing a copy keeps it first, so a copy too big to keep could not be undone.
          await history.fits(srcAbs);
          const undo = await recorded({ kind: "created", rootId: root.id, path: destRel, words: `Copied ${srcRel} to ${destRel}` }, () => cp(srcAbs, destAbs, { recursive: true, errorOnExist: true, force: false }));
          return Response.json({ ok: true, path: destRel, undo }, { headers: JSON_HEADERS });
        }
        if (op === "delete") {
          const rel = cleanRelative(body.path, false);
          const abs = nodePath.join(root.path, ...rel.split("/"));
          await assertRealContained(root.path, abs, false);
          await checkTree(abs);
          notHistory(abs);
          const info = await lstat(abs);
          // The person confirmed the revision they were shown. A file replaced since is not the one they agreed to remove.
          if (info.isFile()) {
            if (typeof body.expectedVersion !== "string") throw new DeskFileError(400, "Deleting a file needs the revision you confirmed. Open it first. Nothing was deleted.");
            if ((await fileDigest(abs)) !== body.expectedVersion)
              throw new DeskFileError(409, "File changed since you confirmed. Nothing was deleted.");
          }
          // Deleting is moving it into the kept copies: there is no moment at which it is gone from both places.
          const undo = await history.keep({ kind: "content", rootId: root.id, path: rel, words: `Deleted ${named(info, rel)}` }, { path: abs, take: (to) => move(abs, to) });
          return Response.json({ ok: true, path: rel, undo }, { headers: JSON_HEADERS });
        }
        if (op === "write") {
          const rel = cleanRelative(body.path, false);
          const abs = nodePath.join(root.path, ...rel.split("/"));
          await assertRealContained(root.path, abs, false);
          const info = await lstat(abs);
          if (!info.isFile() || info.nlink !== 1 || info.size > HORIZON_MAX_READ_BYTES)
            throw new DeskFileError(403, "Only complete, regular text files can be edited.");
          const original = await readFile(abs);
          if (!body.expectedVersion || digest(original) !== body.expectedVersion)
            throw new DeskFileError(409, "File changed on disk. Your draft is kept.");
          if (original.includes(0)) throw new DeskFileError(400, "Binary file");
          const before = new TextDecoder("utf-8", { fatal: true }).decode(original);
          const content = before.includes("\r\n") ? body.content!.replace(/\r?\n/g, "\r\n") : body.content!;
          const bytes = Buffer.from((original.subarray(0, 3).toString("hex") === "efbbbf" ? "\ufeff" : "") + content);
          if (bytes.length > HORIZON_MAX_READ_BYTES || bytes.includes(0))
            throw new DeskFileError(400, "Expected text up to 512 KiB.");
          notHistory(abs);
          const temp = nodePath.join(nodePath.dirname(abs), ".desk-" + randomUUID());
          await writeNew(temp, bytes, info.mode & 0o777);
          let undo: string | undefined;
          try {
            await assertRealContained(root.path, abs);
            if (digest(await readFile(abs)) !== body.expectedVersion)
              throw new DeskFileError(409, "File changed during save.");
            if (!bytes.equals(original)) undo = await history.keep({ kind: "content", rootId: root.id, path: rel, words: `Changed ${rel}` }, { path: abs, take: (to) => writeNew(to, original, info.mode & 0o777) });
            await rename(temp, abs).catch(async (error: unknown) => {
              if (undo !== undefined) await history.discard(undo);
              throw error;
            });
          } finally {
            await rm(temp, { force: true });
          }
          if (digest(await readFile(abs)) !== digest(bytes))
            throw new DeskFileError(409, "Could not verify saved file.");
          return Response.json({ ok: true, version: digest(bytes), ...(undo === undefined ? {} : { undo }) }, { headers: JSON_HEADERS });
        }
        throw new DeskFileError(400, `unsupported file operation: ${String(op)}`);
      });
    }

    return new Response("Not Found", { status: 404, headers: JSON_HEADERS });
  } catch (err) {
    if (err instanceof CannotKeep) {
      return Response.json({ ok: false, error: err.message }, { status: err.tooBig ? 413 : 507, headers: JSON_HEADERS });
    }
    if (err instanceof DeskFileError) {
      return Response.json({ ok: false, error: err.message }, { status: err.status, headers: JSON_HEADERS });
    }
    const msg = "Filesystem operation failed. Check permissions and refresh Explorer.";
    return Response.json({ ok: false, error: msg }, { status: 500, headers: JSON_HEADERS });
  }
}
