// Design-system continuity, unconditional axe-core, and preregistered benchmark contract checks (UX-10, UX-11, UX-16).
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..");
const FRAMEWORK_PKG = "(@mui|antd|@chakra-ui|tailwindcss|bootstrap|styled-components)";
const COMPETING_FRAMEWORKS = new RegExp(
  `(?:from\\s+|import\\s+|@import\\s+(?:url\\()?\\s*|require\\(\\s*)["']${FRAMEWORK_PKG}(?:\\/|["'])`,
);
const PARALLEL_THEME_ROOT = /\[data-theme\s*=/;
const sha256 = (p: string): string => `sha256:${createHash("sha256").update(readFileSync(p)).digest("hex")}`;

function walk(dir: string, exts: readonly string[]): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walk(full, exts));
    else if (exts.some((e) => name.endsWith(e))) out.push(full);
  }
  return out;
}

function checkContinuity(files: { path: string; content: string }[]): string[] {
  const problems: string[] = [];
  for (const f of files) {
    if (COMPETING_FRAMEWORKS.test(f.content)) {
      problems.push(`${f.path}: imports competing UI/CSS framework`);
    }
    if (f.path.endsWith(".css") && f.path !== "src/ui/desk/desk.css" && PARALLEL_THEME_ROOT.test(f.content)) {
      problems.push(`${f.path}: defines parallel [data-theme=...] root outside src/ui/desk/desk.css`);
    }
  }
  return problems;
}

describe("design-system continuity and UX-10/11/16 contracts", () => {
  test("src/ui/desk reuses shared --cg-* tokens without a second design system", () => {
    const files = walk(join(ROOT, "src/ui/desk"), [".css", ".ts", ".tsx"]).map((full) => ({
      path: relative(ROOT, full).replace(/\\/g, "/"),
      content: readFileSync(full, "utf8"),
    }));
    expect(files.length).toBeGreaterThan(10);
    expect(checkContinuity(files)).toEqual([]);

    const orgCss = readFileSync(join(ROOT, "src/ui/desk/organization/organization.css"), "utf8");
    const tokenRefs = orgCss.match(/var\(--cg-[a-z0-9-]+\)/g) ?? [];
    expect(tokenRefs.length).toBeGreaterThan(20);
  });

  test("planted parallel theme root and competing JS/CSS import forms fail continuity check", () => {
    const problems = checkContinuity([
      { path: "src/ui/desk/organization/rogue.css", content: '[data-theme="dark"] { --alt: #000; }' },
      { path: "src/ui/desk/views/Rogue.tsx", content: 'import { Card } from "antd";' },
      { path: "src/ui/desk/tw.css", content: '@import "tailwindcss";' },
      { path: "src/ui/desk/bs.css", content: '@import url("bootstrap/dist/css/bootstrap.css");' },
      { path: "src/ui/desk/RogueSideEffect.ts", content: 'import "bootstrap/dist/css/bootstrap.css";' },
      { path: "src/ui/desk/RogueReq.ts", content: 'const styled = require("styled-components");' },
    ]);
    expect(problems).toEqual([
      "src/ui/desk/organization/rogue.css: defines parallel [data-theme=...] root outside src/ui/desk/desk.css",
      "src/ui/desk/views/Rogue.tsx: imports competing UI/CSS framework",
      "src/ui/desk/tw.css: imports competing UI/CSS framework",
      "src/ui/desk/bs.css: imports competing UI/CSS framework",
      "src/ui/desk/RogueSideEffect.ts: imports competing UI/CSS framework",
      "src/ui/desk/RogueReq.ts: imports competing UI/CSS framework",
    ]);
  });

  test("accessible.ts runs axe-core and checks reduced motion; scale test enforces strict limits", () => {
    const helper = readFileSync(join(ROOT, "test/support/accessible.ts"), "utf8");
    expect(helper).toContain("axe-core/axe.min.js");
    expect(helper).toContain("export async function assertReducedMotion");
    expect(helper).toContain("::before");
    expect(helper).not.toMatch(/if\s*\(\s*!process\.env\.AXE_CORE\s*\)\s*return/);

    const scaleTest = readFileSync(join(ROOT, "test/organization-scale-e2e.test.ts"), "utf8");
    expect(scaleTest).not.toContain("const ROOM = 2.5");
    expect(scaleTest).toContain("assertReducedMotion(page, within)");
    expect(scaleTest).toContain("expect(delayedCount).toBeGreaterThanOrEqual(1)");
  });

  test("preregistration digests match immutable LIMITS.json and before/walk.json (and after results stay within limits when present)", () => {
    const base = join(ROOT, "docs/design/organization-experience");
    const preregPath = join(base, "PREREGISTRATION.json");
    expect(existsSync(preregPath), "PREREGISTRATION.json must exist").toBe(true);
    const prereg = JSON.parse(readFileSync(preregPath, "utf8")) as {
      preregistered_at: string;
      limits_sha256: string;
      before_walk_sha256: string;
      workbench_commit: string;
    };
    expect(prereg.preregistered_at.length).toBeGreaterThan(10);
    expect(prereg.workbench_commit.length).toBeGreaterThanOrEqual(7);
    expect(sha256(join(base, "LIMITS.json"))).toBe(prereg.limits_sha256);
    expect(sha256(join(base, "before/walk.json"))).toBe(prereg.before_walk_sha256);

    const scalePath = join(base, "after/scale.json");
    if (existsSync(scalePath)) {
      const limits = JSON.parse(readFileSync(join(base, "LIMITS.json"), "utf8")) as {
        m2_section_30_items: Record<string, number>;
        regression_tolerance: { relative_pct: number; absolute_ms: number };
      };
      const scale = JSON.parse(readFileSync(scalePath, "utf8")) as {
        measured: Record<string, number>;
      };
      expect(scale.measured["typing in the search, p95"]).toBeLessThanOrEqual(limits.m2_section_30_items.typing_and_switching_p95_ms!);
      expect(scale.measured["typing in the ask, p95"]).toBeLessThanOrEqual(limits.m2_section_30_items.typing_and_switching_p95_ms!);
      expect(scale.measured["switching views, p95"]).toBeLessThanOrEqual(limits.m2_section_30_items.typing_and_switching_p95_ms!);
      expect(scale.measured["found among 3,000"]).toBeLessThanOrEqual(limits.m2_section_30_items.finding_one_team_among_3000_ms!);
      expect(scale.measured["overview, first time"]).toBeLessThanOrEqual(limits.m2_section_30_items.organization_overview_3_and_3000_teams_ms!);
      expect(scale.measured["overview, again"]).toBeLessThanOrEqual(limits.m2_section_30_items.organization_overview_3_and_3000_teams_ms!);
      expect(scale.measured["page memory, MB"]).toBeLessThan(limits.m2_section_30_items.page_memory_at_3000_teams_mb!);
      expect(scale.measured["organization requests in 8 s at rest"]).toBeLessThanOrEqual(limits.m2_section_30_items.organization_idle_requests_8s_max!);
      expect(scale.measured["total requests in 8 s at rest"]).toBeLessThanOrEqual(limits.m2_section_30_items.total_desk_idle_requests_8s_max!);

      const afterWalkPath = join(base, "after/walk.json");
      if (existsSync(afterWalkPath)) {
        const beforeWalk = JSON.parse(readFileSync(join(base, "before/walk.json"), "utf8")) as { times: Record<string, number[]> };
        const afterWalk = JSON.parse(readFileSync(afterWalkPath, "utf8")) as { times: Record<string, number> };
        const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
        const allowed = (beforeMs: number): number => Math.max(beforeMs * (1 + limits.regression_tolerance.relative_pct / 100), beforeMs + limits.regression_tolerance.absolute_ms);
        for (const [afterKey, beforeKey] of [
          ["switch to Needs you", "switch to Needs you"],
          ["switch to Organization", "switch to Organization"],
          ["open a team, at its work", "open a team"],
        ] as const) {
          const beforeMean = mean(beforeWalk.times[beforeKey]!);
          expect(afterWalk.times[afterKey], `${afterKey} vs ${beforeKey} mean ${beforeMean}ms`).toBeLessThanOrEqual(allowed(beforeMean));
        }
      }
    }
  });
});
