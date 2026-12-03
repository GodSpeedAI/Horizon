import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export class EnvironmentConfigError extends Error {
  override readonly name = "EnvironmentConfigError";
}

export type EnvironmentKind = "local" | "remote";

export interface LocalEnvironmentEntry {
  readonly name: string;
  readonly kind: "local";
  readonly cell_id: "default";
  readonly endpoint: string;
  readonly device_id?: string;
  readonly device_name?: string;
}

export interface RemoteEnvironmentEntry {
  readonly name: string;
  readonly kind: "remote";
  readonly endpoint: string;
  readonly cell_id?: string;
  readonly device_id?: string;
  readonly device_name?: string;
}

export type EnvironmentEntry = LocalEnvironmentEntry | RemoteEnvironmentEntry;

export interface EnvironmentsConfig {
  readonly active: string;
  readonly environments: readonly EnvironmentEntry[];
}

export type EnvSource = Record<string, string | undefined>;

export const DEFAULT_LOCAL_ENDPOINT = "http://127.0.0.1:4319";
const ENV_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const TOP_LEVEL_KEYS = new Set(["active", "environments"]);
const ENTRY_KEYS = new Set(["name", "kind", "cell_id", "endpoint", "device_id", "device_name"]);

function fail(message: string): never {
  throw new EnvironmentConfigError(`ENV: ${message}`);
}

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    fail(`${field} must be a table`);
  }
  return value as Record<string, unknown>;
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    fail(`${field} must be a non-empty string`);
  }
  return value.trim();
}

function rejectDisallowedKeys(doc: Record<string, unknown>, allowed: ReadonlySet<string>, scope: string): void {
  for (const key of Object.keys(doc)) {
    if (!allowed.has(key)) {
      fail(
        `${scope}: field '${key}' is forbidden in environments.toml (environments hold connection and device metadata only, never Cell policy)`,
      );
    }
  }
}

function parseEndpoint(raw: string, kind: EnvironmentKind, field: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    fail(`${field} must be a valid URL`);
  }
  if (url.username !== "" || url.password !== "") {
    fail(`${field} must not embed credentials`);
  }
  if (url.search !== "" || url.hash !== "") {
    fail(`${field} must not contain query parameters or fragments`);
  }
  if (kind === "remote") {
    if (url.protocol !== "https:") {
      fail(`${field} for a remote Cell must use https:// (got ${url.protocol})`);
    }
    if (url.hostname === "") fail(`${field} must include a hostname`);
  } else {
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      fail(`${field} for a local Cell must use http:// or https://`);
    }
    if (!LOOPBACK_HOSTS.has(url.hostname)) {
      fail(`${field} for a local Cell must use a loopback host (127.0.0.1, ::1, localhost), got ${url.hostname}`);
    }
  }
  return url.origin;
}

function validateEntry(raw: unknown, fallbackName: string | undefined, scope: string): EnvironmentEntry {
  const doc = asRecord(raw, scope);
  rejectDisallowedKeys(doc, ENTRY_KEYS, scope);

  const declaredName = doc.name === undefined ? undefined : asNonEmptyString(doc.name, `${scope}.name`);
  if (fallbackName !== undefined && declaredName !== undefined && declaredName !== fallbackName) {
    fail(`${scope}.name (${declaredName}) must match table key (${fallbackName})`);
  }
  const name = declaredName ?? fallbackName ?? fail(`${scope}.name is required`);
  if (!ENV_NAME.test(name)) {
    fail(`${scope}.name '${name}' must match ${ENV_NAME}`);
  }

  const kind = asNonEmptyString(doc.kind, `${scope}.kind`);
  if (kind !== "local" && kind !== "remote") {
    fail(`${scope}.kind must be 'local' or 'remote', got '${kind}'`);
  }

  const device_id = doc.device_id === undefined ? undefined : asNonEmptyString(doc.device_id, `${scope}.device_id`);
  const device_name = doc.device_name === undefined ? undefined : asNonEmptyString(doc.device_name, `${scope}.device_name`);

  if (kind === "local") {
    const cellId = doc.cell_id === undefined ? "default" : asNonEmptyString(doc.cell_id, `${scope}.cell_id`);
    if (cellId !== "default") {
      fail(`${scope}.cell_id must be 'default' (only one local Cell 'default' is supported per host, got '${cellId}')`);
    }
    const endpoint =
      doc.endpoint === undefined
        ? DEFAULT_LOCAL_ENDPOINT
        : parseEndpoint(asNonEmptyString(doc.endpoint, `${scope}.endpoint`), "local", `${scope}.endpoint`);
    return {
      name,
      kind: "local",
      cell_id: "default",
      endpoint,
      ...(device_id === undefined ? {} : { device_id }),
      ...(device_name === undefined ? {} : { device_name }),
    };
  }

  if (doc.endpoint === undefined) {
    fail(`${scope}.endpoint is required for remote environments`);
  }
  const endpoint = parseEndpoint(asNonEmptyString(doc.endpoint, `${scope}.endpoint`), "remote", `${scope}.endpoint`);
  const cell_id = doc.cell_id === undefined ? undefined : asNonEmptyString(doc.cell_id, `${scope}.cell_id`);
  return {
    name,
    kind: "remote",
    endpoint,
    ...(cell_id === undefined ? {} : { cell_id }),
    ...(device_id === undefined ? {} : { device_id }),
    ...(device_name === undefined ? {} : { device_name }),
  };
}

export function defaultEnvironmentsPath(env: EnvSource = process.env): string {
  const override = env.GODSPEED_ENVIRONMENTS_CONFIG?.trim();
  if (override) return resolve(override);
  const configHome = env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config");
  return join(configHome, "godspeed", "environments.toml");
}

export function syntheticDefaultEnvironments(): EnvironmentsConfig {
  return {
    active: "default",
    environments: [
      {
        name: "default",
        kind: "local",
        cell_id: "default",
        endpoint: DEFAULT_LOCAL_ENDPOINT,
      },
    ],
  };
}

export function environmentsFromDocument(document: unknown): EnvironmentsConfig {
  const doc = asRecord(document, "environments.toml");
  rejectDisallowedKeys(doc, TOP_LEVEL_KEYS, "environments.toml");

  const entries: EnvironmentEntry[] = [];
  const seenNames = new Set<string>();
  let localCount = 0;

  if (doc.environments !== undefined) {
    if (Array.isArray(doc.environments)) {
      doc.environments.forEach((raw, index) => {
        const entry = validateEntry(raw, undefined, `environments[${index}]`);
        if (seenNames.has(entry.name)) fail(`duplicate environment '${entry.name}'`);
        seenNames.add(entry.name);
        if (entry.kind === "local") localCount += 1;
        entries.push(entry);
      });
    } else {
      const table = asRecord(doc.environments, "environments");
      for (const [key, raw] of Object.entries(table)) {
        const entry = validateEntry(raw, key, `environments.${key}`);
        if (seenNames.has(entry.name)) fail(`duplicate environment '${entry.name}'`);
        seenNames.add(entry.name);
        if (entry.kind === "local") localCount += 1;
        entries.push(entry);
      }
    }
  }

  if (entries.length === 0) {
    fail("environments.toml must define at least one environment");
  }
  if (localCount > 1) {
    fail("environments.toml may define at most one local environment (the single local 'default' Cell)");
  }

  const active = doc.active === undefined ? entries[0]!.name : asNonEmptyString(doc.active, "active");
  if (!seenNames.has(active)) {
    fail(`active environment '${active}' is not defined in environments`);
  }

  return { active, environments: entries };
}

export function loadEnvironments(path: string = defaultEnvironmentsPath()): EnvironmentsConfig {
  const full = resolve(path);
  if (!existsSync(full)) return syntheticDefaultEnvironments();
  let document: unknown;
  try {
    document = Bun.TOML.parse(readFileSync(full, "utf8"));
  } catch (error) {
    fail(`cannot parse ${full}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return environmentsFromDocument(document);
}

export function serializeEnvironments(config: EnvironmentsConfig): string {
  // Validate via environmentsFromDocument equivalent shape before writing so invalid data never hits disk.
  const normalized = environmentsFromDocument({
    active: config.active,
    environments: Object.fromEntries(
      config.environments.map((entry) => [
        entry.name,
        {
          kind: entry.kind,
          ...(entry.cell_id === undefined ? {} : { cell_id: entry.cell_id }),
          endpoint: entry.endpoint,
          ...(entry.device_id === undefined ? {} : { device_id: entry.device_id }),
          ...(entry.device_name === undefined ? {} : { device_name: entry.device_name }),
        },
      ]),
    ),
  });

  const lines: string[] = [
    "# Client environment endpoints only (no Cell policy, secrets, or authority rules).",
    `active = ${JSON.stringify(normalized.active)}`,
  ];
  for (const entry of normalized.environments) {
    lines.push("");
    lines.push(`[environments.${entry.name}]`);
    lines.push(`kind = ${JSON.stringify(entry.kind)}`);
    if (entry.cell_id !== undefined) lines.push(`cell_id = ${JSON.stringify(entry.cell_id)}`);
    lines.push(`endpoint = ${JSON.stringify(entry.endpoint)}`);
    if (entry.device_id !== undefined) lines.push(`device_id = ${JSON.stringify(entry.device_id)}`);
    if (entry.device_name !== undefined) lines.push(`device_name = ${JSON.stringify(entry.device_name)}`);
  }
  return `${lines.join("\n")}\n`;
}

export function saveEnvironments(path: string, config: EnvironmentsConfig): EnvironmentsConfig {
  const full = resolve(path);
  const content = serializeEnvironments(config);
  mkdirSync(dirname(full), { recursive: true, mode: 0o700 });
  const temp = `${full}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(temp, content, { encoding: "utf8", mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, full);
  return loadEnvironments(full);
}

export function currentEnvironment(config: EnvironmentsConfig): EnvironmentEntry {
  const found = config.environments.find((entry) => entry.name === config.active);
  if (!found) fail(`active environment '${config.active}' is missing`);
  return found;
}

/**
 * A live resolver for the active environment.
 *
 * `environments.toml` is written by another process (`scripts/environments.ts`), so the entry is
 * re-resolved when the file changes: switching which Cell this workstation targets takes effect on
 * the next read, and starts nothing.
 */
export function activeEnvironmentResolver(path: string = defaultEnvironmentsPath()): () => EnvironmentEntry {
  const full = resolve(path);
  let cached: { signature: string; entry: EnvironmentEntry } | null = null;
  return () => {
    let signature: string;
    try {
      const stat = statSync(full);
      signature = `${stat.mtimeMs}:${stat.size}`;
    } catch {
      return currentEnvironment(syntheticDefaultEnvironments());
    }
    if (cached !== null && cached.signature === signature) return cached.entry;
    const entry = currentEnvironment(loadEnvironments(full));
    cached = { signature, entry };
    return entry;
  };
}

export function switchEnvironment(
  path: string,
  name: string,
): { readonly config: EnvironmentsConfig; readonly current: EnvironmentEntry } {
  const target = name.trim();
  if (!target) fail("target environment name must be non-empty");
  const current = loadEnvironments(path);
  const found = current.environments.find((entry) => entry.name === target);
  if (!found) {
    fail(`cannot switch to unknown environment '${target}'`);
  }
  const next = saveEnvironments(path, { active: target, environments: current.environments });
  return { config: next, current: currentEnvironment(next) };
}

export function upsertEnvironment(
  path: string,
  entry: EnvironmentEntry,
  options: { readonly activate?: boolean } = {},
): EnvironmentsConfig {
  const current = loadEnvironments(path);
  const filtered = current.environments.filter((existing) => existing.name !== entry.name);
  const environments = [...filtered, entry];
  const active = options.activate ? entry.name : current.active;
  return saveEnvironments(path, { active, environments });
}

export function removeEnvironment(path: string, name: string): EnvironmentsConfig {
  const target = name.trim();
  const current = loadEnvironments(path);
  if (!current.environments.some((entry) => entry.name === target)) {
    fail(`cannot remove unknown environment '${target}'`);
  }
  if (current.active === target) {
    fail(`cannot remove active environment '${target}'; switch to another environment first`);
  }
  const environments = current.environments.filter((entry) => entry.name !== target);
  return saveEnvironments(path, { active: current.active, environments });
}
