/**
 * Materialize the seed templates into a cell's `templates/` directory: the one copy path both the seed port
 * (`scripts/seed.ts`) and ignite (`scripts/ignite.ts`) use, so a fresh cell always has a non-empty
 * `case_entry_options` catalog and the two install paths cannot drift (#224 R5). A file whose bytes already
 * match is left alone; a differing file is replaced (the seed port's semantics). Returns the names written.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { TEMPLATES } from "./data.ts";

const source = join(dirname(import.meta.path), "templates");
const file = (name: string): string => `${name}.yaml`;

export function installSeedTemplates(cell: string): string[] {
  const dir = join(cell, "templates");
  mkdirSync(dir, { recursive: true });
  const written: string[] = [];
  for (const t of TEMPLATES) {
    const from = join(source, file(t));
    const to = join(dir, file(t));
    if (existsSync(to) && readFileSync(to, "utf8") === readFileSync(from, "utf8")) continue;
    copyFileSync(from, to);
    written.push(t);
  }
  return written;
}

/** The seed template names present in a cell's `templates/` directory. */
export function seedTemplatesPresent(cell: string): string[] {
  const dir = join(cell, "templates");
  return TEMPLATES.filter((t) => existsSync(join(dir, file(t))));
}
