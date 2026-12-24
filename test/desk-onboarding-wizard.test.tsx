/** @jsxImportSource react */
/**
 * #148 T12: the one unified first-run wizard in /desk, from a clean Cell into an open Managed Case.
 * Real HTTP routes over a real application; a software authenticator drives the passkey ceremony (live legs NOT_RUN).
 * Maps to the acceptance criteria: 3 steps, at most 5 decisions, well inside 3 minutes, persisted and re-entrant,
 * never shown again once complete, and honest about the steps that have no backend.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSemanticWorld } from "@godspeedai/cognate-domainforge";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { START } from "../src/ui/desk/attention.ts";
import { Desk } from "../src/ui/desk/Desk.tsx";
import type { HomeState } from "../src/ui/desk/model.ts";
import { MAX_DECISIONS } from "../src/ui/desk/wizard-model.ts";
import { loadProjects } from "../src/config/projects.ts";
import { readWizard } from "../src/capabilities/workspace-records.ts";
import { startDeskApp, type DeskApp } from "./support/desk-app.ts";
import { quietIo } from "./support/desk-io.ts";
import { PURPOSE_TEMPLATE, startManagedKeeper, type ManagedKeeper } from "./support/managed-case-keeper.ts";
import { SoftwareAuthenticator } from "./support/remote-authenticator.ts";

let app: DeskApp | undefined;
let keeper: ManagedKeeper | undefined;
afterEach(async () => {
  await app?.stop();
  app = undefined;
  keeper?.stop();
  keeper = undefined;
});

async function start(): Promise<{ readonly projectsPath: string; readonly folder: string }> {
  const root = mkdtempSync(join(tmpdir(), "wizard-"));
  const projectsPath = join(root, "projects.toml");
  const folder = mkdtempSync(join(root, "proj-"));
  keeper = startManagedKeeper();
  app = await startDeskApp({
    projectsPath,
    approvals: { socketPath: keeper.socketPath, service: { actor_id: "cognate-service", role: "service" }, operator: { actor_id: "operator", role: "operator" }, timeoutMs: 1_500 },
  });
  return { projectsPath, folder };
}

const post = (path: string, fields: Record<string, string>): Promise<Response> =>
  fetch(`${app!.base}${path}`, { method: "POST", redirect: "manual", body: new URLSearchParams(fields), headers: { "content-type": "application/x-www-form-urlencoded" } });

const homeOf = async (query = ""): Promise<HomeState> => ((await (await fetch(`${app!.base}/desk/state.json?${query}`)).json()) as { home: HomeState }).home;

async function markup(): Promise<string> {
  const data = await (await fetch(`${app!.base}/desk/state.json`)).json();
  return renderToStaticMarkup(createElement(Desk, { ui: { ...START, data }, dispatch: () => undefined, io: quietIo() }));
}

/** The desk's own enrolment ceremony at the localhost rpId, as the phone-control page runs it. */
async function enrolPasskey(): Promise<void> {
  const authenticator = await new SoftwareAuthenticator().generate();
  const options = await fetch(`${app!.base}/desk/passkey/enroll/options`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  const { ticket, options: o } = (await options.json()) as { ticket: string; options: { challenge: string } };
  const port = new URL(app!.base).port;
  const credential = await authenticator.register({ challenge: o.challenge, origin: `http://localhost:${port}`, rpId: "localhost" });
  const finished = await fetch(`${app!.base}/desk/passkey/enroll/finish`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ticket, credential }) });
  expect(finished.status).toBe(200);
}

describe("#148 unified first-run wizard", () => {
  test("a clean Cell shows the one wizard and not the old checklist", async () => {
    await start();
    const home = await homeOf();
    expect(home.wizard?.visible).toBe(true);
    expect(home.wizard?.current).toBe("identity");
    expect(home.wizard?.steps.map((s) => s.id)).toEqual(["identity", "provider", "project"]);
    const html = await markup();
    expect(html).toContain('id="setup-wizard"');
    expect(html).not.toContain('id="getting-started"');
  });

  test("clean Cell to an open Managed Case: at most 5 decisions, well under 3 minutes, never shown again", async () => {
    const { projectsPath, folder } = await start();
    const started = performance.now();
    let decisions = 0;

    // Step 1: identity (method + Tailscale off), then inline passkey button appears and the real passkey ceremony completes it.
    expect((await post("/desk/wizard/identity", { method: "loopback_passkey" })).headers.get("location")).toBe("/desk");
    decisions += 2;
    expect((await homeOf()).wizard?.current).toBe("identity"); // a choice alone is not an enrolled passkey
    expect(await markup()).toContain("data-wizard-enrol-passkey");
    await enrolPasskey();
    expect((await homeOf()).wizard?.current).toBe("provider");

    // Step 2: model provider -- without Workbench, only skip-to-inspect exists (workbench choice is refused) and the gap is stated.
    expect((await post("/desk/wizard/provider", { choice: "workbench" })).headers.get("location")).toContain("wizard_error=choice");
    expect((await post("/desk/wizard/provider", { choice: "skip_to_inspect" })).status).toBe(303);
    decisions += 1;
    const afterProvider = await homeOf();
    expect(afterProvider.wizard?.current).toBe("project");
    expect(afterProvider.wizard?.gaps.some((g) => g.step === "provider")).toBe(true);

    // Step 3: attach the project; a baseline .sea/world.sea is scaffolded and the wizard completes.
    expect((await post("/desk/wizard/project", { path: folder, name: "default" })).headers.get("location")).toBe("/desk");
    decisions += 1;
    const done = await homeOf();
    expect(done.wizard?.complete).toBe(true);
    expect(done.wizard?.visible).toBe(false);
    expect(done.wizard?.project?.world_path).toBe(".sea/world.sea");
    expect(existsSync(join(folder, ".sea", "world.sea"))).toBe(true);
    const worldSource = readFileSync(join(folder, ".sea", "world.sea"), "utf8");
    expect(worldSource).toContain('@namespace "project.default"');
    const parsedWorld = loadSemanticWorld({ entry: "world.sea", sources: { "world.sea": worldSource }, worldName: "default" });
    expect(parsedWorld.ok).toBe(true);
    expect(loadProjects(projectsPath).projects.map((p) => p.path)).toContain(folder);
    expect(await markup()).not.toContain('id="setup-wizard"');

    // The case (decision 5) opens through the existing case form and the keeper.
    const opened = await post("/desk/case", { purpose: "Ship the fix", template_ref: PURPOSE_TEMPLATE.template_ref });
    expect(opened.headers.get("location")).toBe("/desk#getting-started");
    decisions += 1;
    expect(keeper!.opened()).toBe(1);
    const state = await app!.state();
    expect(state.cases.some((c: { source?: string }) => c.source === "case keeper")).toBe(true);

    expect(decisions).toBeLessThanOrEqual(MAX_DECISIONS);
    const stored = await readWizard(app!.application.runtime.runtime.store, app!.application.caller.tenant, app!.application.caller.actor.id);
    expect(stored.decisions.length + 1).toBeLessThanOrEqual(MAX_DECISIONS);
    expect(performance.now() - started).toBeLessThan(180_000);
  });

  test("an interrupted wizard resumes at the step it stopped on", async () => {
    await start();
    await post("/desk/wizard/identity", { method: "headless_bootstrap", tailscale: "on" });
    const home = await homeOf();
    expect(home.wizard?.identityMethod).toBe("headless_bootstrap");
    expect(home.wizard?.tailscale).toBe(true);
    expect(home.wizard?.current).toBe("identity");
    expect(home.wizard?.gaps.some((g) => g.step === "identity")).toBe(true); // Tailscale asked, no public address: said, not faked
  });

  test("steps cannot be skipped ahead and nothing is recorded as done on a refusal", async () => {
    const { folder } = await start();
    const provider = await post("/desk/wizard/provider", { choice: "skip_to_inspect" });
    expect(provider.headers.get("location")).toContain("wizard_error=identity_first");
    const project = await post("/desk/wizard/project", { path: folder });
    expect(project.headers.get("location")).toContain("wizard_error=provider_first");
    const home = await homeOf();
    expect(home.wizard?.steps.every((s) => !s.done)).toBe(true);
  });

  test("Step 2 offers and accepts connected Workbench provider when available, and stops polling once complete", async () => {
    const root = mkdtempSync(join(tmpdir(), "wizard-wb-"));
    const projectsPath = join(root, "projects.toml");
    const folder = mkdtempSync(join(root, "proj-"));
    let recipientCalls = 0;
    app = await startDeskApp({
      projectsPath,
      disclosure: {
        listRecipients: async () => {
          recipientCalls += 1;
          return {
            available: true,
            recipients: [
              {
                providerId: "local-ollama",
                displayName: "Local Ollama",
                model: "qwen3:8b",
                protocol: "openai-compatible",
                baseURLOrigin: "http://127.0.0.1:11434",
                isCurrent: true,
              },
            ],
          };
        },
        dispatch: async () => ({ ok: false, status: 500, error: "unused", message: "unused" }),
      },
    });
    await post("/desk/wizard/identity", { method: "loopback_passkey" });
    await enrolPasskey();
    const step2 = await homeOf();
    expect(step2.wizard?.current).toBe("provider");
    expect(step2.wizard?.workbenchProvider?.label).toContain("Local Ollama");
    expect(step2.wizard?.gaps.some((g) => g.step === "provider")).toBe(false);
    expect(await markup()).toContain("data-wizard-use-workbench");
    expect((await post("/desk/wizard/provider", { choice: "workbench" })).headers.get("location")).toBe("/desk");
    expect((await homeOf()).wizard?.providerChoice).toBe("workbench");
    expect((await post("/desk/wizard/project", { path: folder, name: "alpha" })).headers.get("location")).toBe("/desk");
    const callsBeforeDoneRead = recipientCalls;
    expect((await homeOf()).wizard?.complete).toBe(true);
    expect(recipientCalls).toBe(callsBeforeDoneRead);
  });
});
