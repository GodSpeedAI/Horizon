// Horizon's Cognate world ref holds the release of the DomainForge that made it. SEA-Forge makes its own, so both have to use the
// same release or every governed decision is refused. CI's DOMAINFORGE_VERSION says which one; it is the one in the SEA-Forge that
// docs/IGNITION.md installs. That the two really agree is shown by test/sea-forge-world-live.test.ts against that SEA-Forge.
// The closure ref (config/horizon.toml pin) depends only on meaning and does not change with a release.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { loadWorld } from "../src/adapters/semantic.ts";
import { PINNED_WORLD_REF } from "../test/support/config.ts";

// Optional first argument: the project root (default: the current directory), like the pin gates.
// The adapter (loadWorld) is imported from THIS checkout, so a foreign root would be
// checked with this checkout's adapter and could report a false ok. Refuse any root that is not
// this checkout (realpath compare) before running the checks; default-root behaviour is unchanged.
const root = resolve(process.argv[2] ?? process.cwd());
const checkoutRoot = resolve(import.meta.dir, "..");
let rootRealpath: string | undefined;
try {
  rootRealpath = realpathSync(root);
} catch {
  rootRealpath = undefined;
}
if (rootRealpath === undefined || rootRealpath !== realpathSync(checkoutRoot)) {
  console.error(
    `world-ref: refusing root ${root}: this gate is bound to checkout ${checkoutRoot} ` +
      `(loadWorld is imported from here); run it from the checkout root or pass that root explicitly`,
  );
  process.exit(1);
}

const EXPECTED_DOMAINFORGE_VERSION = readFileSync(join(checkoutRoot, ".github/workflows/ci.yml"), "utf8").match(/^ {2}DOMAINFORGE_VERSION: "([\d.]+)"$/m)?.[1];
const REMEDIATION = "use one DomainForge release in package.json (overrides), in ci.yml and in the SEA-Forge that docs/IGNITION.md installs";

const failures: string[] = [];
const fail = (message: string) => failures.push(message);

// The pinned closure ref in config/horizon.toml must not drift from the frozen constant.
try {
  const config = Bun.TOML.parse(readFileSync(join(root, "config", "horizon.toml"), "utf8")) as { world_ref?: unknown };
  if (typeof config.world_ref !== "string") fail("config/horizon.toml has no world_ref");
  else if (config.world_ref !== PINNED_WORLD_REF) {
    fail(`config/horizon.toml world_ref ${config.world_ref} != pinned closure ref ${PINNED_WORLD_REF}; ${REMEDIATION}`);
  }
} catch (error) {
  fail(`cannot read config/horizon.toml under ${root}: ${error instanceof Error ? error.message : String(error)}`);
}

// 1. Closure assert: loadWorld throws on closure drift; worldRef must be the pinned ref.
let cognateWorldRef: string | undefined;
try {
  const loaded = loadWorld(PINNED_WORLD_REF, join(root, "domain"));
  cognateWorldRef = loaded.cognateWorldRef;
  if (loaded.worldRef !== PINNED_WORLD_REF) {
    fail(`closure world ref ${loaded.worldRef} != pinned ${PINNED_WORLD_REF}; semantic closure drifted — ${REMEDIATION}`);
  }
} catch (error) {
  fail(`loadWorld refused the pinned world: ${error instanceof Error ? error.message : String(error)}`);
}

// 2. The DomainForge that names the world must be that release: the one Cognate's adapter loads, which can be another copy than
// the one at the top of node_modules.
try {
  const adapter = createRequire(import.meta.resolve("@godspeedai/cognate-domainforge"));
  let dir = dirname(adapter.resolve("@godspeedai/domainforge"));
  while (!existsSync(join(dir, "package.json"))) dir = dirname(dir);
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: unknown; version?: unknown };
  if (manifest.name !== "@godspeedai/domainforge" || manifest.version !== EXPECTED_DOMAINFORGE_VERSION) {
    fail(`Cognate loads ${String(manifest.name)} ${String(manifest.version)}, not @godspeedai/domainforge ${EXPECTED_DOMAINFORGE_VERSION}; ${REMEDIATION}`);
  }
} catch (error) {
  fail(`cannot tell which @godspeedai/domainforge Cognate loads: ${error instanceof Error ? error.message : String(error)}`);
}
if (failures.length > 0) {
  for (const failure of failures) console.error(`world-ref: ${failure}`);
  process.exit(1);
}
console.log(
  `world-ref: ok (closure ${PINNED_WORLD_REF}, cognate ${cognateWorldRef}, ` +
    `@godspeedai/domainforge@${EXPECTED_DOMAINFORGE_VERSION})`,
);
