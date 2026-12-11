/**
 * SEA-Forge #227 AC5: record-kind coverage for the local stores.
 *
 * Inventory scope is the exploration table in the #227 map (cge-227-writer-retirement §4):
 * `horizon-cases`, `horizon-onboarding`, `horizon-ui-state`, the four notebook collections,
 * and the interaction-domain collections (navigation intent/settlement/suspension, panels,
 * panel answers, conversation, decisions/holds, lessons, labels). Collections listed there
 * as outside scope (refusals, reconciliation, pending-confirmations, desk lock/migrations/
 * requests, remote enrollments, capacity ledger) are unchanged by #227 and not asserted here.
 *
 * Every inventoried kind must have at least one live production writer and at least one
 * production reader, proven by a named writer/reader symbol in its owning file plus a
 * mechanical write-site/read-site scan — except `horizon-cases`, which is asserted
 * reader-only: no production writer (the retired `openCase` in workspace-records; the remote
 * layer's keeper-delegation `deps.openCase` callback is a different, keeper-only path and is
 * not the local writer), readers retained, and the legacy label rendered. The sole
 * `horizon-cases` writer anywhere is the test-only fixture seeder in
 * `test/support/legacy-case.ts`. Notebook places on legacy refs are proven functionally in
 * `test/desk-legacy-case.test.tsx`; the `.sea` `CaseRecord` entity is a semantic declaration,
 * not a store collection, and is asserted as such at the end.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..");
const read = (rel: string): string => readFileSync(join(ROOT, rel), "utf8");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else if (/\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

const srcFiles = walk(join(ROOT, "src")).map((p) => relative(ROOT, p));
const srcText = new Map(srcFiles.map((rel) => [rel, read(rel)]));

const symbolDefined = (file: string, symbol: string): boolean =>
  new RegExp(`(?:async\\s+)?function\\s+${symbol}\\b|(?:export\\s+)?const\\s+${symbol}\\b`).test(srcText.get(file) ?? "");

interface KindWriterReader {
  readonly file: string;
  readonly symbol: string;
}

interface KindEntry {
  readonly collection: string;
  readonly constName: string;
  /** Primary owning file: holds the collection constant definition and (by default) the write/read sites. */
  readonly owner: string;
  readonly writers: readonly KindWriterReader[];
  readonly readers: readonly KindWriterReader[];
  /** Overrides the default `collection: <CONST>` / `streamId: <CONST>` write-site scan (searched in the writer files). */
  readonly writePattern?: RegExp;
}

const W = (file: string, symbol: string): KindWriterReader => ({ file, symbol });

const INVENTORY: readonly KindEntry[] = [
  {
    collection: "horizon-cases",
    constName: "CASE_COLLECTION",
    owner: "src/capabilities/workspace-records.ts",
    writers: [],
    readers: [W("src/capabilities/workspace-records.ts", "latestCase")],
  },
  {
    collection: "horizon-onboarding",
    constName: "ONBOARDING_COLLECTION",
    owner: "src/capabilities/workspace-records.ts",
    writers: [W("src/capabilities/workspace-records.ts", "setOnboardingSkipped")],
    readers: [W("src/capabilities/workspace-records.ts", "onboardingSkipped")],
  },
  {
    collection: "horizon-ui-state",
    constName: "UI_STATE_COLLECTION",
    owner: "src/capabilities/workspace-records.ts",
    writers: [W("src/capabilities/workspace-records.ts", "setPresenting")],
    readers: [W("src/capabilities/workspace-records.ts", "presentingOn")],
  },
  {
    collection: "horizon-notes",
    constName: "NOTE_COLLECTION",
    owner: "src/capabilities/notes.ts",
    writers: [W("src/capabilities/notes.ts", "saveNote")],
    readers: [W("src/capabilities/notes.ts", "getNote")],
  },
  {
    collection: "horizon-note-revisions",
    constName: "NOTE_REVISION_COLLECTION",
    owner: "src/capabilities/notes.ts",
    writers: [W("src/capabilities/notes.ts", "saveNote")],
    readers: [W("src/capabilities/notes.ts", "noteHistory")],
  },
  {
    collection: "horizon-note-placements",
    constName: "NOTE_PLACEMENT_COLLECTION",
    owner: "src/capabilities/notes.ts",
    writers: [W("src/capabilities/notes.ts", "saveNote")],
    readers: [W("src/capabilities/notes.ts", "listCase")],
  },
  {
    collection: "horizon-tags",
    constName: "TAG_COLLECTION",
    owner: "src/capabilities/notes.ts",
    writers: [W("src/capabilities/notes.ts", "saveNote")],
    readers: [W("src/capabilities/notes.ts", "listTags")],
  },
  {
    collection: "horizon.navigation-intents",
    constName: "INTENT_STREAM",
    owner: "src/capabilities/navigation-intent.ts",
    writers: [W("src/capabilities/navigation-intent.ts", "appendIntentRecord")],
    readers: [W("src/capabilities/navigation-intent.ts", "readIntentRecords")],
  },
  {
    collection: "horizon.navigation-intent-attempts",
    constName: "INTENT_ATTEMPT_STREAM",
    owner: "src/capabilities/navigation-intent.ts",
    writers: [W("src/capabilities/navigation-intent.ts", "appendIntentAttempt")],
    readers: [W("src/capabilities/navigation-intent.ts", "readIntentAttempts")],
  },
  {
    collection: "horizon.navigation-intent-index",
    constName: "INTENT_INDEX_COLLECTION",
    owner: "src/capabilities/navigation-intent.ts",
    writers: [W("src/capabilities/navigation-intent.ts", "appendIntentRecord")],
    readers: [W("src/capabilities/navigation-intent.ts", "committedRecord")],
  },
  {
    // The audit collection's read is the version lookup (`getRecord`) inside its writer;
    // the attempt stream above carries the exported reader (`readIntentAttempts`).
    collection: "horizon.navigation-intent-audit",
    constName: "INTENT_AUDIT_COLLECTION",
    owner: "src/capabilities/navigation-intent.ts",
    writers: [W("src/capabilities/navigation-intent.ts", "appendIntentAttempt")],
    readers: [W("src/capabilities/navigation-intent.ts", "appendIntentAttempt")],
  },
  {
    collection: "horizon-navigation-intent-pending",
    constName: "PENDING_COLLECTION",
    owner: "src/capabilities/pending-intent.ts",
    writers: [W("src/capabilities/pending-intent.ts", "reservePendingIntent")],
    readers: [W("src/capabilities/pending-intent.ts", "readPending")],
  },
  {
    collection: "horizon.navigation-intent-settlement",
    constName: "SETTLEMENT_COLLECTION",
    owner: "src/capabilities/navigation-settlement.ts",
    writers: [W("src/capabilities/navigation-settlement.ts", "appendSettlement")],
    readers: [W("src/capabilities/navigation-settlement.ts", "latestSettlement")],
  },
  {
    collection: "horizon.navigation-intent-settlements",
    constName: "SETTLEMENT_STREAM",
    owner: "src/capabilities/navigation-settlement.ts",
    writers: [W("src/capabilities/navigation-settlement.ts", "appendSettlement")],
    readers: [W("src/capabilities/navigation-settlement.ts", "readSettlements")],
  },
  {
    collection: "horizon-navigation-intent-suspension",
    constName: "SUSPENSION_COLLECTION",
    owner: "src/capabilities/contract-upgrade.ts",
    writers: [W("src/capabilities/contract-upgrade.ts", "activateContract")],
    readers: [W("src/capabilities/contract-upgrade.ts", "readSuspensions")],
  },
  {
    collection: "horizon-panels",
    constName: "PANELS_COLLECTION",
    owner: "src/capabilities/panel-records.ts",
    writers: [W("src/capabilities/panel-records.ts", "boardWrites")],
    readers: [W("src/capabilities/panel-records.ts", "loadBoard")],
  },
  {
    collection: "horizon-desk-board",
    constName: "BOARD_COLLECTION",
    owner: "src/capabilities/panel-records.ts",
    writers: [W("src/capabilities/panel-records.ts", "boardWrites")],
    readers: [W("src/capabilities/panel-records.ts", "loadBoard")],
  },
  {
    collection: "horizon-panel-answers",
    constName: "PANEL_ANSWERS_COLLECTION",
    owner: "src/capabilities/panel-answers.ts",
    writers: [W("src/capabilities/panel-answers.ts", "recordAnswer")],
    readers: [W("src/capabilities/panel-answers.ts", "listAnswers")],
  },
  {
    // No direct `collection: AGREED_COLLECTION` write exists: the operator-scope migration
    // copies these rows under their scoped ids through its generic collection loop.
    collection: "horizon-agreed-answers",
    constName: "AGREED_COLLECTION",
    owner: "src/capabilities/panel-answers.ts",
    writers: [W("src/capabilities/desk-migrations.ts", "migrateOperatorScope")],
    readers: [W("src/capabilities/panel-answers.ts", "agreedFingerprintOf")],
    writePattern: /collection: rec\.collection/,
  },
  {
    collection: "horizon-conversation",
    constName: "CONVERSATION_COLLECTION",
    owner: "src/capabilities/conversation.ts",
    writers: [W("src/capabilities/conversation.ts", "appendRow")],
    readers: [W("src/capabilities/conversation.ts", "listConversation")],
  },
  {
    collection: "horizon-decisions",
    constName: "DECISION_COLLECTION",
    owner: "src/capabilities/decisions.ts",
    writers: [W("src/capabilities/decisions.ts", "recordDecision")],
    readers: [W("src/capabilities/decisions.ts", "decisionsFor")],
  },
  {
    collection: "horizon-holds",
    constName: "HOLD_COLLECTION",
    owner: "src/capabilities/decisions.ts",
    writers: [W("src/capabilities/decisions.ts", "putHold")],
    readers: [W("src/capabilities/decisions.ts", "activeHolds")],
  },
  {
    collection: "horizon-lessons",
    constName: "LESSONS_COLLECTION",
    owner: "src/capabilities/lessons.ts",
    writers: [W("src/capabilities/lessons.ts", "proposeLesson")],
    readers: [W("src/capabilities/lessons.ts", "listLessons")],
  },
  {
    collection: "horizon-labels",
    constName: "LABEL_COLLECTION",
    owner: "src/capabilities/labels.ts",
    writers: [W("src/capabilities/labels.ts", "putLabel")],
    readers: [W("src/capabilities/labels.ts", "listLabels")],
  },
];

const hasWriteSite = (entry: KindEntry): boolean => {
  if (entry.writePattern !== undefined) {
    return entry.writers.some(({ file }) => entry.writePattern!.test(srcText.get(file) ?? ""));
  }
  const ownerText = srcText.get(entry.owner) ?? "";
  return new RegExp(`(?:collection|streamId):\\s*${entry.constName}\\b`).test(ownerText);
};

const hasReadSite = (entry: KindEntry): boolean => {
  const readerFiles = new Set(entry.readers.map((r) => r.file));
  readerFiles.add(entry.owner);
  const pattern = new RegExp(`(?:listRecords|getRecord|readStream)\\(\\s*${entry.constName}\\b`);
  return [...readerFiles].some((file) => pattern.test(srcText.get(file) ?? ""));
};

describe("#227 AC5 record-kind coverage", () => {
  test("the inventory covers every in-scope collection/kind from the exploration table", () => {
    expect(INVENTORY).toHaveLength(24);
    expect(INVENTORY.map((e) => e.collection)).toEqual([
      "horizon-cases",
      "horizon-onboarding",
      "horizon-ui-state",
      "horizon-notes",
      "horizon-note-revisions",
      "horizon-note-placements",
      "horizon-tags",
      "horizon.navigation-intents",
      "horizon.navigation-intent-attempts",
      "horizon.navigation-intent-index",
      "horizon.navigation-intent-audit",
      "horizon-navigation-intent-pending",
      "horizon.navigation-intent-settlement",
      "horizon.navigation-intent-settlements",
      "horizon-navigation-intent-suspension",
      "horizon-panels",
      "horizon-desk-board",
      "horizon-panel-answers",
      "horizon-agreed-answers",
      "horizon-conversation",
      "horizon-decisions",
      "horizon-holds",
      "horizon-lessons",
      "horizon-labels",
    ]);
  });

  test("every kind but horizon-cases has a live writer and a reader; horizon-cases is reader-only", () => {
    for (const entry of INVENTORY) {
      const ownerText = srcText.get(entry.owner) ?? "";
      expect(ownerText, `${entry.collection}: constant definition in ${entry.owner}`).toContain(`${entry.constName} = "${entry.collection}"`);
      for (const { file, symbol } of entry.readers) expect(symbolDefined(file, symbol), `${entry.collection}: reader ${symbol} in ${file}`).toBe(true);
      expect(hasReadSite(entry), `${entry.collection}: read site`).toBe(true);
      if (entry.collection === "horizon-cases") {
        expect(entry.writers).toEqual([]);
        continue;
      }
      expect(entry.writers.length, `${entry.collection}: at least one writer`).toBeGreaterThan(0);
      for (const { file, symbol } of entry.writers) expect(symbolDefined(file, symbol), `${entry.collection}: writer ${symbol} in ${file}`).toBe(true);
      expect(hasWriteSite(entry), `${entry.collection}: write site`).toBe(true);
    }
  });

  test("no production code writes horizon-cases, and no production file imports the retired local writer", () => {
    const workspaceRecords = read("src/capabilities/workspace-records.ts");
    // The legacy reader surface stays: type, collection, purpose check and latestCase.
    expect(workspaceRecords).toContain("CASE_COLLECTION");
    expect(workspaceRecords).toContain("OpenCase");
    expect(symbolDefined("src/capabilities/workspace-records.ts", "checkPurpose")).toBe(true);
    expect(symbolDefined("src/capabilities/workspace-records.ts", "latestCase")).toBe(true);
    expect(/\bfunction openCase\b/.test(workspaceRecords)).toBe(false);

    const writePattern = new RegExp(`collection:\\s*${"CASE"}_COLLECTION\\b`);
    const importPattern = /import[^;]*\{[^}]*\bopenCase\b[^}]*\}\s*from\s*["'][^"']*workspace-records["']/s;
    for (const [rel, text] of srcText) {
      expect(writePattern.test(text), `${rel}: no horizon-cases write`).toBe(false);
      expect(importPattern.test(text), `${rel}: no workspace-records openCase import`).toBe(false);
    }
  });

  test("the test-only legacy seeder is the sole horizon-cases writer in tests", () => {
    const helperRel = "test/support/legacy-case.ts";
    const writePattern = new RegExp(`collection:\\s*${"CASE"}_COLLECTION\\b`);
    expect(writePattern.test(read(helperRel))).toBe(true);
    const importPattern = /import[^;]*\{[^}]*\bopenCase\b[^}]*\}\s*from\s*["'][^"']*workspace-records["']/s;
    for (const path of walk(join(ROOT, "test"))) {
      const rel = relative(ROOT, path);
      if (rel === helperRel) continue;
      const text = readFileSync(path, "utf8");
      expect(importPattern.test(text), `${rel}: no workspace-records openCase import`).toBe(false);
      expect(writePattern.test(text), `${rel}: no direct horizon-cases write outside the test seeder`).toBe(false);
    }
  });

  test("legacy cases are labelled as read-only legacy in the model, the desk list builder, and all three renders", () => {
    const model = read("src/ui/desk/model.ts");
    expect(model).toContain("legacy?: boolean");
    expect(model).toContain('source === "horizon"');
    const app = read("src/app.ts");
    expect(app).toContain('source: "horizon"');
    expect(app).toContain("legacy: true");
    // OR5: the status fallback is unchanged — keeper-open wins, legacy only otherwise.
    expect(app).toContain("keeperOpen ? { case_ref: keeperOpen.case_ref");
    for (const rel of ["src/ui/desk/Nav.tsx", "src/ui/desk/views/Explore.tsx", "src/ui/desk/Inspector.tsx"]) {
      const text = read(rel);
      expect(text, `${rel}: data-legacy marker`).toContain("data-legacy");
      expect(text, `${rel}: legacy predicate`).toContain("isLegacyCase");
    }
  });

  test("the .sea CaseRecord is a semantic declaration with a schema reader, not a store collection", () => {
    expect(read(".sea/interaction/interaction-model.sea")).toContain('entity "CaseRecord"');
    expect(read("contracts/identity/v1/records.json")).toContain("case_ref");
    expect(INVENTORY.map((e) => e.collection)).not.toContain("CaseRecord");
  });
});
