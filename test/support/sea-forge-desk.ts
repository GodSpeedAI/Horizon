/** A real sea-forge-server that holds Horizon's own world under the given rules, and Horizon's client for it. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SeaForgeAuthority } from "@godspeedai/cognate-runtime-bun";
import { loadWorld } from "../../src/adapters/semantic.ts";
import { PINNED_WORLD_REF } from "./config.ts";

const cleanups: (() => void)[] = [];
export const closeDesks = (): void => { for (const clean of cleanups.splice(0).reverse()) clean(); };

const seaFiles = (dir = "domain", under = ""): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name === "validation" ? [] : e.isDirectory() ? seaFiles(join(dir, e.name), `${under}${e.name}/`) : e.name.endsWith(".sea") ? [under + e.name] : []));

export async function seaForgeDesk(bin: string, rules: string) {
  const root = mkdtempSync(join(tmpdir(), "hz-sf-")), socket = join(root, "s.sock"), files = seaFiles();
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  for (const f of files) { mkdirSync(dirname(join(root, "worlds", f)), { recursive: true }); writeFileSync(join(root, "worlds", f), readFileSync(join("domain", f))); }
  writeFileSync(join(root, "policy.yaml"), `version: "0.1"\nrules:\n${rules}`);
  writeFileSync(join(root, "server.yaml"), JSON.stringify({
    socket_path: socket, root, ledger_signing: { key_dir: join(root, "signing"), key_id: "test" }, identity: { bindings: [{ uid: process.getuid!(), actor_id: "cognate-service", roles: ["service"] }] },
    cep_authority: { enabled: true, policy: "policy.yaml", worlds: [{ name: "horizon", base: "worlds", entry: "interaction-model.sea", files }] },
  }));
  const server = Bun.spawn([bin], { env: { ...process.env, SEA_FORGE_ROOT: root, SEA_FORGE_SOCKET: socket }, stdout: "ignore", stderr: Bun.file(join(root, "log")) });
  cleanups.push(() => server.kill());
  for (const end = Date.now() + 30_000; !existsSync(socket); await Bun.sleep(50)) if (Date.now() > end) throw new Error(`no server: ${readFileSync(join(root, "log"), "utf8").slice(-800)}`);
  const at = (path: string) => new SeaForgeAuthority({ socketPath: path, actor: { actor_id: "cognate-service", role: "service" }, requestIdPrefix: "horizon", ledgerTrust: { publishedPath: `${socket}.ledger-trust.json`, pinPath: join(root, "pin.json") } });
  return { root, socket, server, at, client: at(socket), world: loadWorld(PINNED_WORLD_REF).cognateWorldRef };
}
