// Asserts exactly one installed copy of each @godspeedai/cognate-* package and
// @godspeedai/cognate-identity (no nested node_modules duplicates), exact version equality
// with package.json (dependencies and overrides, including file: tarballs), and
// one aligned version across all installed Cognate/identity packages.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";

// Optional first argument: the project root (default: the current directory). The tests pass a fake tree.
const root = resolve(process.argv[2] ?? process.cwd());

interface InstalledCopy {
  version: string;
  dir: string;
}

interface PackageManifest {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
  overrides?: Record<string, string>;
}

const found = new Map<string, InstalledCopy[]>();

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isTrackedPackage(name: string): boolean {
  return name === "@godspeedai/cognate-identity" || name.startsWith("@godspeedai/cognate-");
}

/** Visit every package directory under one node_modules, scoped or not, and recurse into its own node_modules. */
function walkModules(modules: string): void {
  let entries: string[];
  try {
    entries = readdirSync(modules);
  } catch {
    return;
  }
  for (const e of entries) {
    const p = join(modules, e);
    if (!isDir(p)) continue;
    if (e.startsWith("@")) {
      for (const name of readdirSync(p)) visitPackage(join(p, name), `${e}/${name}`);
    } else if (e !== ".bin") {
      visitPackage(p, e);
    }
  }
}

function visitPackage(dir: string, name: string): void {
  if (!isDir(dir)) return;
  if (isTrackedPackage(name)) {
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name: string; version: string };
    found.set(pkg.name, [...(found.get(pkg.name) ?? []), { version: pkg.version, dir }]);
  }
  walkModules(join(dir, "node_modules"));
}

function readTarballManifestVersion(tgzPath: string, expectedName: string): { version?: string; error?: string } {
  let tar: Buffer;
  try {
    tar = gunzipSync(readFileSync(tgzPath));
  } catch (err) {
    return { error: `${expectedName}: cannot decompress tarball ${tgzPath}: ${String(err)}` };
  }
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const rawName = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const prefix = header.subarray(345, 500).toString("utf8").replace(/\0.*$/, "");
    const entryName = prefix ? `${prefix}/${rawName}` : rawName;
    const sizeOctal = header.subarray(124, 136).toString("utf8").replace(/\0.*$/, "").trim();
    const size = sizeOctal ? Number.parseInt(sizeOctal, 8) : 0;
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (entryName === "package/package.json" || entryName === "./package/package.json") {
      try {
        const manifest = JSON.parse(tar.subarray(dataStart, dataEnd).toString("utf8")) as PackageManifest;
        if (manifest.name !== expectedName) {
          return { error: `${expectedName}: tarball ${tgzPath} contains package ${manifest.name ?? "<unknown>"}` };
        }
        if (typeof manifest.version !== "string" || manifest.version.length === 0) {
          return { error: `${expectedName}: tarball ${tgzPath} has no version in package.json` };
        }
        return { version: manifest.version };
      } catch (err) {
        return { error: `${expectedName}: invalid package.json inside ${tgzPath}: ${String(err)}` };
      }
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  return { error: `${expectedName}: package/package.json not found in tarball ${tgzPath}` };
}

function resolveDeclaredVersion(
  pkgName: string,
  spec: string,
  installedVersion?: string,
): { version?: string; error?: string } {
  if (!spec.startsWith("file:")) {
    return { version: spec };
  }
  const target = resolve(root, spec.slice("file:".length));
  const filenameSemver = spec.match(/-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.(?:tgz|tar\.gz)$/)?.[1];

  if (existsSync(target)) {
    const st = statSync(target);
    if (st.isFile() && (target.endsWith(".tgz") || target.endsWith(".tar.gz"))) {
      const tarResult = readTarballManifestVersion(target, pkgName);
      if (tarResult.error) return tarResult;
      if (filenameSemver && tarResult.version !== filenameSemver) {
        return {
          error: `${pkgName}: tarball ${spec} declares version ${tarResult.version} in manifest but filename implies ${filenameSemver}`,
        };
      }
      return { version: tarResult.version };
    }
    if (st.isDirectory() && existsSync(join(target, "package.json"))) {
      const manifest = JSON.parse(readFileSync(join(target, "package.json"), "utf8")) as PackageManifest;
      if (typeof manifest.version === "string" && manifest.version.length > 0) {
        return { version: manifest.version };
      }
      return { error: `${pkgName}: directory ${spec} has no version in package.json` };
    }
  }

  if (filenameSemver) return { version: filenameSemver };
  if (installedVersion) return { version: installedVersion };
  return { error: `${pkgName}: cannot resolve version for ${spec}` };
}

walkModules(join(root, "node_modules"));

const failures: string[] = [];

if (found.size === 0) {
  failures.push("no @godspeedai/cognate-* or @godspeedai/cognate-identity packages found (vacuous)");
}

for (const [name, copies] of found) {
  if (copies.length !== 1) {
    failures.push(`${name} installed ${copies.length}x:\n  ${copies.map((c) => `${c.version} @ ${c.dir}`).join("\n  ")}`);
  }
}

if (!found.has("@godspeedai/cognate-identity")) {
  failures.push("@godspeedai/cognate-identity is missing from node_modules");
}

const rootPkgPath = join(root, "package.json");
let rootPkg: PackageManifest | null = null;
try {
  rootPkg = JSON.parse(readFileSync(rootPkgPath, "utf8")) as PackageManifest;
} catch {
  failures.push(`cannot read package.json at ${rootPkgPath}`);
}

if (rootPkg) {
  const sections: readonly [string, Record<string, string> | undefined][] = [
    ["dependencies", rootPkg.dependencies],
    ["overrides", rootPkg.overrides],
  ];
  for (const [sectionName, section] of sections) {
    if (!section) continue;
    for (const [name, spec] of Object.entries(section)) {
      if (!isTrackedPackage(name)) continue;
      const copies = found.get(name);
      if (!copies || copies.length === 0) {
        failures.push(`${name} declared in ${sectionName} (${spec}) is not installed in node_modules`);
        continue;
      }
      const installed = copies[0]!.version;
      const resolved = resolveDeclaredVersion(name, spec, installed);
      if (resolved.error) {
        failures.push(resolved.error);
        continue;
      }
      if (resolved.version !== installed) {
        failures.push(`${name} version skew: ${sectionName} declares ${resolved.version} (${spec}) but node_modules has ${installed}`);
      }
    }
  }
}

const byVersion = new Map<string, string[]>();
for (const [name, copies] of found) {
  for (const copy of copies) {
    byVersion.set(copy.version, [...(byVersion.get(copy.version) ?? []), name]);
  }
}
if (byVersion.size > 1) {
  const summary = [...byVersion.entries()]
    .map(([v, pkgs]) => `${v}: ${pkgs.sort().join(", ")}`)
    .join("; ");
  failures.push(`version skew across installed packages (${summary})`);
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`single-cognate: ${failure}`);
  process.exit(1);
}

const alignedVersion = [...byVersion.keys()][0]!;
console.log(`single-cognate: ok (${found.size} packages, one copy each @ ${alignedVersion})`);
