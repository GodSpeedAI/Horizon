// Local composition preview only. Leave the existing operational seed and credentials alone.
import { openSqliteStore } from "@godspeedai/cognate-store-sqlite";
import { loadConfig } from "../src/config/load.ts";
import { saveNote, NOTE_COLLECTION } from "../src/capabilities/notes.ts";
import { appendRow, listConversation } from "../src/capabilities/conversation.ts";
import { join, resolve } from "node:path";
import { existsSync } from "node:fs";

const root = resolve(process.argv[2] ?? "");
const path = join(root, "state/app.sqlite");
if (!root.endsWith("/cw-preview") || !existsSync(path) || process.env.HORIZON_STORE !== path)
  throw Error("Specify an initialized cw-preview home");
const { operator } = loadConfig(undefined, { readOnly: true });
const who = { tenant: operator.tenant, operator: operator.principal.id };
const store = openSqliteStore({ path });
const { seedBooks } = await import(resolve("../cognate/packages/ui-astryx/scripts/seed-notebooks.ts"));
await seedBooks(
  store,
  { ...who, scope: "desk:" + who.tenant },
  join(root, "home/sample"),
  resolve(".agents/reports/composition/native-atlas.json"),
);
const notes = [
  ["Walk the ferry route again at dusk. Check glare from the rain shelter.", "fieldwork"],
  ["At the market steps, the accessible turn is already behind you. Test a sign at Cedar Lane.", "accessibility"],
  ["The clock tower is a useful landmark. Photograph it from the landing and library bridge.", "landmarks"],
  ["Compare outbound and return trips separately. Look for places where visitors pause.", "research"],
  ["Bring a paper map and a matte sign mock-up for the next walk.", "prototype"],
  ["Invite a wheelchair user to review the step-free route before recommending changes.", "accessibility"],
] as const;
const prior = await listConversation(store, who);
for (const [index, [body, tag]] of notes.entries()) {
  const now = new Date(Date.now() - index * 3600000 - (index > 2 ? 86400000 : 0));
  const id = "composition-fixture:" + JSON.stringify([who.tenant, who.operator, index]);
  if (!(await store.getRecord("preview-notes", id))) {
    const n = await saveNote(store, {
      ...who,
      now,
      timeZone: "America/New_York",
      input: { body, tags: ["harbour", tag] },
    });
    if (!(await store.getRecord(NOTE_COLLECTION, n.note_id))) throw Error("Note was not committed");
    await store.commit({
      appends: [],
      records: [{ collection: "preview-notes", id, expectedVersion: 0, value: { note: n.note_id } }],
    });
  }
  if (!prior.some((r) => r.words === body))
    await appendRow(
      store,
      who,
      { source: "you", kind: "note", words: body, outcome: "Preview note · Harbour Walk", status: "done" },
      now,
    );
}
console.log("Desk notebooks, notes and conversation ready");
