// The Files tab offers Undo right after a change and keeps a list of recent ones.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { deskFileSystem, FileChanges } from "../src/ui/desk/DeskFiles.tsx";

const root = { id: "r", name: "ws", environmentId: "horizon-local" } as never;

describe("undo in the Files tab", () => {
  test("every change reports the id that takes it back", async () => {
    const sent: any[] = [];
    const told: [string, string][] = [];
    const fs = deskFileSystem(
      async (_url, init) => {
        sent.push(JSON.parse(String(init?.body)));
        return Response.json({ ok: true, undo: `u${sent.length}` });
      },
      (rootId, undo) => told.push([rootId, undo]),
    );
    await fs.createFile!(root, "a", "x");
    await fs.createDirectory!(root, "d");
    await fs.rename!(root, "a", "b");
    await fs.copy!(root, "b", "c");
    await fs.write!(root, "c", "y", "v");
    await fs.delete!(root, "c", "file", "v");
    expect(sent.map((body) => body.op)).toEqual(["createFile", "createDirectory", "rename", "copy", "write", "delete"]);
    expect(told).toEqual([1, 2, 3, 4, 5, 6].map((n) => ["r", `u${n}`]));
  });

  test("the last change has one Undo button, and recent changes can each be taken back", () => {
    const changes = [
      { rootId: "r", id: "2", at: "2026-12-31T10:00:00.000Z", words: "Deleted notes.md", path: "notes.md" },
      { rootId: "r", id: "1", at: "2026-12-31T09:00:00.000Z", words: "Changed plan.md", path: "plan.md" },
    ];
    const markup = renderToStaticMarkup(<FileChanges changes={changes} lastId="2" note="" busy={false} onUndo={() => undefined} onOpen={() => undefined} />);
    expect(markup).toContain("Deleted notes.md");
    expect(markup).toContain(">Undo<");
    expect(markup).toContain("Recent changes");
    expect(markup).toContain('aria-label="Undo: Changed plan.md"');
    expect(renderToStaticMarkup(<FileChanges changes={[]} lastId={null} note="" busy={false} onUndo={() => undefined} onOpen={() => undefined} />)).not.toContain(">Undo<");
  });
});
