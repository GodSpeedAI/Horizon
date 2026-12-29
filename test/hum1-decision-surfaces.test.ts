import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { NEEDS, needKind, type NeedKind } from "../src/ui/desk/organization/needs.ts";

const ROOT = join(import.meta.dir, "..");

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listFiles(full));
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

describe("HUM-1: Needs You is the single decision surface across Horizon", () => {
  test("all eight M1 section 9 kinds map deterministically through needKind()", () => {
    const mapped: Record<NeedKind, ReturnType<typeof needKind>> = {
      judgment: needKind({ kind: "step", choices: [{ id: "holds", label: "Holds", then: "Go on" }] }),
      blocked: needKind({ kind: "stopped", choices: [{ id: "again", label: "Try again", then: "Retry" }] }),
      exception: needKind({ kind: "paused", choices: [{ id: "resume", label: "Resume", then: "Go on" }] }),
      permission: needKind({ kind: "paused", choices: [{ id: "more", label: "Allow more", then: "Go on" }] }),
      clash: needKind({ kind: "conflict", choices: [{ id: "first", label: "First", then: "Order" }] }),
      change: needKind({ kind: "change", change: "duty.revise", choices: [{ id: "approve", label: "Approve", then: "Apply" }] }),
      found: needKind({ kind: "change", change: "capability.need", choices: [{ id: "approve", label: "Look", then: "Open" }] }),
      risk: needKind({ kind: "ended", choices: [{ id: "close", label: "Close", then: "End" }] }),
    };
    expect(Object.keys(NEEDS).sort()).toEqual(["blocked", "change", "clash", "exception", "found", "judgment", "permission", "risk"]);
    for (const [expected, actual] of Object.entries(mapped)) {
      expect(actual).toBe(expected as NeedKind);
    }
    // Additional paths that converge into permission and clash.
    expect(needKind({ kind: "authority", choices: [{ id: "approve", label: "Approve", then: "Run" }] })).toBe("permission");
    expect(needKind({ kind: "paused", choices: [{ id: "renew", label: "Renew", then: "Go on" }] })).toBe("permission");
    expect(needKind({ kind: "resource", choices: [{ id: "first", label: "First", then: "Order" }] })).toBe("clash");
    expect(needKind({ kind: "resource", choices: [{ id: "raise", label: "Raise", then: "More" }] })).toBe("permission");
  });

  test("every organization decision surface reads from institution.attention -> needsShown with no independent list", () => {
    const uiFiles = listFiles(join(ROOT, "src/ui/desk"));
    const capFiles = listFiles(join(ROOT, "src/capabilities"));

    // Only organization-work.ts calls institution.attention directly on the server side.
    const attentionCallers = capFiles
      .filter((f) => readFileSync(f, "utf8").includes('"institution.attention"'))
      .map((f) => f.slice(ROOT.length + 1));
    expect(attentionCallers).toEqual(["src/capabilities/organization-work.ts"]);

    // organization-overview.ts reuses matters/institution.attention rather than maintaining a separate list.
    const overviewSrc = readFileSync(join(ROOT, "src/capabilities/organization-overview.ts"), "utf8");
    expect(overviewSrc).toContain("attention.items");
    expect(overviewSrc).not.toMatch(/createTable|INSERT INTO .*decision|decisionList\s*=/);

    // Discover decision-card consumers independently of needsShown() so an unfiltered component using cards.map() or <DecisionCard> fails immediately.
    const discoveredConsumers = uiFiles
      .filter((f) => {
        const src = readFileSync(f, "utf8");
        return /<DecisionCard\b|\bcards\.map\s*\(|\bdecide\.cards\b/.test(src);
      })
      .map((f) => f.slice(ROOT.length + 1))
      .sort();
    // Each consumer must either route through needsShown() or be an explicitly allowed non-rendering/held-filtered caller.
    const nonNeedsShownAllowlist = new Set([
      "src/ui/desk/Desk.tsx",           // find() by id and .filter(c => c.held === null) summary for prompt context
      "src/ui/desk/Inspector.tsx",      // passes raw steps array into ConnectionDetails for linkage lookup
      "src/ui/desk/agent-view.ts",      // agent summary explicitly filters held === null && kind !== "organization"
      "src/ui/desk/attention.ts",       // notification id tracking and single-card find()
      "src/ui/desk/decide-build.ts",    // card builder that constructs DecisionCardData before filtering
    ]);
    const unfiltered = discoveredConsumers.filter((rel) => {
      if (nonNeedsShownAllowlist.has(rel)) return false;
      const src = readFileSync(join(ROOT, rel), "utf8");
      return !src.includes("needsShown(");
    });
    expect(unfiltered).toEqual([]);
    expect(
      discoveredConsumers.filter((rel) => readFileSync(join(ROOT, rel), "utf8").includes("needsShown(")),
    ).toEqual([
      "src/ui/desk/Composer.tsx",
      "src/ui/desk/client/main.tsx",
      "src/ui/desk/model.ts",
      "src/ui/desk/views/Decide.tsx",
    ]);

    // No UI view maintains its own standalone pending-decisions / attention array state.
    const offenders: string[] = [];
    for (const f of uiFiles) {
      const rel = f.slice(ROOT.length + 1);
      if (rel === "src/ui/desk/views/Decide.tsx" || rel === "src/ui/desk/organization/needs.ts") continue;
      const src = readFileSync(f, "utf8");
      if (/useState<[^>]*AttentionItem|useState<[^>]*DecisionCard|fetch\([^)]*institution\.attention/.test(src)) {
        offenders.push(rel);
      }
    }
    expect(offenders).toEqual([]);
  });

  test("needsShown() excludes held cards and cards excluded by the active filter", async () => {
    const { needsShown } = await import("../src/ui/desk/organization/needs.ts");
    const makeCard = (id: string, held: string | null, need: NeedKind, title = id, institution = "Team A") => ({
      id,
      title,
      held,
      organization: { need, joined: id, institution, happened: "happened" },
    });
    const cards = [
      makeCard("visible-judgment", null, "judgment", "Approve invoice", "Finance"),
      makeCard("held-judgment", "waiting", "judgment", "Held invoice", "Finance"),
      makeCard("visible-blocked", null, "blocked", "Blocked duty", "Ops"),
    ];
    expect(needsShown(cards).map((g) => g.lead.id)).toEqual(["visible-judgment", "visible-blocked"]);
    expect(needsShown(cards, { needFind: "", needOnly: "blocked" }).map((g) => g.lead.id)).toEqual(["visible-blocked"]);
    expect(needsShown(cards, { needFind: "finance", needOnly: null }).map((g) => g.lead.id)).toEqual(["visible-judgment"]);
  });
});
