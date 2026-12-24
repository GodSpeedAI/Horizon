import { useEffect, useRef } from "react";

/**
 * Words typed in a form and not saved yet, kept in this page while Details shows something else.
 * What is kept is always what the form holds now: back at what it was opened with, nothing is kept.
 */
export class Unsaved<T> {
  readonly #kept = new Map<string, T>();
  get(key: string): T | undefined {
    return this.#kept.get(key);
  }
  keep(key: string, value: T | null): void {
    if (value === null) this.#kept.delete(key);
    else this.#kept.set(key, value);
  }
}

/** Keeps `value` (null: nothing to keep) and returns how the form ends: `saved` is null when the person gave it up. */
export function useUnsaved<T, R>(store: Unsaved<T>, key: string, value: T | null, done: (saved: R | null) => void): (saved: R | null) => void {
  const now = JSON.stringify(value);
  const here = useRef(true);
  useEffect(() => store.keep(key, value), [store, key, now]);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  return (saved) => {
    // Details may show something else by the time an answer comes. Only what was saved is let go, and nothing else is closed.
    if (here.current || JSON.stringify(store.get(key) ?? null) === now) store.keep(key, null);
    if (here.current) done(saved);
  };
}
