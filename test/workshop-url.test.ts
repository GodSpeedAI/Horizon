// Links a person is shown are built from workshop.url, so a secret written into it must never load.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadConfig } from "../src/config/load.ts";

const base = readFileSync(join(import.meta.dir, "..", "config", "horizon.toml"), "utf8");
const load = (url: string) => {
  const dir = mkdtempSync(join(tmpdir(), "hz-url-"));
  const path = join(dir, "horizon.toml");
  writeFileSync(path, `${base}\n[workshop]\nurl = ${JSON.stringify(url)}\nkey_path = "${join(dir, "k")}"\n`);
  return (loadConfig(path, { readOnly: true }) as { config: { workshop?: { url: string } } }).config.workshop?.url;
};

test("a user name, password, query or fragment in workshop.url is refused at load, without repeating it", () => {
  for (const url of ["http://me:s3cret@127.0.0.1:3290", "http://127.0.0.1:3290/?token=s3cret", "http://127.0.0.1:3290/#s3cret", "http://127.0.0.1:3290/?", "ftp://127.0.0.1/x", "not an address"]) {
    let said = "";
    try {
      load(url);
    } catch (error) {
      said = (error as Error).message;
    }
    expect(said).toContain("workshop.url");
    expect(said).not.toContain("s3cret");
  }
});

test("a plain address is kept as its origin and path", () => {
  expect(load("http://127.0.0.1:3290/")).toBe("http://127.0.0.1:3290");
  expect(load("https://host.example/workbench/")).toBe("https://host.example/workbench");
});
