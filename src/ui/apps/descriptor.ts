/**
 * App descriptors for generated bundles (#146). Pure and browser-safe: no I/O.
 * A descriptor lists the bundle's files; it never carries file contents. The caps match bundle registration:
 * 5 MiB and 200 files, with process spawn disabled. Every check fails closed: anything not understood is refused.
 */
import { z } from "zod";

export const APP_MAX_BYTES = 5 * 1024 * 1024;
export const APP_MAX_FILES = 200;
export const APP_KINDS = ["static-html", "workflow", "skill"] as const;
export type AppKind = (typeof APP_KINDS)[number];

const EXECUTABLE_EXT = /\.(sh|bash|zsh|fish|exe|bat|cmd|com|ps1|msi|so|dll|dylib|wasm|app|bin|run|jar|scr|vbs)$/i;
/** A plain DNS name with at least one dot, no wildcard, port, path, scheme or IP literal. */
const DOMAIN = /^(?=.{4,253}$)(?!-)(?:[a-z0-9-]{1,63}(?<!-)\.)+[a-z][a-z0-9-]{0,62}$/i;

const appFile = z.strictObject({
  path: z.string().min(1).max(512),
  bytes: z.number().int().nonnegative().max(APP_MAX_BYTES),
  executable: z.boolean().optional(),
  mode: z.number().int().min(0).max(0o7777).optional(),
});

const descriptorSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/i),
  kind: z.enum(APP_KINDS),
  entry: z.string().min(1).max(512).optional(),
  files: z.array(appFile).min(1).max(APP_MAX_FILES),
  execSpawn: z.boolean().optional(),
  network: z.strictObject({ domains: z.array(z.string().max(253)).max(20) }).optional(),
});

export interface AppFile {
  readonly path: string;
  readonly bytes: number;
  readonly executable?: boolean | undefined;
  readonly mode?: number | undefined;
}
export interface AppDescriptor {
  readonly id: string;
  readonly kind: AppKind;
  readonly entry?: string | undefined;
  readonly files: readonly AppFile[];
  readonly execSpawn?: boolean | undefined;
  readonly network?: { readonly domains: readonly string[] } | undefined;
}
export type AppValidation = { readonly ok: true; readonly descriptor: AppDescriptor } | { readonly ok: false; readonly reasons: readonly string[] };

export interface ValidateOptions {
  /** Paths an operator authorized as executable. Honoured for workflow and skill only, never static-html. */
  readonly authorizedExecutable?: readonly string[];
}

export const isRequestableDomain = (d: string): boolean => DOMAIN.test(d) && !/^\d+(\.\d+)*$/.test(d) && d.toLowerCase() !== "localhost";

function pathProblem(p: string): string | null {
  if (p.includes("\0")) return "NUL byte";
  if (p.includes("\\")) return "backslash";
  if (p.startsWith("/") || /^[a-z]:/i.test(p)) return "absolute path";
  if (p.split("/").some((s) => s === ".." || s === "." || s === "")) return "empty or traversal segment";
  return null;
}

export function validateAppBundle(raw: unknown, options: ValidateOptions = {}): AppValidation {
  const parsed = descriptorSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reasons: parsed.error.issues.map((i) => `descriptor ${i.path.join(".") || "(root)"}: ${i.message}`) };
  const d = parsed.data;
  const reasons: string[] = [];
  if (d.files.length > APP_MAX_FILES) reasons.push(`too many files (max ${APP_MAX_FILES})`);
  const total = d.files.reduce((n, f) => n + f.bytes, 0);
  if (total > APP_MAX_BYTES) reasons.push(`bundle too large: ${total} bytes exceeds ${APP_MAX_BYTES}`);
  if (d.execSpawn === true) reasons.push("execSpawn must stay disabled");
  const seen = new Set<string>();
  const authorized = d.kind === "static-html" ? new Set<string>() : new Set(options.authorizedExecutable ?? []);
  for (const f of d.files) {
    const bad = pathProblem(f.path);
    if (bad) reasons.push(`file path ${JSON.stringify(f.path)}: ${bad}`);
    if (seen.has(f.path)) reasons.push(`duplicate file path ${JSON.stringify(f.path)}`);
    seen.add(f.path);
    const executable = f.executable === true || ((f.mode ?? 0) & 0o111) !== 0 || EXECUTABLE_EXT.test(f.path);
    if (executable && !authorized.has(f.path)) reasons.push(`unauthorized executable payload ${JSON.stringify(f.path)}`);
  }
  if (d.kind === "static-html") {
    if (d.entry === undefined) reasons.push("static-html needs an entry file");
    else if (!/\.html?$/i.test(d.entry)) reasons.push("static-html entry must be an .html file");
    else if (!seen.has(d.entry)) reasons.push("static-html entry is not one of the bundle's files");
  } else {
    if (d.entry !== undefined) reasons.push(`entry is only valid for static-html, not ${d.kind}`);
    if (d.network !== undefined) reasons.push(`network requests are only valid for static-html, not ${d.kind}`);
  }
  for (const domain of d.network?.domains ?? []) if (!isRequestableDomain(domain)) reasons.push(`network domain ${JSON.stringify(domain)} is not a plain hostname`);
  if (reasons.length > 0) return { ok: false, reasons };
  return { ok: true, descriptor: d };
}
