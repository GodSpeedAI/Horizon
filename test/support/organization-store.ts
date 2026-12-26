/** A desk store on disk, for tests that close it and open it again. */
import { openSqliteStore } from "@godspeedai/cognate-store-sqlite";
export function createSqliteStore(path: string) {
  const store = openSqliteStore({ path });
  let open = true;
  return { store, close: () => { if (open) { open = false; store.close(); } } };
}
