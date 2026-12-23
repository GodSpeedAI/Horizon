// The previews kept so a confirmation can name one: few, short-lived, and without the words once confirmed.
import { expect, test } from "bun:test";
import { openSqliteStore } from "@godspeedai/cognate-store-sqlite";

import { claimPreview, PREVIEW_LIFE_MS, readPreview, savePreview, textDigest, type PreviewRecord } from "../src/capabilities/handoff-route.ts";
import { UI_STATE_COLLECTION } from "../src/capabilities/workspace-records.ts";

const record = (draftId: string): PreviewRecord => ({
  draftId, caseId: "c", text: textDigest("Write the release note"), review: null,
  route: { kind: "expert", expertId: "builder", workspaceId: "ws", taskId: null, model: null, definition: "d" },
  shown: { agent: "Builder", model: "m", folder: "web", access: "Can read, not change", task: "t", instructions: "A long set of instructions.", tools: "read", limits: "8 steps at most" },
});

test("one open preview for a draft and tab, expired ones go with the next write, and a confirmed one keeps no words", async () => {
  const store = openSqliteStore({ path: ":memory:" });
  const kept = async () => (((await store.getRecord(UI_STATE_COLLECTION, "handoff-previews:t:me")) as unknown as { value: { open: Record<string, unknown> } }).value.open);
  const save = (draft: string, tab: string, now: number) => savePreview(store, "t", "me", record(draft), tab, now);
  const read = (id: string, now: number) => readPreview(store, "t", "me", id, now);

  const first = await save("draft-1", "a", 1_000);
  for (let i = 0; i < 20; i++) await save("draft-1", "a", 2_000 + i);
  expect(Object.keys(await kept())).toHaveLength(1);
  expect(await read(first, 3_000)).toBeUndefined();

  const mine = await save("draft-1", "a", 4_000);
  const other = await save("draft-1", "b", 4_000);
  expect([await read(mine, 5_000), await read(other, 5_000)].every((p) => typeof p === "object")).toBe(true);

  expect(await claimPreview(store, "t", "me", mine, 5_000)).toBe(true);
  expect(await claimPreview(store, "t", "me", mine, 5_000)).toBe(true);
  const next = await save("draft-1", "a", 6_000);
  // The confirmed one stays for a repeat of its confirmation, without what was shown.
  expect(await read(mine, 6_000)).toMatchObject({ draftId: "draft-1", route: { definition: "d" } });
  expect(JSON.stringify(await store.getRecord(UI_STATE_COLLECTION, `handoff-confirmed:t:me:${mine}`))).not.toContain("instructions");
  expect(JSON.stringify(await kept())).not.toContain("Write the release note");
  expect(await read(next, 6_000)).toBeDefined();

  const later = 6_000 + PREVIEW_LIFE_MS + 1;
  expect(await read(next, later)).toBe("too-old");
  // Read in time, claimed too late, or replaced in between: no claim, so nothing may be sent on it.
  expect(await claimPreview(store, "t", "me", next, later)).toBe(false);
  expect(await claimPreview(store, "t", "me", first, 3_000)).toBe(false);
  await save("draft-2", "a", later);
  expect(Object.keys(await kept())).toHaveLength(1);
  expect(await read(next, later)).toBe("too-old");
  // A confirmed one does not expire, however many writes and hours have passed.
  expect(await read(mine, later + 100 * PREVIEW_LIFE_MS)).toMatchObject({ draftId: "draft-1" });

  // Two pages writing at the same moment lose neither.
  const both = await Promise.all([save("draft-3", "a", later), save("draft-4", "a", later)]);
  for (const id of both) expect(await read(id, later)).toBeDefined();
});
