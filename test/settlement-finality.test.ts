import { describe, expect, test } from "bun:test";
import { interpretSettlement } from "@godspeedai/cognate-runtime-bun";

// Guards the settlement finality-consistency check that the published 0.11.0 runtime-bun lacked
// (GodSpeedAI/SEA-Forge#137): the response's top-level `final` must equal the packet's `final`.
const OP = "op-1";
const WORLD = "world:horizon";

function response(top: boolean, packet: boolean): Record<string, unknown> {
  return {
    ok: true,
    status: "settled",
    final: top,
    ledger_entry: "ledger-1",
    envelope: {
      envelope_kind: "settlement_packet",
      created_by: "sea-forge-authority",
      envelope_id: "env-1",
      cep_version: "1.0.0",
      envelope_version: "1.0",
      created_at: "2026-12-05T00:00:00Z",
      scope: { world_ref: WORLD },
      extensions: {
        "cep.profile": { profile_id: "godspeed.settlement_packet", profile_version: "1.0.0" },
        "godspeed.settlement_packet": { operation_id: OP, overall_status: "settled", final: packet },
      },
    },
  };
}

describe("interpretSettlement finality", () => {
  test("agreeing finality is accepted", () => {
    const r = response(true, true);
    expect(interpretSettlement(r, OP, WORLD)).toMatchObject({ ok: true, final: true });
  });
  test("a settled response whose top-level final disagrees with the packet's final is refused", () => {
    const r = response(true, false);
    expect(interpretSettlement(r, OP, WORLD)).toMatchObject({ ok: false, errorClass: "invalid_settlement" });
  });
});
