/**
 * What was there before a change to a workspace file, kept so the change can be taken back.
 *
 * A private folder (0700) under Horizon's own data, outside the workspace. Each change is one folder holding `entry.json` and,
 * when something was there, `saved` (the file or folder itself). An entry is written, content and all, before the change is made:
 * if it cannot be, the change is refused. Bounded by size per change, total size, count and age; the oldest go first.
 */
import { randomUUID } from "node:crypto";
import { chmod, cp, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import * as nodePath from "node:path";

export interface HistoryLimits {
  readonly maxChangeBytes: number;
  readonly maxTotalBytes: number;
  readonly maxEntries: number;
  readonly maxAgeMs: number;
}

const LIMITS: HistoryLimits = { maxChangeBytes: 100 * 1024 * 1024, maxTotalBytes: 500 * 1024 * 1024, maxEntries: 200, maxAgeMs: 30 * 24 * 60 * 60_000 };
const MAX_CHANGE_FILES = 20_000;

/**
 * How to take a change back. `content`: put `saved` back at `path`. `created`: take `path` away. `moved`: move `from` back to
 * `path`, then put `saved`, if there is one, at `from`. `words` says what happened, for the person.
 */
export type Change = { readonly rootId: string; readonly path: string; readonly words: string } & (
  | { readonly kind: "content" }
  | { readonly kind: "created" }
  | { readonly kind: "moved"; readonly from: string }
);

export type Entry = Change & { readonly id: string; readonly at: string; readonly bytes: number };

const ID = /^\d{13}-[0-9a-f-]{36}$/;

export class CannotKeep extends Error {
  constructor(readonly tooBig: boolean) {
    super(
      tooBig
        ? "This is too big for Horizon to keep a copy of, so nothing was changed. Make this change outside Horizon."
        : "Horizon could not keep a copy of what is there now, so nothing was changed.",
    );
  }
}

/** Bytes and files under `path`, links counted as themselves and never followed. */
async function measure(path: string, total = { bytes: 0, files: 0 }): Promise<{ bytes: number; files: number }> {
  const info = await lstat(path);
  total.files += 1;
  if (info.isDirectory()) for (const name of await readdir(path)) await measure(nodePath.join(path, name), total);
  else total.bytes += info.size;
  return total;
}

/** The copy is whole but the original could not be fully removed. The copy is kept. */
class PartlyMoved extends Error {}

/** Whether any file under `path` has another name somewhere. */
async function hardLinked(path: string): Promise<boolean> {
  const info = await lstat(path);
  if (!info.isDirectory()) return info.nlink > 1;
  for (const name of await readdir(path)) if (await hardLinked(nodePath.join(path, name))) return true;
  return false;
}

/**
 * Moves a file or folder. Across filesystems, or when a file in it has another name (a rename would keep the two joined, so an
 * edit through the other would change the moved one), it is copied first and the original removed only once the copy is whole.
 */
export async function move(from: string, to: string): Promise<void> {
  if (!(await hardLinked(from))) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    }
  }
  await cp(from, to, { recursive: true, errorOnExist: true, force: false });
  await rm(from, { recursive: true, force: false }).catch((cause: unknown) => {
    throw new PartlyMoved("the original was only partly removed", { cause });
  });
}

/** Removes a tree whole. A folder in it that is read-only is opened first, or it could not be emptied. */
export async function removeTree(path: string): Promise<void> {
  const open = async (at: string): Promise<void> => {
    if (!(await lstat(at)).isDirectory()) return;
    await chmod(at, 0o700);
    for (const name of await readdir(at)) await open(nodePath.join(at, name));
  };
  await open(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  await rm(path, { recursive: true, force: true });
}

/** Removes a kept change. */
async function drop(path: string): Promise<void> {
  // The kept change's own folder is ours; only what was saved inside it carries permissions from elsewhere.
  await removeTree(nodePath.join(path, "saved"));
  await rm(path, { recursive: true, force: true });
}

export function fileHistory(dir: string, limits: Partial<HistoryLimits> = {}) {
  const bound = { ...LIMITS, ...limits };
  const folder = nodePath.resolve(dir);
  let last = 0;

  const slot = (id: string): string => nodePath.join(folder, id);

  async function read(id: string): Promise<Entry | null> {
    if (!ID.test(id)) return null;
    try {
      const entry = JSON.parse(await readFile(nodePath.join(slot(id), "entry.json"), "utf8")) as Entry;
      return Date.parse(entry.at) + bound.maxAgeMs > Date.now() ? { ...entry, id } : null;
    } catch {
      return null;
    }
  }

  /** Newest first. */
  async function ids(): Promise<string[]> {
    const names = await readdir(folder).catch(() => [] as string[]);
    return names.filter((name) => ID.test(name)).sort().reverse();
  }

  /** Clears the oldest until a change of `incoming` bytes fits. Throws if something that has to go cannot be removed. */
  async function prune(keep: ReadonlySet<string>, incoming: number): Promise<void> {
    let bytes = incoming;
    let count = 1;
    for (const id of await ids()) {
      const entry = await read(id);
      bytes += entry?.bytes ?? 0;
      count += 1;
      if (keep.has(id)) continue;
      if (entry === null || bytes > bound.maxTotalBytes || count > bound.maxEntries) await drop(slot(id));
    }
  }

  return {
    folder,
    read,
    saved: (id: string): string => nodePath.join(slot(id), "saved"),
    async list(rootId: string): Promise<Entry[]> {
      const all = await Promise.all((await ids()).map(read));
      return all.filter((entry): entry is Entry => entry !== null && entry.rootId === rootId);
    },
    discard: (id: string): Promise<void> => drop(slot(id)),
    /** Throws `CannotKeep` when what is at `path` is more than one change may keep. */
    async fits(path: string): Promise<void> {
      const size = await measure(path);
      if (size.bytes > Math.min(bound.maxChangeBytes, bound.maxTotalBytes) || size.files > MAX_CHANGE_FILES) throw new CannotKeep(true);
    },
    /**
     * Records a change before it is made. `existing` is what the change will replace or remove: it is measured against the
     * bound first, and `take` puts it (copied or moved) at the place it is given. Throws `CannotKeep`, having changed nothing.
     */
    async keep(change: Change, existing?: { readonly path: string; readonly take: (to: string) => Promise<void> }, protect: readonly string[] = []): Promise<string> {
      let id = "";
      try {
        const size = existing === undefined ? { bytes: 0, files: 0 } : await measure(existing.path);
        if (size.bytes > Math.min(bound.maxChangeBytes, bound.maxTotalBytes) || size.files > MAX_CHANGE_FILES) throw new CannotKeep(true);
        await mkdir(folder, { recursive: true, mode: 0o700 });
        await chmod(folder, 0o700);
        // Room is made before anything is taken, so a limit that cannot be kept refuses the change with nothing done.
        await prune(new Set(protect), size.bytes);
        last = Math.max(Date.now(), last + 1);
        id = `${String(last).padStart(13, "0")}-${randomUUID()}`;
        await mkdir(slot(id), { mode: 0o700 });
        const entry = { ...change, at: new Date().toISOString(), bytes: size.bytes };
        await writeFile(nodePath.join(slot(id), "entry.json"), JSON.stringify(entry), { mode: 0o600, flag: "wx" });
        await existing?.take(nodePath.join(slot(id), "saved"));
      } catch (error) {
        if (error instanceof PartlyMoved) throw error;
        // A half-taken copy is dropped only while the original is still there.
        if (id !== "" && (existing === undefined || (await lstat(existing.path).then(() => true, () => false)))) await drop(slot(id)).catch(() => undefined);
        throw error instanceof CannotKeep ? error : new CannotKeep(false);
      }
      return id;
    },
  };
}

export type FileHistory = ReturnType<typeof fileHistory>;
