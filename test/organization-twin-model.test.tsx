/** @jsxImportSource react */
/** TWIN-1: one checked .sea model holds every kind of organizational fact, and the running desk reads each of them. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { domainforgeCompiler, resolveDomainforgeBin } from "../src/adapters/domainforge-cli.ts";
import { Declared } from "../src/ui/desk/organization/Declared.tsx";

const BIN = resolveDomainforgeBin();
const hasInstitution = Bun.spawnSync([BIN, "project", "--help"]).stdout.toString().includes("institution");
const SEA = readFileSync(join(import.meta.dir, "fixtures/twin-reference.sea"), "utf8");

describe.skipIf(!hasInstitution)("TWIN-1: the reference model", () => {
  test("every listed kind is compiled from the one text and shown by the desk", async () => {
    const compiled = await domainforgeCompiler(BIN).compile(SEA, "twin-reference");
    if (compiled.state !== "compiled") throw new Error(JSON.stringify(compiled));
    const i = compiled.institution, shown = renderToStaticMarkup(<Declared institution={i} />);
    const kinds: Record<string, readonly unknown[] | undefined> = {
      actors: i.actors, relations: i.relations, roles: i.roles, teams: i.units, duties: i.duties, commitments: i.commitments, authority: i.policies,
      resources: i.resources, capacities: i.capacities, dependencies: i.interactions.filter((s) => s.after.length > 0), processes: i.interactions, "evidence rules": i.evidence_rules,
    };
    for (const [kind, entries] of Object.entries(kinds)) {
      expect({ kind, any: (entries?.length ?? 0) > 0 }).toEqual({ kind, any: true });
      expect(shown).toContain(`data-kind="${kind}"`);
    }
    for (const word of ["ada", "Piece Review", "Clerk", "Floor", "keep orders moving", "ship by friday", "does not make the piece", "Piece", "one press", "Order received", "Piece made"]) expect(shown.toLowerCase()).toContain(word.toLowerCase());
  });
  test("an invalid model is refused", async () => {
    expect((await domainforgeCompiler(BIN).compile('@namespace "broken"\nentity "Broken" {\n not valid !!\n', "broken")).state).toBe("refused");
  });
});
