/** @jsxImportSource react */
// Horizon Desk Files surface: thin adapter over the shared @godspeedai/cognate-ui-astryx
// ExplorerPane. Connects to Horizon's operator-only `/desk/files/*` roots (when configured)
// AND lets the operator mount local browser folders (`showDirectoryPicker`) or individual
// device files (`useDeviceFiles`) under the exact same Explorer + sibling-document-tabs contract.
// Changes are not confirmed, so each one can be undone. Folders mounted in the browser are written by the package itself, past
// the server, and are not covered.
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ExplorerPane,
  type ExplorerEntry,
  type ExplorerFileContent,
  type ExplorerFsPort,
  type ExplorerRoot,
} from "@godspeedai/cognate-ui-astryx/explorer";
import { saveUnderFreeName, type FileSelection } from "@godspeedai/cognate-ui-astryx/composition";

/** Write a new Markdown file into the first configured folder. Resolves to its name, or says why it could not. */
export async function saveDeskMarkdown(name: string, text: string): Promise<string> {
  const { roots } = await fetch("/desk/files/roots", { credentials: "same-origin" }).then((r) => readJsonOrThrow<{ roots: ExplorerRoot[] }>(r));
  const root = roots?.[0];
  if (!root) throw new Error("Add a folder under Files to save here. Copy as Markdown works without one.");
  return saveUnderFreeName(name, (path) => fetch("/desk/files/op", {
    method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
    body: JSON.stringify({ op: "createFile", rootId: root.id, path, content: text }),
  }).then((r) => readJsonOrThrow(r)));
}

export interface DeskFilesProps {
  readonly request: import("@godspeedai/cognate-ui-astryx/composition").ViewerRequest | undefined;
  readonly active: boolean;
  readonly scope: string;
  readonly devicePane: import("react").ReactNode;
  readonly deviceDirty: boolean;
  readonly onHighlight?: ((selection: FileSelection) => void) | undefined;
  readonly onDiscuss?: ((question: string) => void) | undefined;
}

async function readJsonOrThrow<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

type Send = (url: string, init?: RequestInit) => Promise<Response>;

const post = (send: Send, url: string, body: unknown): Promise<Response> =>
  send(url, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** The server folders as the Explorer reads and changes them. `changed` gets the id that takes each change back. */
export function deskFileSystem(send: Send, changed: (rootId: string, undo: string) => void): ExplorerFsPort {
  const op = async (rootId: string, body: Record<string, unknown>) => {
    const done = await readJsonOrThrow<{ version?: string; undo?: string }>(await post(send, "/desk/files/op", { ...body, rootId }));
    if (done.undo) changed(rootId, done.undo);
    return done;
  };
  return {
    async list(root, relPath) {
      const qs = new URLSearchParams({ rootId: root.id });
      if (relPath) qs.set("path", relPath);
      const res = await send(`/desk/files/list?${qs.toString()}`, { credentials: "same-origin" });
      return readJsonOrThrow<{ entries: ExplorerEntry[]; truncated?: boolean }>(res);
    },
    async read(root, relPath) {
      const qs = new URLSearchParams({ rootId: root.id, path: relPath });
      const res = await send(`/desk/files/read?${qs.toString()}`, { credentials: "same-origin" });
      return readJsonOrThrow<ExplorerFileContent>(res);
    },
    async createFile(root, relPath, content = "") {
      await op(root.id, { op: "createFile", path: relPath, content });
    },
    async createDirectory(root, relPath) {
      await op(root.id, { op: "createDirectory", path: relPath });
    },
    async rename(root, oldRelPath, newRelPath) {
      await op(root.id, { op: "rename", path: oldRelPath, destPath: newRelPath });
    },
    async copy(root, srcRelPath, destRelPath) {
      await op(root.id, { op: "copy", path: srcRelPath, destPath: destRelPath });
    },
    async delete(root, relPath, _kind, expectedVersion) {
      await op(root.id, { op: "delete", path: relPath, expectedVersion });
    },
    async write(root, relPath, content, expectedVersion) {
      return op(root.id, { op: "write", path: relPath, content, expectedVersion });
    },
  };
}

export interface KeptChange {
  readonly rootId: string;
  readonly id: string;
  readonly at: string;
  readonly words: string;
  readonly path: string;
}

/** The change just made with its Undo, and the recent ones. */
export function FileChanges({ changes, lastId, note, busy, onUndo, onOpen }: {
  readonly changes: readonly KeptChange[];
  readonly lastId: string | null;
  readonly note: string;
  readonly busy: boolean;
  readonly onUndo: (change: KeptChange) => void;
  readonly onOpen: () => void;
}) {
  const last = changes.find((change) => change.id === lastId);
  return (
    <div className="desk-file-changes">
      <p role="status">
        {last !== undefined && (
          <>
            {last.words}. <button type="button" className="primary" disabled={busy} onClick={() => onUndo(last)}>Undo</button>{" "}
          </>
        )}
        {note}
      </p>
      <details onToggle={(event) => { if (event.currentTarget.open) onOpen(); }}>
        <summary>Recent changes</summary>
        <p>Horizon keeps what was there before, for up to 30 days. Changes in folders you opened from this device are not kept.</p>
        {changes.length === 0 ? <p>Nothing to undo.</p> : (
          <ul>
            {changes.map((change) => (
              <li key={change.id}>
                <span>{change.words}</span> <time dateTime={change.at}>{new Date(change.at).toLocaleString()}</time>{" "}
                <button type="button" disabled={busy} aria-label={`Undo: ${change.words}`} onClick={() => onUndo(change)}>Undo</button>
              </li>
            ))}
          </ul>
        )}
      </details>
    </div>
  );
}

export function DeskFiles({ request, active, scope, devicePane, deviceDirty, onHighlight, onDiscuss }: DeskFilesProps) {
  const [problem, report] = useState("");
  const [serverRoots, setServerRoots] = useState<readonly ExplorerRoot[]>([]);
  const openRequest = useMemo(
    () =>
      request && {
        path: request.path ?? request.passage?.source.path ?? "",
        rootId: request.resource?.rootId ?? request.passage?.source.rootId ?? "",
        environmentId: request.resource?.environmentId ?? request.passage?.source.environmentId,
        passage: request.passage,
      },
    [request],
  );
  const fetchedRootsRef = useRef(false), [looked, known] = useState(false);

  useEffect(() => {
    if (!active || fetchedRootsRef.current) return;
    fetchedRootsRef.current = true;
    void fetch("/desk/files/roots", { credentials: "same-origin" })
      .then((r) => readJsonOrThrow<{ roots: ExplorerRoot[] }>(r))
      .then((body: { roots?: readonly ExplorerRoot[] }) => {
        if (Array.isArray(body.roots)) {
          setServerRoots(body.roots);
          report("");
          known(true);
        }
      })
      .catch(() => {
        fetchedRootsRef.current = false;
        report("Workspace unavailable. Reopen Files to retry.");
      });
  }, [active]);

  const [changes, setChanges] = useState<readonly KeptChange[]>([]);
  const [lastId, setLastId] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState<{ rootId: string; environmentId: string; path: string }>();
  const rootsRef = useRef(serverRoots);
  rootsRef.current = serverRoots;

  const loadChanges = useMemo(
    () => async () => {
      const lists = await Promise.all(
        rootsRef.current.map(async (root) => {
          const res = await fetch(`/desk/files/history?${new URLSearchParams({ rootId: root.id })}`, { credentials: "same-origin" });
          const { changes: kept } = await readJsonOrThrow<{ changes: Omit<KeptChange, "rootId">[] }>(res);
          return kept.map((change) => ({ ...change, rootId: root.id }));
        }),
      );
      // Ids start with the time, so they sort newest first across folders.
      setChanges(lists.flat().sort((a, b) => b.id.localeCompare(a.id)));
    },
    [],
  );
  const showChanges = useMemo(() => () => void loadChanges().catch(() => setNote("Recent changes could not be read.")), [loadChanges]);

  const serverFs = useMemo(
    () =>
      deskFileSystem(fetch, (_rootId, undo) => {
        setLastId(undo);
        setNote("");
        showChanges();
      }),
    [showChanges],
  );

  const undo = async (change: KeptChange) => {
    setBusy(true);
    try {
      const done = await readJsonOrThrow<{ undo: string }>(await post(fetch, "/desk/files/restore", { rootId: change.rootId, id: change.id }));
      // The Undo button now takes this back again.
      setLastId(done.undo);
      // The Explorer has no way to be told a folder changed, so its own Refresh is pressed: open drafts are kept.
      const refresh = document.querySelector<HTMLButtonElement>('.desk-files button[aria-label="Refresh Explorer"]');
      refresh?.click();
      // It is not there while a document is open in place of the file list.
      setNote(refresh ? "" : "Press Refresh above the file list to see it there.");
      const root = rootsRef.current.find((r) => r.id === change.rootId);
      if (root) setReload({ rootId: root.id, environmentId: root.environmentId, path: change.path });
      await loadChanges();
    } catch (error) {
      setNote(error instanceof Error ? error.message : "That could not be undone.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
    {serverRoots.length > 0 && <FileChanges changes={changes} lastId={lastId} note={note} busy={busy} onUndo={(change) => void undo(change)} onOpen={showChanges} />}
    <ExplorerPane
      roots={serverRoots}
      fs={serverFs}
      active={active}
      persistenceKey={`horizon:${scope}`}
      devicePane={devicePane}
      deviceDirty={deviceDirty}
      openRequest={openRequest}
      reloadSignal={reload}
      onHighlight={onHighlight}
      onDiscuss={onDiscuss}
      emptyState={<p>{problem || (!looked ? "Opening the attached folder…" : "No folder is attached to this desk yet. Attach one in setup, or open a file from this device.")}</p>}
    />
    </>
  );
}
