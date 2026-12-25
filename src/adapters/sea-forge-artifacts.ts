/** SEA-Forge's artifact ledger: read as Horizon's service, changed on behalf of the operator. SEA-Forge's policy decides. */
import type { CaseKeeper } from "./sea-forge-case.ts";
import { seaForgeCall } from "./sea-forge-wire.ts";

export function artifactCell(keeper: Pick<CaseKeeper, "socketPath" | "service" | "operator">): (request: Record<string, unknown>, write: boolean) => Promise<Record<string, unknown>> {
  // A stage change runs its gate's evaluators before it answers, so a change waits longer than a read.
  return (request, write) => seaForgeCall(keeper.socketPath, { ...request, actor: keeper.service, ...(write ? { on_behalf_of: keeper.operator } : {}) }, write ? 120_000 : 10_000);
}
