import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EnvironmentConfigError,
  defaultEnvironmentsPath,
  environmentsFromDocument,
  loadEnvironments,
  removeEnvironment,
  saveEnvironments,
  switchEnvironment,
  upsertEnvironment,
} from "../src/config/environments.ts";

describe("environments.toml paths and loading", () => {
  test("defaultEnvironmentsPath uses XDG_CONFIG_HOME/godspeed/environments.toml", () => {
    expect(defaultEnvironmentsPath({ XDG_CONFIG_HOME: "/tmp/xdg-cfg" })).toBe(
      "/tmp/xdg-cfg/godspeed/environments.toml",
    );
  });

  test("defaultEnvironmentsPath honors GODSPEED_ENVIRONMENTS_CONFIG override", () => {
    expect(defaultEnvironmentsPath({ GODSPEED_ENVIRONMENTS_CONFIG: "/tmp/custom/envs.toml" })).toBe(
      "/tmp/custom/envs.toml",
    );
  });

  test("loadEnvironments returns synthetic local default when file is absent", () => {
    const dir = mkdtempSync(join(tmpdir(), "horizon-envs-absent-"));
    const path = join(dir, "environments.toml");
    const loaded = loadEnvironments(path);
    expect(loaded.active).toBe("default");
    expect(loaded.environments).toHaveLength(1);
    expect(loaded.environments[0]).toEqual({
      name: "default",
      kind: "local",
      cell_id: "default",
      endpoint: "http://127.0.0.1:4319",
    });
  });

  test("parses valid table-keyed local default and remote Tailscale HTTPS environments", () => {
    const doc = Bun.TOML.parse(`
active = "jetson"

[environments.default]
kind = "local"
cell_id = "default"
endpoint = "http://127.0.0.1:4319"

[environments.jetson]
kind = "remote"
endpoint = "https://jetson.tailnet-abc.ts.net"
device_id = "device:dev-01"
device_name = "Sam's Phone"
`);
    const parsed = environmentsFromDocument(doc);
    expect(parsed.active).toBe("jetson");
    expect(parsed.environments).toHaveLength(2);
    expect(parsed.environments.find((e) => e.name === "jetson")).toEqual({
      name: "jetson",
      kind: "remote",
      endpoint: "https://jetson.tailnet-abc.ts.net",
      device_id: "device:dev-01",
      device_name: "Sam's Phone",
    });
  });

  test("switchEnvironment switches between local default Cell and remote Cell and persists", () => {
    const dir = mkdtempSync(join(tmpdir(), "horizon-envs-switch-"));
    const path = join(dir, "environments.toml");
    saveEnvironments(path, {
      active: "default",
      environments: [
        { name: "default", kind: "local", cell_id: "default", endpoint: "http://127.0.0.1:4319" },
        {
          name: "lab-server",
          kind: "remote",
          endpoint: "https://lab.tailnet-xyz.ts.net",
          device_id: "device:laptop-1",
          device_name: "Workstation",
        },
      ],
    });

    const switchedRemote = switchEnvironment(path, "lab-server");
    expect(switchedRemote.config.active).toBe("lab-server");
    expect(switchedRemote.current.kind).toBe("remote");
    expect(switchedRemote.current.endpoint).toBe("https://lab.tailnet-xyz.ts.net");
    expect(loadEnvironments(path).active).toBe("lab-server");

    const switchedLocal = switchEnvironment(path, "default");
    expect(switchedLocal.config.active).toBe("default");
    expect(switchedLocal.current.kind).toBe("local");
    expect(switchedLocal.current.cell_id).toBe("default");
    expect(loadEnvironments(path).active).toBe("default");
  });

  test("upsertEnvironment and removeEnvironment manage entries safely", () => {
    const dir = mkdtempSync(join(tmpdir(), "horizon-envs-crud-"));
    const path = join(dir, "environments.toml");
    const added = upsertEnvironment(
      path,
      { name: "prod", kind: "remote", endpoint: "https://prod.tailnet.ts.net", device_name: "Desk" },
      { activate: true },
    );
    expect(added.active).toBe("prod");
    expect(added.environments.map((e) => e.name)).toEqual(["default", "prod"]);

    expect(() => removeEnvironment(path, "prod")).toThrow(EnvironmentConfigError);
    switchEnvironment(path, "default");
    const removed = removeEnvironment(path, "prod");
    expect(removed.environments.map((e) => e.name)).toEqual(["default"]);
  });
});

describe("environments.toml fail-closed security boundary", () => {
  const FORBIDDEN_POLICY_FIELDS = [
    ["world_ref", "world:horizon@sha256:0a10c20d22ee11a184165005a553390e7a45ce0b858773e2220e442eb0cf9d2b"],
    ["world_alias", "horizon"],
    ["operations", []],
    ["settlement", { launcher: ["bwrap"], close_grace_s: 30 }],
    ["capacity", []],
    ["operators", { actors: { "actor:op": "op" } }],
    ["secrets", { mode: "per_launch", path: ".cognate/secret" }],
    ["transports", { connect: "loopback", http: "loopback", gui: "loopback" }],
    ["identity", { source: "os_session", operator_prefix: "os:", agent_prefix: "agent:" }],
    ["policy", { version: "0.1" }],
    ["rules", []],
    ["cep_authority", { enabled: true }],
    ["authority_profile", "rootless_dev"],
    ["deployment_profile", "local_operator"],
    ["socket_path", "/run/godspeed/sea-forge.sock"],
    ["runtime_store", "/tmp/app.sqlite"],
    ["api_key", "sk-secret"],
    ["token", "idt1.secret"],
  ] as const;

  test.each(FORBIDDEN_POLICY_FIELDS)(
    "refuses embedded Cell policy field '%s' inside an environment entry",
    (field, value) => {
      expect(() =>
        environmentsFromDocument({
          active: "default",
          environments: {
            default: {
              kind: "local",
              cell_id: "default",
              [field]: value,
            },
          },
        }),
      ).toThrow(EnvironmentConfigError);
    },
  );

  test.each(FORBIDDEN_POLICY_FIELDS)(
    "refuses embedded Cell policy field '%s' at the top level of environments.toml",
    (field, value) => {
      expect(() =>
        environmentsFromDocument({
          active: "default",
          [field]: value,
          environments: {
            default: { kind: "local", cell_id: "default" },
          },
        }),
      ).toThrow(EnvironmentConfigError);
    },
  );

  test("refuses arbitrary unknown fields inside an entry or top-level", () => {
    expect(() =>
      environmentsFromDocument({
        active: "default",
        extra_stuff: "nope",
        environments: { default: { kind: "local" } },
      }),
    ).toThrow(EnvironmentConfigError);

    expect(() =>
      environmentsFromDocument({
        active: "default",
        environments: { default: { kind: "local", speculative_flag: true } },
      }),
    ).toThrow(EnvironmentConfigError);
  });

  test("loadEnvironments fails closed when file on disk contains Cell policy instead of falling back", () => {
    const dir = mkdtempSync(join(tmpdir(), "horizon-envs-bad-"));
    const path = join(dir, "environments.toml");
    writeFileSync(
      path,
      `
active = "remote-box"

[environments.remote-box]
kind = "remote"
endpoint = "https://box.tailnet.ts.net"
world_ref = "world:horizon@sha256:0a10c20d22ee11a184165005a553390e7a45ce0b858773e2220e442eb0cf9d2b"
`,
      "utf8",
    );
    expect(() => loadEnvironments(path)).toThrow(EnvironmentConfigError);
    expect(readFileSync(path, "utf8")).toContain("world_ref");
  });

  test("refuses non-default local cell_id, multiple local entries, and non-loopback local endpoints", () => {
    expect(() =>
      environmentsFromDocument({
        active: "second",
        environments: { second: { kind: "local", cell_id: "other" } },
      }),
    ).toThrow(/default/);

    expect(() =>
      environmentsFromDocument({
        active: "a",
        environments: {
          a: { kind: "local", cell_id: "default" },
          b: { kind: "local", cell_id: "default" },
        },
      }),
    ).toThrow(EnvironmentConfigError);

    expect(() =>
      environmentsFromDocument({
        active: "default",
        environments: {
          default: { kind: "local", cell_id: "default", endpoint: "https://remote.example.com" },
        },
      }),
    ).toThrow(EnvironmentConfigError);
  });

  test("refuses non-HTTPS remote endpoints, missing remote endpoints, and URLs with credentials", () => {
    expect(() =>
      environmentsFromDocument({
        active: "r",
        environments: { r: { kind: "remote", endpoint: "http://jetson.tailnet.ts.net" } },
      }),
    ).toThrow(/https/i);

    expect(() =>
      environmentsFromDocument({
        active: "r",
        environments: { r: { kind: "remote" } },
      }),
    ).toThrow(EnvironmentConfigError);

    expect(() =>
      environmentsFromDocument({
        active: "r",
        environments: { r: { kind: "remote", endpoint: "https://user:pass@jetson.tailnet.ts.net" } },
      }),
    ).toThrow(EnvironmentConfigError);
  });

  test("refuses active pointing to an unknown environment", () => {
    expect(() =>
      environmentsFromDocument({
        active: "missing",
        environments: { default: { kind: "local", cell_id: "default" } },
      }),
    ).toThrow(EnvironmentConfigError);
  });
});
