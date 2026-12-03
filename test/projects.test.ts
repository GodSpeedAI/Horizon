import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ProjectRegistryError,
  attachProject,
  currentProject,
  currentProjectRoot,
  defaultProjectsPath,
  detachProject,
  loadProjects,
  projectRootResolver,
  projectsFromDocument,
  saveProjects,
  switchProject,
  syntheticDefaultProjects,
} from "../src/config/projects.ts";

function workspace(): { readonly home: string; readonly registry: string; readonly project: (name: string) => string } {
  const home = mkdtempSync(join(tmpdir(), "horizon-projects-"));
  const registry = join(home, "godspeed", "projects.toml");
  return {
    home,
    registry,
    project: (name: string) => {
      const dir = join(home, "work", name);
      mkdirSync(dir, { recursive: true });
      return dir;
    },
  };
}

describe("projects.toml: the one local Cell's attached Projects", () => {
  test("an absent registry is the single default Project at this directory", () => {
    const { registry } = workspace();
    const config = loadProjects(registry);
    const synthetic = syntheticDefaultProjects();
    expect(config.active).toBe(synthetic.active);
    expect(config.projects).toHaveLength(1);
    expect(config.projects[0]!.name).toBe("default");
    expect(config.projects[0]!.path).toBe(synthetic.projects[0]!.path);
  });

  test("attaching several Projects keeps one active and one registry", () => {
    const { registry, project } = workspace();
    const first = project("alpha");
    const second = project("beta");

    attachProject(registry, "alpha", first);
    attachProject(registry, "beta", second);

    const config = loadProjects(registry);
    expect(config.projects.map((entry) => entry.name).sort()).toEqual(["alpha", "beta"]);
    expect(config.active).toBe("beta");
    // One file holds every attached Project: nothing spawns a second registry or daemon.
    expect(readFileSync(registry, "utf8")).toContain("[projects.alpha]");
    expect(statSync(registry).mode & 0o777).toBe(0o600);
  });

  test("switching Projects changes the active root without rewriting the attachments", () => {
    const { registry, project } = workspace();
    const alpha = project("alpha");
    const beta = project("beta");
    attachProject(registry, "alpha", alpha);
    attachProject(registry, "beta", beta);

    const switched = switchProject(registry, "alpha");
    expect(switched.current.path).toBe(alpha);
    expect(currentProjectRoot(registry)).toBe(alpha);
    expect(loadProjects(registry).projects).toHaveLength(2);
  });

  test("the live resolver follows a switch made by another process", () => {
    const { registry, project } = workspace();
    const alpha = project("alpha");
    const beta = project("beta");
    attachProject(registry, "alpha", alpha);
    attachProject(registry, "beta", beta);

    const root = projectRootResolver(registry);
    expect(root()).toBe(beta);
    switchProject(registry, "alpha");
    expect(root()).toBe(alpha);
    switchProject(registry, "beta");
    expect(root()).toBe(beta);
  });

  test("the same directory cannot be attached twice under two names", () => {
    const { registry, project } = workspace();
    const shared = project("shared");
    attachProject(registry, "one", shared);
    const config = attachProject(registry, "two", shared);
    expect(config.projects).toHaveLength(1);
    expect(config.projects[0]!.name).toBe("two");
  });

  test("an attached Project must be an existing absolute directory", () => {
    const { registry, project } = workspace();
    const real = project("real");
    expect(() => attachProject(registry, "relative", "work/real")).toThrow(ProjectRegistryError);
    expect(() => attachProject(registry, "missing", join(real, "absent"))).toThrow(ProjectRegistryError);
    const file = join(real, "horizon.toml");
    writeFileSync(file, "x", "utf8");
    expect(() => attachProject(registry, "file", file)).toThrow(ProjectRegistryError);
  });

  test("the active Project cannot be detached, and an unattached one cannot be switched to", () => {
    const { registry, project } = workspace();
    attachProject(registry, "alpha", project("alpha"));
    attachProject(registry, "beta", project("beta"));
    expect(() => detachProject(registry, "beta")).toThrow(/active/i);
    expect(() => switchProject(registry, "gamma")).toThrow(ProjectRegistryError);
    expect(() => detachProject(registry, "gamma")).toThrow(ProjectRegistryError);
  });

  test("refuses Cell policy and unknown fields in the registry", () => {
    const { project } = workspace();
    const path = project("policy");
    for (const extra of ["socket_path", "world_ref", "authority_profile", "secrets", "operators"]) {
      expect(() =>
        projectsFromDocument({
          active: "one",
          [extra]: "x",
          projects: { one: { path } },
        }),
      ).toThrow(ProjectRegistryError);
      expect(() =>
        projectsFromDocument({
          active: "one",
          projects: { one: { path, [extra]: "x" } },
        }),
      ).toThrow(ProjectRegistryError);
    }
  });

  test("refuses an active Project that is not attached and a table key that disagrees with its name", () => {
    const { project } = workspace();
    const path = project("alpha");
    expect(() => projectsFromDocument({ active: "beta", projects: { alpha: { path } } })).toThrow(ProjectRegistryError);
    expect(() => projectsFromDocument({ active: "alpha", projects: { alpha: { name: "beta", path } } })).toThrow(
      ProjectRegistryError,
    );
  });

  test("a registry file on disk is parsed, and a corrupted one fails closed", () => {
    const { registry, project } = workspace();
    const path = project("alpha");
    saveProjects(registry, { active: "alpha", projects: [{ name: "alpha", path }] });
    expect(loadProjects(registry).projects[0]!.path).toBe(path);
    writeFileSync(registry, `active = "alpha"\n[projects.alpha]\npath = "/nope/does/not/exist"\n`, "utf8");
    expect(() => loadProjects(registry)).toThrow(ProjectRegistryError);
  });

  test("default path honours HORIZON_PROJECTS and falls back to the config home", () => {
    expect(defaultProjectsPath({ HORIZON_PROJECTS: "/tmp/explicit-projects.toml" })).toBe("/tmp/explicit-projects.toml");
    expect(defaultProjectsPath({ XDG_CONFIG_HOME: "/tmp/cfg" })).toBe("/tmp/cfg/godspeed/projects.toml");
    expect(defaultProjectsPath({}).endsWith("/godspeed/projects.toml")).toBe(true);
  });

  test("currentProject refuses a config whose active entry vanished", () => {
    const { project } = workspace();
    const path = project("alpha");
    expect(() => currentProject({ active: "beta", projects: [{ name: "alpha", path }] })).toThrow(ProjectRegistryError);
  });
});
