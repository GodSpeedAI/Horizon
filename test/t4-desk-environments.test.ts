/**
 * T4 (#140): the desk route, the single local default Cell and client environment switching.
 *
 * The legacy `/workspace` surface is retired: it answers 404, while `/desk` answers with the shell.
 * A workstation's `environments.toml` carries endpoint/device metadata only; a Project registry
 * attaches several working directories to the one local Cell, and switching Projects changes the
 * directory the surface reads without a second daemon, store or socket.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDeskApp, type DeskApp } from "./support/desk-app.ts";

const apps: DeskApp[] = [];
afterAll(async () => {
  for (const app of apps) await app.stop().catch(() => undefined);
});

const scratch = (): string => mkdtempSync(join(tmpdir(), "horizon-t4-"));

const ENVIRONMENTS = `active = "default"

[environments.default]
kind = "local"
cell_id = "default"
endpoint = "http://127.0.0.1:4319"

[environments.jetson]
kind = "remote"
endpoint = "https://jetson.tailnet.ts.net"
device_id = "device:02"
device_name = "jetson"
`;

const PROJECTS = (a: string, b: string): string => `active = "atlas"

[projects.atlas]
path = ${JSON.stringify(a)}

[projects.borealis]
path = ${JSON.stringify(b)}
`;

describe("T4: the desk route and the retired workspace surface", () => {
  test("/desk answers the shell and every legacy /workspace route answers 404", async () => {
    const desk = await startDeskApp({});
    apps.push(desk);

    const shell = await fetch(`${desk.base}/desk`);
    expect(shell.status).toBe(200);
    expect(await shell.text()).toContain("Horizon desk");

    for (const path of [
      "/workspace",
      "/workspace/",
      "/workspace.json",
      "/workspace/approvals",
      "/workspace/compare",
      "/workspace/economics",
      "/workspace/inspect",
      "/workspace/remote",
      "/workspace/remote/status",
    ]) {
      const response = await fetch(`${desk.base}${path}`);
      expect(response.status).toBe(404);
    }
  }, 30000);

  test("the root path redirects to the desk, not to a workspace", async () => {
    const desk = await startDeskApp({});
    apps.push(desk);
    const response = await fetch(`${desk.base}/`, { redirect: "manual" });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/desk");
  }, 30000);

  test("the desk's remote read names the active client environment, endpoint and device metadata only", async () => {
    const root = scratch();
    const environmentsPath = join(root, "environments.toml");
    writeFileSync(environmentsPath, ENVIRONMENTS, "utf8");
    const desk = await startDeskApp({ environmentsPath });
    apps.push(desk);

    const info = (await (await fetch(`${desk.base}/desk/remote.json`)).json()) as {
      environment: { name: string; kind: string; endpoint: string; device_id?: string; device_name?: string };
    };
    expect(info.environment).toEqual({
      name: "default",
      kind: "local",
      endpoint: "http://127.0.0.1:4319",
    });

    // Switching client targeting is a file edit another process makes; the desk reads it, and no
    // second daemon, store or socket is started to target a different Cell.
    writeFileSync(environmentsPath, ENVIRONMENTS.replace('active = "default"', 'active = "jetson"'), "utf8");
    const switched = (await (await fetch(`${desk.base}/desk/remote.json`)).json()) as { environment: Record<string, string> };
    expect(switched.environment.name).toBe("jetson");
    expect(switched.environment.kind).toBe("remote");
    expect(switched.environment.endpoint).toBe("https://jetson.tailnet.ts.net");
    expect(switched.environment.device_id).toBe("device:02");
  }, 30000);

  test("an environments.toml carrying Cell policy refuses startup instead of being ignored", async () => {
    const root = scratch();
    const environmentsPath = join(root, "environments.toml");
    writeFileSync(
      environmentsPath,
      `active = "default"\n\n[environments.default]\nkind = "local"\ncell_id = "default"\nendpoint = "http://127.0.0.1:4319"\nsocket_path = "/run/godspeed/sea-forge.sock"\n`,
      "utf8",
    );
    await expect(startDeskApp({ environmentsPath })).rejects.toThrow(/socket_path/);
  }, 30000);

  test("one local Cell attaches several Projects, and switching Projects needs no second daemon", async () => {
    const root = scratch();
    const atlas = join(root, "atlas");
    const borealis = join(root, "borealis");
    mkdirSync(atlas, { recursive: true });
    mkdirSync(borealis, { recursive: true });
    const projectsPath = join(root, "projects.toml");
    writeFileSync(projectsPath, PROJECTS(atlas, borealis), "utf8");

    const desk = await startDeskApp({ projectsPath });
    apps.push(desk);
    // The desk that is already running keeps answering while the registry names another Project.
    expect((await fetch(`${desk.base}/desk`)).status).toBe(200);
    const { switchProject, loadProjects } = await import("../src/config/projects.ts");
    expect(switchProject(projectsPath, "borealis").current.path).toBe(borealis);
    expect(loadProjects(projectsPath).projects.map((entry) => entry.name)).toEqual(["atlas", "borealis"]);
    expect((await fetch(`${desk.base}/desk`)).status).toBe(200);
    expect((await fetch(`${desk.base}/desk/state.json`)).status).toBe(200);
  }, 30000);
});
