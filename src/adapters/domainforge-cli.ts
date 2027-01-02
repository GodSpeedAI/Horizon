/**
 * DomainForge as the one judge of an organization's model: it validates the `.sea` text, gives the world its identity
 * and projects the institution. Horizon never decides any of these itself.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { EventMap, Institution } from "../domain/organization/manifest.ts";
import { runChild } from "./run-child.ts";

export type Compiled =
  | { readonly state: "compiled"; readonly institution: Institution; readonly event_map: EventMap }
  | { readonly state: "refused"; readonly messages: readonly string[] }
  | { readonly state: "unavailable"; readonly message: string };
export interface OrganizationCompiler { readonly compile: (sea: string, worldName: string) => Promise<Compiled> }

const MISSING = "DomainForge is not installed here, or is too old to read organizations (0.25.1 or later is needed). Nothing was checked.";
const SLOW = "DomainForge took too long. Nothing was checked.";

/** Shared DomainForge CLI resolution used by both runtime compilation and tests. */
export function resolveDomainforgeBin(env: NodeJS.ProcessEnv = process.env): string {
  const chosen = env.HORIZON_DOMAINFORGE_BIN?.trim() || env.DOMAINFORGE_BIN?.trim() || "domainforge";
  return chosen.includes("/") || chosen.includes("\\") ? resolve(chosen) : chosen;
}

/** The name a model is read under. It is part of what the model's digest is made of, so Workbench has to be told it. */
export const MODEL_FILE = "organization.sea";

export function domainforgeCompiler(binary = resolveDomainforgeBin(), timeoutMs = 30_000): OrganizationCompiler {
  return {
    compile: async (sea, worldName) => {
      const dir = await mkdtemp(join(tmpdir(), "horizon-organization-"));
      try {
        const model = join(dir, MODEL_FILE), out = join(dir, "out"), limits = { cwd: dir, env: { PATH: process.env.PATH, HOME: dir }, timeoutMs, maxBytes: 4_000_000 };
        await writeFile(model, sea);
        const checked = await runChild([binary, "validate", model], limits);
        if (checked.timedOut) return { state: "unavailable", message: SLOW };
        if (checked.code !== 0) return { state: "refused", messages: lines(`${checked.stdout}\n${checked.stderr}`, dir) };
        const made = await runChild([binary, "project", "--format", "institution", "--world-name", worldName, model, out], limits);
        if (made.timedOut) return { state: "unavailable", message: SLOW };
        if (made.code !== 0) return /invalid value 'institution'/.test(made.stderr) ? { state: "unavailable", message: MISSING } : { state: "refused", messages: lines(made.stderr, dir) };
        const read = async (name: string): Promise<unknown> => JSON.parse(await readFile(join(out, name), "utf8"));
        const institution = (await read("institution.json")) as Institution, event_map = (await read("event-map.json")) as EventMap;
        if (institution.schema_version !== "domainforge-institution/v1" || event_map.world_ref !== institution.world_ref) return { state: "refused", messages: ["DomainForge answered in a form this desk does not know."] };
        return { state: "compiled", institution, event_map };
      } catch (error) {
        if ((error as { code?: string }).code === "ENOENT") return { state: "unavailable", message: MISSING };
        throw error;
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}
const lines = (text: string, dir: string): string[] => text.replaceAll(dir, "").split("\n").map((l) => l.replace(/^\s*-?\s*(\[ERROR\]|Error:)\s*/, "").trim()).filter((l) => l && !/^Validation (failed|errors)/.test(l)).slice(0, 20);
