/**
 * Recorded browser runs of one plan task: `check-run-evidence.ts <evidence dir> <run> [<run> ...]`.
 * Both records, the builder's and the independent one, must hold every run, each passed on a clean checkout, unchanged since.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const [root, ...runs] = process.argv.slice(2);
if (root === undefined || runs.length === 0) throw new Error("usage: check-run-evidence.ts <evidence dir> <run> [<run> ...]");

export function problems(folder: string, wanted: readonly string[]): string[] {
  const found: string[] = [];
  const manifest = join(folder, "MANIFEST.sha256");
  if (!existsSync(manifest)) return [`${folder}: no MANIFEST.sha256`];
  const listed = new Map(readFileSync(manifest, "utf8").split("\n").filter(Boolean).map((line) => [line.slice(66), line.slice(0, 64)]));
  for (const name of readdirSync(folder).filter((one) => one !== "MANIFEST.sha256" && !one.endsWith(".md"))) if (!listed.has(name)) found.push(`${folder}/${name}: not in the manifest`);
  for (const [name, digest] of listed) {
    if (!existsSync(join(folder, name))) found.push(`${folder}/${name}: missing`);
    else if (createHash("sha256").update(readFileSync(join(folder, name))).digest("hex") !== digest) found.push(`${folder}/${name}: changed since it was recorded`);
  }
  for (const run of wanted) {
    if (!listed.has(`${run}.json`) || !existsSync(join(folder, `${run}.json`))) {
      found.push(`${folder}: no run ${run}`);
      continue;
    }
    const record = JSON.parse(readFileSync(join(folder, `${run}.json`), "utf8")) as { run?: string; passed?: boolean; clean?: boolean; checks?: { ok: boolean }[] };
    if (record.run !== run) found.push(`${folder}/${run}.json: is a record of another run`);
    if (record.passed !== true || record.checks?.some((one) => !one.ok) === true) found.push(`${folder}/${run}.json: did not pass`);
    if (record.clean !== true) found.push(`${folder}/${run}.json: not from a clean checkout`);
  }
  return found;
}

const all = ["builder", "confirmation"].flatMap((who) => problems(join(root, who), runs));
for (const one of all) console.error(one);
if (all.length === 0) console.log(`run evidence: ok — ${runs.length} runs, recorded twice, in ${root}`);
process.exit(all.length === 0 ? 0 : 1);
