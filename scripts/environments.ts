#!/usr/bin/env bun
/**
 * Client targeting for the one local `default` Cell.
 *
 * `environments` switches which Cell endpoint this workstation targets; `projects` attaches and
 * switches the working directories of the single local Cell. Both files hold connection and
 * directory metadata only: no Cell policy, no secrets, no authority rules.
 */
import {
  EnvironmentConfigError,
  defaultEnvironmentsPath,
  loadEnvironments,
  removeEnvironment,
  switchEnvironment,
  upsertEnvironment,
  type EnvironmentEntry,
} from "../src/config/environments.ts";
import {
  ProjectRegistryError,
  attachProject,
  defaultProjectsPath,
  detachProject,
  loadProjects,
  switchProject,
} from "../src/config/projects.ts";

function usage(): never {
  console.error(
    [
      "usage: bun run scripts/environments.ts <group> <command> [args]",
      "",
      "  environments list",
      "  environments add <name> --kind <local|remote> --endpoint <url> [--cell <id>] [--device-id <id>] [--device-name <name>] [--activate]",
      "  environments switch <name>",
      "  environments remove <name>",
      "  projects list",
      "  projects attach <name> <directory> [--no-activate]",
      "  projects switch <name>",
      "  projects detach <name>",
    ].join("\n"),
  );
  process.exit(2);
}

function flags(args: readonly string[]): { readonly rest: string[]; readonly set: Map<string, string | true> } {
  const rest: string[] = [];
  const set = new Map<string, string | true>();
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (!arg.startsWith("--")) {
      rest.push(arg);
      continue;
    }
    const name = arg.slice(2);
    const next = args[index + 1];
    if (next !== undefined && !next.startsWith("--")) {
      set.set(name, next);
      index += 1;
    } else {
      set.set(name, true);
    }
  }
  return { rest, set };
}

function stringFlag(set: Map<string, string | true>, name: string): string | undefined {
  const value = set.get(name);
  if (value === undefined) return undefined;
  if (value === true) throw new Error(`--${name} needs a value`);
  return value;
}

function environmentsCommand(args: readonly string[]): void {
  const path = defaultEnvironmentsPath();
  const { rest, set } = flags(args);
  const [command, subject] = rest;
  switch (command) {
    case "list": {
      const config = loadEnvironments(path);
      console.log(JSON.stringify({ path, active: config.active, environments: config.environments }, null, 2));
      return;
    }
    case "add": {
      if (subject === undefined) usage();
      const kind = stringFlag(set, "kind");
      if (kind !== "local" && kind !== "remote") throw new EnvironmentConfigError("ENV: --kind must be local or remote");
      const endpoint = stringFlag(set, "endpoint");
      const cellId = stringFlag(set, "cell");
      const deviceId = stringFlag(set, "device-id");
      const deviceName = stringFlag(set, "device-name");
      const entry = {
        name: subject,
        kind,
        ...(kind === "local" ? { cell_id: (cellId ?? "default") as "default" } : cellId === undefined ? {} : { cell_id: cellId }),
        ...(endpoint === undefined ? {} : { endpoint }),
        ...(deviceId === undefined ? {} : { device_id: deviceId }),
        ...(deviceName === undefined ? {} : { device_name: deviceName }),
      } as EnvironmentEntry;
      const next = upsertEnvironment(path, entry, { activate: set.has("activate") });
      console.log(JSON.stringify({ path, active: next.active, environments: next.environments }, null, 2));
      return;
    }
    case "switch": {
      if (subject === undefined) usage();
      const switched = switchEnvironment(path, subject);
      console.log(JSON.stringify({ path, active: switched.config.active, current: switched.current }, null, 2));
      return;
    }
    case "remove": {
      if (subject === undefined) usage();
      const next = removeEnvironment(path, subject);
      console.log(JSON.stringify({ path, active: next.active, environments: next.environments }, null, 2));
      return;
    }
    default:
      usage();
  }
}

function projectsCommand(args: readonly string[]): void {
  const path = defaultProjectsPath();
  const { rest, set } = flags(args);
  const [command, name, directory] = rest;
  switch (command) {
    case "list": {
      const config = loadProjects(path);
      console.log(JSON.stringify({ path, active: config.active, projects: config.projects }, null, 2));
      return;
    }
    case "attach": {
      if (name === undefined || directory === undefined) usage();
      const next = attachProject(path, name, directory, { activate: !set.has("no-activate") });
      console.log(JSON.stringify({ path, active: next.active, projects: next.projects }, null, 2));
      return;
    }
    case "switch": {
      if (name === undefined) usage();
      const switched = switchProject(path, name);
      console.log(JSON.stringify({ path, active: switched.config.active, current: switched.current }, null, 2));
      return;
    }
    case "detach": {
      if (name === undefined) usage();
      const next = detachProject(path, name);
      console.log(JSON.stringify({ path, active: next.active, projects: next.projects }, null, 2));
      return;
    }
    default:
      usage();
  }
}

export function main(argv: readonly string[]): void {
  const [group, ...args] = argv;
  if (group === "environments") return environmentsCommand(args);
  if (group === "projects") return projectsCommand(args);
  usage();
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    if (error instanceof EnvironmentConfigError || error instanceof ProjectRegistryError) {
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }
}
