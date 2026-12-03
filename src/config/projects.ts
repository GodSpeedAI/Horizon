/**
 * The one local `default` Cell's attached Projects.
 *
 * A workstation runs one local Cell. Several Project working directories may be attached to it,
 * and exactly one is active at a time: switching Projects changes which working directory the
 * Cell's surface reads, and never starts a second daemon, socket or store. The registry is client
 * metadata only, like `environments.toml`: it names directories, so it is kept apart from Cell
 * policy and from `config/horizon.toml`.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

export class ProjectRegistryError extends Error {
  override readonly name = "ProjectRegistryError";
}

export interface ProjectEntry {
  readonly name: string;
  readonly path: string;
}

export interface ProjectsConfig {
  readonly active: string;
  readonly projects: readonly ProjectEntry[];
}

const PROJECT_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const TOP_LEVEL_KEYS = new Set(["active", "projects"]);
const ENTRY_KEYS = new Set(["name", "path"]);

function fail(message: string): never {
  throw new ProjectRegistryError(`PROJECTS: ${message}`);
}

/** Where the registry lives, unless `HORIZON_PROJECTS` names another path. */
export function defaultProjectsPath(env: Record<string, string | undefined> = process.env): string {
  const override = env.HORIZON_PROJECTS?.trim();
  if (override !== undefined && override !== "") return resolve(override);
  const configHome = env.XDG_CONFIG_HOME?.trim();
  const home = configHome === undefined || configHome === "" ? join(homedir(), ".config") : configHome;
  return join(home, "godspeed", "projects.toml");
}

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) fail(`${field} must be a table`);
  return value as Record<string, unknown>;
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) fail(`${field} must be a non-empty string`);
  return value.trim();
}

function projectDirectory(raw: string, field: string): string {
  if (!isAbsolute(raw)) fail(`${field} must be an absolute path (got ${raw})`);
  const full = resolve(raw);
  if (!existsSync(full)) fail(`${field} does not exist (${full})`);
  let stat;
  try {
    stat = statSync(full);
  } catch {
    fail(`${field} cannot be read (${full})`);
  }
  if (!stat.isDirectory()) fail(`${field} is not a directory (${full})`);
  return full;
}

function rejectDisallowedKeys(doc: Record<string, unknown>, allowed: ReadonlySet<string>, scope: string): void {
  for (const key of Object.keys(doc)) {
    if (!allowed.has(key)) {
      fail(`${scope}: field '${key}' is forbidden in projects.toml (it records attached Project directories only, never Cell policy)`);
    }
  }
}

/** Parse a `projects.toml` document. Throws `ProjectRegistryError` on anything ambiguous. */
export function projectsFromDocument(document: unknown): ProjectsConfig {
  const doc = asRecord(document, "projects.toml");
  rejectDisallowedKeys(doc, TOP_LEVEL_KEYS, "projects.toml");

  const projects: ProjectEntry[] = [];
  const seenNames = new Set<string>();
  const seenPaths = new Set<string>();

  if (doc.projects !== undefined) {
    const table = asRecord(doc.projects, "projects");
    for (const [key, raw] of Object.entries(table)) {
      const entry = asRecord(raw, `projects.${key}`);
      rejectDisallowedKeys(entry, ENTRY_KEYS, `projects.${key}`);
      const declared = entry.name === undefined ? key : asNonEmptyString(entry.name, `projects.${key}.name`);
      if (declared !== key) fail(`projects.${key}.name (${declared}) must match its table key (${key})`);
      if (!PROJECT_NAME.test(declared)) fail(`projects.${key}.name '${declared}' must match ${PROJECT_NAME}`);
      const path = projectDirectory(asNonEmptyString(entry.path, `projects.${key}.path`), `projects.${key}.path`);
      if (seenNames.has(declared)) fail(`duplicate Project '${declared}'`);
      if (seenPaths.has(path)) fail(`Project '${declared}' repeats the directory ${path}`);
      seenNames.add(declared);
      seenPaths.add(path);
      projects.push({ name: declared, path });
    }
  }

  if (projects.length === 0) fail("projects.toml must attach at least one Project");

  const active = doc.active === undefined ? projects[0]!.name : asNonEmptyString(doc.active, "active");
  if (!seenNames.has(active)) fail(`active Project '${active}' is not attached`);

  return { active, projects };
}

/** The registry for a workstation that has never attached a Project: this directory, named `default`. */
export function syntheticDefaultProjects(cwd: string = process.cwd()): ProjectsConfig {
  return { active: "default", projects: [{ name: "default", path: resolve(cwd) }] };
}

export function loadProjects(path: string = defaultProjectsPath()): ProjectsConfig {
  const full = resolve(path);
  if (!existsSync(full)) return syntheticDefaultProjects();
  let document: unknown;
  try {
    document = Bun.TOML.parse(readFileSync(full, "utf8"));
  } catch (error) {
    fail(`cannot parse ${full}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return projectsFromDocument(document);
}

export function serializeProjects(config: ProjectsConfig): string {
  const normalized = projectsFromDocument({
    active: config.active,
    projects: Object.fromEntries(config.projects.map((entry) => [entry.name, { path: entry.path }])),
  });
  const lines = [
    "# Project working directories attached to the one local default Cell (no Cell policy).",
    `active = ${JSON.stringify(normalized.active)}`,
  ];
  for (const entry of normalized.projects) {
    lines.push("");
    lines.push(`[projects.${entry.name}]`);
    lines.push(`path = ${JSON.stringify(entry.path)}`);
  }
  return `${lines.join("\n")}\n`;
}

export function saveProjects(path: string, config: ProjectsConfig): ProjectsConfig {
  const full = resolve(path);
  const content = serializeProjects(config);
  mkdirSync(dirname(full), { recursive: true, mode: 0o700 });
  const temp = `${full}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(temp, content, { encoding: "utf8", mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, full);
  return loadProjects(full);
}

export function currentProject(config: ProjectsConfig): ProjectEntry {
  const found = config.projects.find((entry) => entry.name === config.active);
  if (found === undefined) fail(`active Project '${config.active}' is missing`);
  return found;
}

/** The active Project's directory: what the Cell's surface reads. */
export function currentProjectRoot(path: string = defaultProjectsPath()): string {
  return currentProject(loadProjects(path)).path;
}

/**
 * A live resolver for the active Project root.
 *
 * `projects.toml` is written by another process (`scripts/environments.ts`), so the root is
 * re-resolved when the file changes. A switch therefore takes effect on the next read without
 * restarting the daemon, and never opens a second surface, store or socket.
 */
export function projectRootResolver(path: string = defaultProjectsPath()): () => string {
  const full = resolve(path);
  let cached: { signature: string; root: string } | null = null;
  return () => {
    let signature: string;
    try {
      const stat = statSync(full);
      signature = `${stat.mtimeMs}:${stat.size}`;
    } catch {
      // No registry on disk: this directory is the single attached Project.
      return resolve(process.cwd());
    }
    if (cached !== null && cached.signature === signature) return cached.root;
    const root = currentProjectRoot(full);
    cached = { signature, root };
    return root;
  };
}

export function attachProject(
  path: string,
  name: string,
  directory: string,
  options: { readonly activate?: boolean } = {},
): ProjectsConfig {
  const target = name.trim();
  if (!PROJECT_NAME.test(target)) fail(`Project name '${target}' must match ${PROJECT_NAME}`);
  const full = projectDirectory(directory, `Project '${target}' path`);
  // A directory is attached at most once: two names for one Project would switch nothing.
  const current = existsSync(resolve(path)) ? loadProjects(path) : { active: target, projects: [] as ProjectEntry[] };
  const retained = current.projects.filter((entry) => entry.name !== target && entry.path !== full);
  const projects = [...retained, { name: target, path: full }];
  const active = options.activate === false ? current.active : target;
  return saveProjects(path, { active, projects });
}

export function switchProject(path: string, name: string): { readonly config: ProjectsConfig; readonly current: ProjectEntry } {
  const target = name.trim();
  if (target === "") fail("target Project name must be non-empty");
  const current = loadProjects(path);
  if (!current.projects.some((entry) => entry.name === target)) fail(`cannot switch to unattached Project '${target}'`);
  const next = saveProjects(path, { active: target, projects: current.projects });
  return { config: next, current: currentProject(next) };
}

export function detachProject(path: string, name: string): ProjectsConfig {
  const target = name.trim();
  const current = loadProjects(path);
  if (!current.projects.some((entry) => entry.name === target)) fail(`cannot detach unattached Project '${target}'`);
  if (current.active === target) fail(`cannot detach the active Project '${target}'; switch to another Project first`);
  const projects = current.projects.filter((entry) => entry.name !== target);
  return saveProjects(path, { active: current.active, projects });
}
