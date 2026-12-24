import { expect, test } from "bun:test";
import { renderToString } from "react-dom/server";
import { createElement } from "react";
import { Unsaved, useUnsaved } from "../src/ui/desk/unsaved.ts";

/** One rendering of a form over `value`; returns how it ends. Effects do not run here, so the store is set as they would. */
function form(store: Unsaved<string>, value: string | null, done: (saved: string | null) => void): (saved: string | null) => void {
  let end: ((saved: string | null) => void) | undefined;
  renderToString(createElement(() => { end = useUnsaved(store, "note", value, done); return null; }));
  store.keep("note", value);
  return end!;
}

test("back at what was opened, nothing is kept", () => {
  const store = new Unsaved<string>();
  form(store, "changed", () => {});
  expect(store.get("note")).toBe("changed");
  form(store, null, () => {});
  expect(store.get("note")).toBeUndefined();
});

test("giving a form up, or saving it, lets its words go", () => {
  for (const saved of [null, "saved"]) {
    const store = new Unsaved<string>();
    const ends: (string | null)[] = [];
    form(store, "changed", (after) => ends.push(after))(saved);
    expect(store.get("note")).toBeUndefined();
    expect(ends).toEqual([saved]);
  }
});
