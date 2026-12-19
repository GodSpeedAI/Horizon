import { Database } from "bun:sqlite";

/** The newest migration the store records. */
export const schemaVersion = (path: string): number => {
  const db = new Database(path, { readonly: true });
  try {
    return (db.query("SELECT MAX(version) AS version FROM schema_versions").get() as { version: number }).version;
  } finally {
    db.close();
  }
};

/** Turns a current store into one written before migration 4: what migrations 4 and 5 added is dropped, with their version rows. */
export const toSchema3 = (path: string): void => {
  const db = new Database(path);
  try {
    db.exec("DROP TABLE run_leases; ALTER TABLE outbox DROP COLUMN lease_generation; ALTER TABLE outbox DROP COLUMN lease_owner; DELETE FROM schema_versions WHERE version > 3;");
  } finally {
    db.close();
  }
};
