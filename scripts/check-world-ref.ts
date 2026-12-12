// Lockstep gate (Task 0 / DF 0.23.0): Horizon's derived Cognate world ref must be the ref
// SEA-Forge 0.7.0 derives under DomainForge 0.23.0 (`domainforge-core = "=0.23.0"`).
// The closure-canonical ref (config/horizon.toml pin) depends only on semantic meaning and
// must stay 0a10c20d…; the Cognate ref binds the full DomainForge identity (incl. producer
// release), so a DF upgrade mints a new one (0.22.2 -> d89a5ff3…, 0.23.0 -> a4b936de…).
// The canonical digest preimage is not exposed by the DF CLI, so the expected Cognate ref is a
// constant here; the throwaway-server J02 test is the derived-vs-derived proof against a live
// SEA server's own derivation.
import { readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { BINDING } from "@godspeedai/cognate-domainforge";
import { loadWorld } from "../src/adapters/semantic.ts";
import { PINNED_WORLD_REF } from "../test/support/config.ts";

// Optional first argument: the project root (default: the current directory), like the pin gates.
// The adapter (loadWorld) and BINDING are imported from THIS checkout, so a foreign root would be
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
      `(loadWorld/BINDING are imported from here); run it from the checkout root or pass that root explicitly`,
  );
  process.exit(1);
}

const EXPECTED_COGNATE_WORLD_REF =
  "world:horizon@sha256:a4b936deacc8ae90f2566317620a20ec9a4551831ef7e486c103b246cb6e1cbc";
const EXPECTED_DOMAINFORGE_VERSION = "0.23.0";
const REMEDIATION = "bump the Cognate pin / DomainForge binding in lockstep (DF 0.23.0, SEA-Forge 0.7.0)";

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

// 2. Cognate (DomainForge-native) ref must match the SEA-Forge 0.7.0 / DF 0.23.0 derivation.
if (cognateWorldRef !== undefined && cognateWorldRef !== EXPECTED_COGNATE_WORLD_REF) {
  fail(
    `cognate world ref ${cognateWorldRef} != expected ${EXPECTED_COGNATE_WORLD_REF} ` +
      `(SEA-Forge 0.7.0 under DomainForge ${EXPECTED_DOMAINFORGE_VERSION}); ${REMEDIATION}`,
  );
}

// 3. Installed @godspeedai/domainforge and the adapter BINDING must be the locked DF release.
try {
  const manifest = JSON.parse(
    readFileSync(join(root, "node_modules", "@godspeedai", "domainforge", "package.json"), "utf8"),
  ) as { version?: unknown };
  if (manifest.version !== EXPECTED_DOMAINFORGE_VERSION) {
    fail(`installed @godspeedai/domainforge ${String(manifest.version)} != ${EXPECTED_DOMAINFORGE_VERSION}; ${REMEDIATION}`);
  }
} catch (error) {
  fail(`cannot read installed @godspeedai/domainforge version: ${error instanceof Error ? error.message : String(error)}`);
}
if (!BINDING.includes(`@${EXPECTED_DOMAINFORGE_VERSION}`)) {
  fail(`cognate-domainforge BINDING ${BINDING} does not pin @${EXPECTED_DOMAINFORGE_VERSION}; ${REMEDIATION}`);
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`world-ref: ${failure}`);
  process.exit(1);
}
console.log(
  `world-ref: ok (closure ${PINNED_WORLD_REF}, cognate ${EXPECTED_COGNATE_WORLD_REF}, ` +
    `@godspeedai/domainforge@${EXPECTED_DOMAINFORGE_VERSION}, BINDING ${BINDING})`,
);
