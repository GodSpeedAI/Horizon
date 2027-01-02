/**
 * Horizon and the SEA-Forge it is released with have to give Horizon's world the same name. The name holds the version of the
 * DomainForge that made it, so two different ones never agree, and SEA-Forge then refuses every decision (Horizon 0.10.0).
 */
import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { GovernedOperation } from "@godspeedai/cognate-runtime-bun";
import { closeDesks, seaForgeDesk } from "./support/sea-forge-desk.ts";

const BIN = process.env.SEA_FORGE_SERVER_BIN;
afterAll(closeDesks);

test.skipIf(!BIN)("the released SEA-Forge decides about Horizon's world, and the answer is verified", async () => {
  const d = await seaForgeDesk(BIN!, "  - { name: capabilities, verdict: allow, actor_role: service, operation_kind: cognate_capability, resources: [\"horizon.yes\"] }\n");
  const ask = (id: string) => d.client.decide({ kind: "capability", request: { operation: "invoke", actor: { id: "sam" }, tenant: "t", scopeId: "s", capability: { id }, providerId: "horizon", correlationId: "c" } } as unknown as GovernedOperation, d.world);
  expect(await ask("horizon.yes")).toMatchObject({ disposition: "allow", decisionVerified: true });
  expect(await ask("horizon.no")).toMatchObject({ disposition: "deny" });
}, 60_000);

test("the guides install the SEA-Forge that CI tests with", () => {
  const version = readFileSync(".github/workflows/ci.yml", "utf8").match(/SEA_FORGE_VERSION: "([\d.]+)"/)?.[1];
  expect(version).toBeDefined();
  for (const guide of ["docs/IGNITION.md", "docs/gateway-runbook.md"]) {
    const named = [...readFileSync(guide, "utf8").matchAll(/(?:sea-forge-|sea-forge |download v|installed server is |SEA-Forge server |[Ii]nstall (?:SEA-Forge )?v?)(\d+\.\d+\.\d+)/g)].map((m) => m[1]);
    expect({ guide, named: [...new Set(named)] }).toEqual({ guide, named: [version!] });
  }
});

test.skipIf(!BIN)("the gateway guide names the checksum of the released server", () => {
  const sum = createHash("sha256").update(readFileSync(BIN!)).digest("hex"), guide = readFileSync("docs/gateway-runbook.md", "utf8");
  expect([guide.match(/SEA-Forge sha256 \| `([0-9a-f]{64})`/)?.[1], guide.match(/^ *--sha256 ([0-9a-f]{64})/m)?.[1]]).toEqual([sum, sum]);
});
