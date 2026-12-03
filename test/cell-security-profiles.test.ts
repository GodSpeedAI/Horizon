import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { prepareServe } from "../src/desktop.ts";
import { RemoteController } from "../src/remote/server.ts";

const repoRoot = resolve(import.meta.dir, "..");
const scratch: string[] = [];
const tempDir = (label: string) => {
  const dir = mkdtempSync(join(tmpdir(), `cell-profile-${label}-`));
  scratch.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

describe("Cell security profile remote exposure gates", () => {
  test("RemoteController.start fails closed on non-loopback publicUrl under rootless_dev unless overridden", async () => {
    const refused = new RemoteController(
      { port: 0, publicUrl: "https://devbox.tailnet.ts.net", authorityProfile: "rootless_dev" },
      {} as never,
    );
    await expect(refused.start()).rejects.toThrow(/rootless_dev/);
    expect(refused.listening).toBe(false);

    // Loopback publicUrl under rootless_dev is allowed past the posture check (fails only on missing deps).
    const loopback = new RemoteController(
      { port: 0, publicUrl: "http://127.0.0.1:4320", authorityProfile: "rootless_dev" },
      {
        enrollment: { endWaiting: async () => undefined },
        identity: { getOperator: async () => undefined },
      } as never,
    );
    await expect(loopback.start()).rejects.toThrow(/not an active durable operator/);

    // Explicit override passes the posture check.
    const overridden = new RemoteController(
      {
        port: 0,
        publicUrl: "https://devbox.tailnet.ts.net",
        authorityProfile: "rootless_dev",
        allowRootlessRemote: true,
      },
      {
        enrollment: { endWaiting: async () => undefined },
        identity: { getOperator: async () => undefined },
      } as never,
    );
    await expect(overridden.start()).rejects.toThrow(/not an active durable operator/);
  });

  test("prepareServe accepts --allow-rootless-remote and validates --authority-profile", () => {
    const env: NodeJS.ProcessEnv = {};
    prepareServe(["--allow-rootless-remote", "--authority-profile", "rootless_dev"], env);
    expect(env.HORIZON_ALLOW_ROOTLESS_REMOTE).toBe("1");
    expect(env.HORIZON_AUTHORITY_PROFILE).toBe("rootless_dev");
    expect(() => prepareServe(["--authority-profile", "invalid"], {})).toThrow(/must be 'hardened' or 'rootless_dev'/);
  });

  test("ignite refuses --unisolated-development --remote with non-loopback URL unless --allow-rootless-remote is passed", () => {
    const root = tempDir("ignite");
    const cell = join(root, "cell");
    const fakeBin = join(root, "fake-bin");
    writeFileSync(fakeBin, "#!/bin/sh\nexit 0\n");
    chmodSync(fakeBin, 0o755);

    const run = Bun.spawnSync(
      [
        "bun",
        "run",
        "scripts/ignite.ts",
        "--cell",
        cell,
        "--unisolated-development",
        "--remote",
        "https://devbox.tailnet.ts.net",
      ],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          SEA_FORGE_SERVER_BIN: fakeBin,
          REALITYTRACE_BIN: fakeBin,
        },
      },
    );
    expect(run.exitCode).toBe(1);
    const stderr = run.stderr.toString();
    expect(stderr).toContain("rootless_dev");
    expect(stderr).toContain("--allow-rootless-remote");
  });
});
