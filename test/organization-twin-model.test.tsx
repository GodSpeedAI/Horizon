/** @jsxImportSource react */
/** TWIN-1: one checked .sea model holds every kind of organizational fact, and the running desk reads each of them. */
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { domainforgeCompiler, resolveDomainforgeBin } from "../src/adapters/domainforge-cli.ts";
import { Declared } from "../src/ui/desk/organization/Declared.tsx";

const BIN = resolveDomainforgeBin();
const hasInstitution = Bun.spawnSync([BIN, "project", "--help"]).stdout.toString().includes("institution");
// Kept here, not as a .sea file: the repository's only .sea authority is .sea/interaction.
const SEA = `@namespace "twin-reference"
@version "1.0.0"
@owner "test"

entity "Front"
entity "Floor"
entity "Actor"
entity "StandingDuty"
entity "ResourceCapacity"
entity "Commitment"

role "Clerk"
role "Worker"
role_binding "Clerk" for "Front"
role_binding "Worker" for "Floor"

resource "Order"
resource "Piece"

instance ada of "Actor" {
  role: "Clerk"
}
instance keep_orders_moving of "StandingDuty" {
  owner: "Clerk"
}
instance one_press of "ResourceCapacity" {
  resource: "Piece",
  amount: 1
}
instance ship_by_friday of "Commitment" {
  owner: "Worker",
  interaction: "make"
}

flow "Order"
    @interaction "receive"
    @performed_by "Clerk"
    @kind "intake"
    @evidence "Order received"
    @basis "declared"
    @source ["DOC#1"]
    from "Front" to "Floor"
    quantity 1

flow "Piece"
    @interaction "make"
    @performed_by "Worker"
    @kind "work"
    @after "receive"
    @within "60"
    @evidence "Piece made"
    @basis "declared"
    @source ["DOC#1"]
    from "Floor" to "Front"
    quantity 1

Relation "PieceReview"
    subject: "Clerk"
    predicate: "checked_by"
    object: "Worker"
    via: flow "Piece"

Policy separate_duties per Constraint Obligation priority 1
    @rationale "Who receives an order does not make the piece"
as:
    true
`;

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
