import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chainFaults, type SharedChain } from "../src/domain/workChain.ts";

// CEP's own cases (schemas/fixtures/godspeed): what it takes and refuses, Horizon takes and refuses.
const cases = (kind: "valid" | "invalid"): [string, SharedChain][] => {
  const folder = join(import.meta.dir, "fixtures/work-chain", kind);
  return readdirSync(folder).map((name) => [name, (JSON.parse(readFileSync(join(folder, name), "utf8")) as { extensions: Record<string, SharedChain> }).extensions["godspeed.work_chain"]!]);
};

test.each(cases("valid"))("shown as it is: %s", (_, chain) => { expect(chainFaults(chain)).toEqual([]); });
test.each(cases("invalid"))("not shown as it is: %s", (_, chain) => { expect(chainFaults(chain)).not.toEqual([]); });
