/** @jsxImportSource react */
// Horizon Desk Files surface: thin adapter over the shared @godspeedai/cognate-ui-astryx
// ExplorerPane. Connects to Horizon's operator-only `/desk/files/*` roots (when configured)
// AND lets the operator mount local browser folders (`showDirectoryPicker`) or individual
// device files (`useDeviceFiles`) under the exact same Explorer + sibling-document-tabs contract.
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

  const serverFs = useMemo<ExplorerFsPort>(
    () => ({
      async list(root, relPath) {
        const qs = new URLSearchParams({ rootId: root.id });
        if (relPath) qs.set("path", relPath);
        const res = await fetch(`/desk/files/list?${qs.toString()}`, { credentials: "same-origin" });
        return readJsonOrThrow<{ entries: ExplorerEntry[]; truncated?: boolean }>(res);
      },
      async read(root, relPath) {
        const qs = new URLSearchParams({ rootId: root.id, path: relPath });
        const res = await fetch(`/desk/files/read?${qs.toString()}`, { credentials: "same-origin" });
        return readJsonOrThrow<ExplorerFileContent>(res);
      },
      async createFile(root, relPath, content = "") {
        const res = await fetch("/desk/files/op", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ op: "createFile", rootId: root.id, path: relPath, content }),
        });
        await readJsonOrThrow(res);
      },
      async createDirectory(root, relPath) {
        const res = await fetch("/desk/files/op", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ op: "createDirectory", rootId: root.id, path: relPath }),
        });
        await readJsonOrThrow(res);
      },
      async rename(root, oldRelPath, newRelPath) {
        const res = await fetch("/desk/files/op", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ op: "rename", rootId: root.id, path: oldRelPath, destPath: newRelPath }),
        });
        await readJsonOrThrow(res);
      },
      async copy(root, srcRelPath, destRelPath) {
        const res = await fetch("/desk/files/op", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ op: "copy", rootId: root.id, path: srcRelPath, destPath: destRelPath }),
        });
        await readJsonOrThrow(res);
      },
      async delete(root, relPath, _kind, expectedVersion) {
        const res = await fetch("/desk/files/op", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ op: "delete", rootId: root.id, path: relPath, expectedVersion }),
        });
        await readJsonOrThrow(res);
      },
      async write(root, relPath, content, expectedVersion) {
        const res = await fetch("/desk/files/op", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ op: "write", rootId: root.id, path: relPath, content, expectedVersion }),
        });
        return readJsonOrThrow<{ version?: string }>(res);
      },
    }),
    [],
  );

  return (
    <ExplorerPane
      roots={serverRoots}
      fs={serverFs}
      active={active}
      persistenceKey={`horizon:${scope}`}
      devicePane={devicePane}
      deviceDirty={deviceDirty}
      openRequest={openRequest}
      onHighlight={onHighlight}
      onDiscuss={onDiscuss}
      emptyState={<p>{problem || (!looked ? "Opening the attached folder…" : "No folder is attached to this desk yet. Attach one in setup, or open a file from this device.")}</p>}
    />
  );
}
