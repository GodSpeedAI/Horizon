import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chainFaults, stageDigest, workDigest, type SharedChain } from "../src/domain/workChain.ts";

// CEP's own cases (schemas/fixtures/godspeed): what it takes and refuses, Horizon takes and refuses.
const cases = (kind: "valid" | "invalid"): [string, SharedChain][] => {
  const folder = join(import.meta.dir, "fixtures/work-chain", kind);
  return readdirSync(folder).map((name) => [name, (JSON.parse(readFileSync(join(folder, name), "utf8")) as { extensions: Record<string, SharedChain> }).extensions["godspeed.work_chain"]!]);
};

test.each(cases("valid"))("shown as it is: %s", (_, chain) => { expect(chainFaults(chain)).toEqual([]); });
test.each(cases("invalid"))("not shown as it is: %s", (_, chain) => { expect(chainFaults(chain)).not.toEqual([]); });

// The checker reads what came over the wire, so a reference has to be one. The fingerprint is made to fit, so only that is wrong.
test.each([[{}], [{ ref: "" }], [{ ref: "  " }], [null], ["run:1"]])("a reference that names nothing is none: %p", (bad) => {
  const chain = structuredClone(cases("valid")[0]![1]) as unknown as { work_ref: string; stages: Record<string, unknown>[] };
  let above = workDigest(chain.work_ref);
  chain.stages[0]!.refs = [bad];
  for (const stage of chain.stages) { const { digest: _, ...rest } = stage; stage.digest = stageDigest(above, rest as never); above = stage.digest as string; }
  expect(chainFaults(chain as unknown as SharedChain)).toEqual(["One of its references names no record."]);
});
