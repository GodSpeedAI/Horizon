#!/usr/bin/env bun
/**
 * The reference organization, from its procedures to what its people really did.
 *
 *   bun run organization:lifecycle <Workbench checkout> [--out DIR] [--sea-forge <SEA-Forge checkout>]
 *
 * Starts a real Horizon in its own terminal, a real Workbench and a real browser, all with throwaway data, and takes the
 * Millbrook plant (examples/organizations/plant) through seven stages. DomainForge compiles every model. No AI model is
 * called. The script plays the people: it answers questions, types the codes and does the steps, and the plant and its
 * people are invented. What the products answer is not.
 *
 * Departures from the model are planted while the cases run. The last stage must find exactly those: one it misses fails
 * the run, and so does one it makes up.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import type { OrganizationView } from "../src/capabilities/organization.ts";
import type { WorkCase, WorkingInstitution, WorkView } from "../src/capabilities/organization-work.ts";
import { MEASURES } from "../src/domain/organization/simulate.ts";
import { firstScenario, withAssumptions } from "../src/ui/desk/organization/scenario.ts";
import { resolveDomainforgeBin } from "../src/adapters/domainforge-cli.ts";
import { horizonDocument, writeConfig } from "../test/support/config.ts";
import { binary } from "../test/support/desk-browser.ts";

const option = (name: string): string | undefined => { const n = process.argv.indexOf(`--${name}`); return n < 0 ? undefined : process.argv[n + 1]; };
const [checkout] = process.argv.slice(2);
if (!checkout || checkout.startsWith("--")) { console.error("usage: bun run organization:lifecycle <Workbench checkout> [--out DIR] [--sea-forge DIR]"); process.exit(2); }
const ROOT = join(import.meta.dir, ".."), PLANT = join(ROOT, "examples/organizations/plant"), WORKBENCH = resolve(checkout), OUT = resolve(option("out") ?? join(ROOT, "tmp/organization-lifecycle"));
const DOMAINFORGE = resolveDomainforgeBin();
for (const [ok, what] of [[binary, "Chromium"], [Bun.which("script"), "the `script` command"], [spawnSync(DOMAINFORGE, ["project", "--help"], { encoding: "utf8" }).stdout?.includes("institution"), "a DomainForge that reads organizations (set DOMAINFORGE_BIN or HORIZON_DOMAINFORGE_BIN)"]] as const)
  if (!ok) { console.error(`This needs ${what}.`); process.exit(2); }
mkdirSync(OUT, { recursive: true });

const report: string[] = [], result: Record<string, unknown> = {};
const tell = (line: string): void => { report.push(line); console.log(line); };
const stage = (n: number, title: string): void => tell(`\n## ${n}. ${title}\n`);
function must(ok: unknown, what: string): asserts ok { if (!ok) throw new Error(`Not as it should be: ${what}`); }
const same = (got: unknown, want: unknown, what: string): void => must(Bun.deepEquals(got, want), `${what}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);

const root = mkdtempSync(join(tmpdir(), "organization-lifecycle-"));
for (const key of Object.keys(process.env)) if (/^(COGNATE_|SEA_FORGE_|XDG_)/.test(key)) delete process.env[key];
for (const kind of ["DATA", "STATE", "CONFIG", "CACHE"]) process.env[`XDG_${kind}_HOME`] = join(root, `xdg-${kind.toLowerCase()}`);
const { startServer, LOCAL_OPERATOR } = await import(join(WORKBENCH, "src/server.ts"));
const { createClient } = await import(join(WORKBENCH, "node_modules/@godspeedai/cognate-client/src/index.ts"));
const { createRemoteRuntimeService } = await import(join(WORKBENCH, "node_modules/@godspeedai/cognate-protocol-connect/src/index.ts"));
const { connectTransport } = await import(join(WORKBENCH, "node_modules/@godspeedai/cognate-protocol-connect-bun/src/index.ts"));
mkdirSync(join(root, "workbench"));
const workbench = await startServer({ home: join(root, "workbench"), port: 0, devAuth: true });
const operator = createClient({ service: createRemoteRuntimeService(connectTransport(workbench.url), () => workbench.operatorSessionToken), caller: LOCAL_OPERATOR });
mkdirSync(join(root, "work"));
await operator.invoke("workspace.select", { path: join(root, "work") });
await operator.invoke("identity.connectHorizon", {});

const config = await writeConfig(join(root, "horizon.toml"), { ...horizonDocument({ storePath: join(root, "horizon.sqlite"), secretPath: join(root, "launch.secret") }), server: { port: 0, bind_host: "127.0.0.1" }, workshop: { url: workbench.url, key_path: join(root, "secrets/workbench.key") } });
const horizon = Bun.spawn(["script", "-qfec", "bun run src/main.ts", "/dev/null"], { cwd: ROOT, stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, HORIZON_CONFIG: config, HORIZON_SETUP: "", HORIZON_TERMINAL_SOCKET: "", HORIZON_SECRET_FILE: join(root, "launch.secret"), HORIZON_AGENT_KEY_FILE: join(root, "agent.key") } });
let printed = "";
void (async () => { const text = new TextDecoder(); for await (const chunk of horizon.stdout) printed += text.decode(chunk).replaceAll("\r", ""); })();
const until = async (what: RegExp, from = 0): Promise<string> => { for (const end = Date.now() + 60_000; Date.now() < end; await Bun.sleep(50)) { const m = what.exec(printed.slice(from)); if (m) return m[1] ?? m[0]; } throw new Error(`Horizon's terminal never showed ${what}`); };

let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined, failed = true;
try {
  const url = await until(/listening on (http:\S+)/);
  browser = await chromium.launch({ executablePath: binary!, headless: true });
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 1200 } });
  page.setDefaultTimeout(30_000);
  await page.goto(new URL("desk", url).href);
  await page.locator("#pairing-code, .desk").first().waitFor();
  if (await page.locator("#pairing-code").isVisible()) { await page.locator("#pairing-code").fill(await until(/\b([2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4})\b/)); await page.locator("#pairing-code").press("Enter"); }
  await page.locator(".desk").waitFor();

  type Reply = { readonly ok: boolean; readonly message?: string; readonly organization?: OrganizationView; readonly work?: WorkView };
  /** The desk's own requests, sent from the paired page. */
  const post = (place: string, body: Record<string, unknown>): Promise<Reply> => page.evaluate(async ([to, what]) => (await (await fetch(`/desk/organization${to}`, { method: "POST", headers: { "content-type": "application/json" }, body: what })).json()) as Reply, [place, JSON.stringify(body)] as const);
  let o!: OrganizationView, work!: WorkView;
  const take = (r: Reply, what: string): void => { must(r.ok, `${what}: ${r.message}`); if (r.organization) o = r.organization; if (r.work) work = r.work; };
  const change = async (body: Record<string, unknown>): Promise<void> => take(await post("", { id: o.id, expected_rev: o.rev, ...body }), String(body.op));
  const refused = async (sending: Promise<Reply>, why: RegExp, what: string): Promise<string> => { const r = await sending; must(!r.ok && why.test(r.message ?? ""), `${what} should have been refused, and was answered: ${JSON.stringify(r).slice(0, 300)}`); return r.message!; };
  /** Asking is not approving: the first answer is a refusal, a wrong code changes nothing, and the right one is typed in Horizon's own terminal. */
  const approving = async (send: () => Promise<Reply>, what: string): Promise<void> => {
    const from = printed.length;
    await refused(send(), /onfirm/, `${what} without a code`);
    const code = await until(/Code: (\d{6})/, from), wrong = String((Number(code) + 1) % 1_000_000).padStart(6, "0"), tried = printed.length;
    horizon.stdin.write(`${wrong}\n`); horizon.stdin.flush();
    await Bun.sleep(400);
    must(!/Confirmed\./.test(printed.slice(tried)), "a wrong code confirmed something");
    horizon.stdin.write(`${code}\n`); horizon.stdin.flush();
    await until(/Confirmed\./, tried);
    take(await send(), what);
  };
  const look = async (tab: string, name: string, then?: (p: Page) => Promise<unknown>): Promise<void> => {
    await page.reload(); await page.locator(".desk").waitFor();
    await page.getByRole("button", { name: /^Organization/ }).first().click();
    await page.getByRole("button", { name: /Millbrook/ }).first().click();
    await page.getByRole("tab", { name: tab }).click();
    await then?.(page);
    await page.waitForTimeout(600);
    await page.screenshot({ path: join(OUT, `${name}.png`), fullPage: true });
  };

  tell("# The Millbrook plant, from its procedures to what its people did\n\nThe plant, its people and its cases are invented, and a script played the people. Everything else is what Horizon, Workbench and DomainForge answered.");

  stage(1, "Three procedures are read");
  const documents = readdirSync(join(PLANT, "documents")).sort().map((f) => ({ id: f.replace(/\.md$/, ""), title: f, text: readFileSync(join(PLANT, "documents", f), "utf8") }));
  take(await post("", { op: "create", title: "Millbrook plant", namespace: "millbrook-quality", origin: "existing", synthetic: true, documents }), "create");
  const blocking = o.questions.filter((q) => q.blocks);
  tell(`${documents.map((d) => d.id).join(", ")}: ${blocking.length} questions stand in the way of a model, and ${o.questions.length - blocking.length} more are worth knowing.`);
  for (const q of blocking) tell(`- ${q.words}`);
  must(o.draft.compiled.state === "compiled", "the draft does not compile");
  const tooSoon = await refused(post("", { id: o.id, expected_rev: o.rev, op: "approve", world_ref: o.draft.compiled.institution.world_ref }), /Not yet/, "approving with open questions");
  tell(`\nApproving it now is refused: “${tooSoon}”`);
  await look("Documents", "1-documents");

  stage(2, "A person settles what the documents leave open, and approves the model");
  const answers: Record<string, string> = { "contradiction:investigate-root-cause.role": "Process Engineer", "contradiction:execute-approved-disposition.limit": "Within 2 days", "nobody:verify-corrective-action": "Quality Inspector", "nobody:label-held-material": "It is not done here" };
  same(blocking.map((q) => q.id).sort(), Object.keys(answers).sort(), "the questions that block");
  for (const [question, choice] of Object.entries(answers)) { await change({ op: "rule", question, option: choice }); tell(`- ${question}: **${choice}**`); }
  must(o.draft.compiled.state === "compiled" && o.draft.state === "ready", "the settled model is not ready");
  const world = o.draft.compiled.institution.world_ref;
  await approving(() => post("", { id: o.id, expected_rev: o.rev, op: "approve", world_ref: world }), "approval");
  must(o.approved?.version === 1 && o.approved.institution.world_ref === world, "version 1 is not what was approved");
  const model = o.approved.institution;
  tell(`\nApproved as version 1 with a code typed in Horizon's own terminal; without the code, and with a wrong one, nothing was approved.\nIdentity: \`${world}\`\n`);
  tell("| Step | Who | After | Only when | Within |\n| --- | --- | --- | --- | --- |");
  for (const i of model.interactions) tell(`| ${i.id} | ${i.performed_by} | ${i.after.join(", ") || "-"} | ${i.when ?? "-"} | ${i.within_minutes === null ? "-" : `${i.within_minutes / 60} h`} |`);
  for (const [name, text] of [["organization.sea", o.approved.sea], ["institution.json", JSON.stringify(model, null, 2)], ["event-map.json", JSON.stringify(o.approved.event_map, null, 2)]] as const) writeFileSync(join(OUT, name), `${text.trimEnd()}\n`);
  await look("Model", "2-model");

  stage(3, "Alternatives are simulated before anything changes");
  await change({ op: "branch", title: "Investigate at once", why: "The cause is looked for while the material waits", edits: [{ do: "after", step: "investigate-root-cause", after: ["inspect-reported-material"] }] });
  await change({ op: "branch", title: "No approval", why: "Is the approval worth its time?", edits: [{ do: "remove", step: "approve-disposition" }] });
  const scenario = withAssumptions(firstScenario(model, o.branches.map((b) => b.institution)));
  const trial = async (): Promise<OrganizationView["trials"][number]> => { await change({ op: "try", scenario, branches: o.branches.map((b) => b.id) }); return o.trials[0]!; };
  const first = await trial(), again = await trial();
  same(again.results, first.results, "the same scenario with the same seed");
  tell(`${scenario.runs} runs for each arrangement on the same simulated cases. **All ${scenario.assumptions.length} groups of numbers are assumptions**, so this compares arrangements; it does not forecast the plant.\n`);
  tell("| Arrangement | Time to resolve | Closed with a wrong decision |\n| --- | --- | --- |");
  const shown = (r: (typeof first.results)[number], m: "resolution_minutes" | "wrong_released"): string => { const v = r.outcome.measures[m].mean, c = r.against_approved?.find((x) => x.measure === m); return `${MEASURES[m].unit === "minutes" ? `${(v / 60).toFixed(1)} h` : `${(100 * v).toFixed(1)}%`}${c ? ` (${c.verdict})` : ""}`; };
  for (const r of first.results) tell(`| ${r.title} | ${shown(r, "resolution_minutes")} | ${shown(r, "wrong_released")} |`);
  tell("\nRun twice with the same seed, it gives the same numbers. The approved model was kept.");
  must(o.approved!.institution.world_ref === world, "a simulation changed the approved model");
  await look("Alternatives", "3-simulation");

  stage(4, "People take the roles, and cases are worked");
  const people: Record<string, string> = { LineOperator: "O. Lund", QualityInspector: "I. Novak", QualityEngineer: "E. Osei", QualityManager: "M. Brandt", ProcessEngineer: "T. Adeyemi", MaterialsCoordinator: "C. Mori", ShiftSupervisor: "S. Falk" };
  const bindings = (who: Record<string, string>) => model.roles.map((r) => ({ role: r.name, substrate: who[r.name] ? "person" : "unassigned", participant: who[r.name] ?? "", instructions: "", reason: "" }));
  const both = await refused(post("/work", { op: "propose", id: o.id, bindings: bindings({ ...people, QualityInspector: "E. Osei" }) }), /kept apart/, "one person in two roles that must stay apart");
  tell(`With E. Osei as both Quality Engineer and Quality Inspector it cannot be set up: “${both}”`);
  take(await post("/work", { op: "propose", id: o.id, bindings: bindings(people) }), "propose");
  const plant = work.institutions.find((i) => i.institution.status === "proposed")!;
  must(plant.plan.canActivate, `it cannot be started: ${plant.plan.blockers.join("; ")}`);
  const id = plant.institution.institutionId, mine = (): WorkingInstitution => work.institutions.find((i) => i.institution.institutionId === id)!;
  await approving(() => post("/work", { op: "activate", id: o.id, institution: id, digest: plant.institution.digest }), "start");
  must(mine().institution.status === "active", "it did not start");
  tell("\nWith a different inspector it was started, again with a code from the terminal. That approval names exactly these holders.\n");

  const floor: Record<string, string>[] = [];
  const beside = (caseId: string, operation: string, role: string, at = new Date(), actor = people[role]!): void => void floor.push({ record_id: `F${String(floor.length + 1).padStart(3, "0")}`, case_id: caseId, operation, actor, role, at: at.toISOString(), outcome: "done", evidence: operation === "inspect-reported-material" ? "gauge sheet" : "" });
  const open = async (text: string, risk: string): Promise<string> => { const had = new Set(mine().cases.map((c) => c.caseId)); take(await post("/work", { op: "open", id: o.id, institution: id, text, facts: { risk }, done_when: [] }), "open"); return mine().cases.find((c) => !had.has(c.caseId))!.caseId; };
  const the = (caseId: string): WorkCase => mine().cases.find((c) => c.caseId === caseId)!;
  /** Does what waits for a person, until nothing does. `then` may see a step before it is answered, and answer it in its own way. */
  const carry = async (caseId: string, then: (step: string) => { decision?: string; note?: string } | void = () => undefined): Promise<void> => {
    for (const end = Date.now() + 90_000; Date.now() < end; ) {
      const now = the(caseId), step = now.steps.find((s) => s.status === "waiting");
      if (now.status === "done" || now.status === "stopped") return;
      if (step) {
        const own = then(step.interaction) ?? {}, decision = own.decision ?? ["holds", "done"].find((a) => step.answers.includes(a));
        must(decision, `${step.interaction} accepts only ${step.answers.join(", ")}`);
        const note = own.note ?? `${step.interaction} by ${step.participant}`;
        take(await post("/work", { op: "decide", id: o.id, institution: id, case: caseId, step: step.interaction, decision, note, digest: step.digest ?? "" }), `${step.interaction} (${decision})`);
      } else if (now.ready) take(await post("/work", { op: "advance", id: o.id, institution: id, case: caseId, facts: {} }), "advance");
      else { await Bun.sleep(300); work = await page.evaluate(async (q) => (await (await fetch(`/desk/organization/work?id=${q}`)).json()) as WorkView, o.id); }
    }
    throw new Error(`${caseId} did not end: ${JSON.stringify(the(caseId).steps.map((s) => [s.interaction, s.status]))}`);
  };
  const clean = await open("Bore 0.02 mm over on lot 881", "low"), rushed = await open("Cracked weld on lot 902", "high"), phoned = await open("Scratched panels on lot 915", "low"), unfixed = await open("Wrong alloy on lot 920", "low"), helped = await open("Burrs on lot 933", "low");
  await carry(clean);
  await carry(rushed, (step) => { if (step === "approve-disposition") beside(rushed, "execute-approved-disposition", "MaterialsCoordinator"); });
  await carry(phoned, (step) => { if (step === "determine-disposition") beside(phoned, "phone-the-customer", "QualityEngineer"); return step === "inspect-reported-material" ? { note: "" } : undefined; });
  await carry(unfixed, (step) => (step === "verify-corrective-action" ? { decision: "fails", note: "The new lot has the same alloy" } : undefined));
  await carry(helped, (step) => { if (step === "determine-disposition") beside(helped, "inspect-reported-material", "ShiftSupervisor"); });
  // A case that never entered Workbench at all, from the plant's own log, ten days ago.
  const never = "NCR-1099", day = (d: number, h: number): Date => new Date(Date.now() - (10 - d) * 86_400_000 + h * 3_600_000);
  beside(never, "report-nonconforming-material", "LineOperator", day(0, 0)); beside(never, "inspect-reported-material", "QualityInspector", day(0, 2), "E. Osei"); beside(never, "determine-disposition", "QualityEngineer", day(0, 5)); beside(never, "execute-approved-disposition", "MaterialsCoordinator", day(4, 0)); beside(never, "close-case", "QualityManager", day(4, 3));
  const names: Record<string, string> = { [clean]: "lot 881", [rushed]: "lot 902", [phoned]: "lot 915", [unfixed]: "lot 920", [helped]: "lot 933", [never]: never };
  tell("| Case | Risk | In Workbench | Steps done |\n| --- | --- | --- | --- |");
  for (const c of [clean, rushed, phoned, unfixed, helped].map(the)) tell(`| ${names[c.caseId]} | ${c.facts.risk} | ${c.status === "done" ? "finished" : `${c.status}: ${c.reason}`} | ${c.steps.filter((s) => s.status === "done").length} done, ${c.steps.filter((s) => s.status === "skipped").length} not needed |`);
  same([clean, rushed, phoned, unfixed, helped].map((c) => the(c).status), ["done", "done", "done", "stopped", "done"], "how the cases ended");
  must(the(clean).steps.find((s) => s.interaction === "approve-disposition")!.status === "skipped" && the(rushed).steps.find((s) => s.interaction === "approve-disposition")!.status === "done", "the approval did not follow the risk");
  tell("\nThe approval was asked for only on the high-risk lot. The lot whose correction did not hold was stopped, not closed.");
  await look("At work", "4-at-work", (p) => p.locator(".org-case").first().waitFor());

  stage(5, "What was done is set beside the model");
  const log = floor.map((r) => JSON.stringify(r)).join("\n");
  writeFileSync(join(OUT, "floor-log.jsonl"), `${log}\n`);
  // Through the screen, as a person would: choose the file under the cases.
  await look("At work", "4-at-work", async (p) => {
    const answered = p.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/desk/organization/work"));
    await p.getByLabel("Add what another system recorded about them").setInputFiles(join(OUT, "floor-log.jsonl"));
    take(await (await answered).json() as Reply, "records");
    await p.getByText("Set beside the model. Look under Records.").waitFor();
  });
  const seen = o.observed!;
  same([...seen.systems].sort(), ["floor-log", "workbench"], "the systems read");
  /** Every departure that was planted, and nothing else: [kind, about, cases]. */
  const planted: readonly (readonly [string, string, readonly string[], string])[] = [
    ["out-of-order", "execute-approved-disposition", [rushed], "material was moved before the Quality Manager approved"],
    ["undocumented", "phone-the-customer", [phoned], "the engineer phoned the customer, which no document mentions"],
    ["no-evidence", "inspect-reported-material", [phoned], "the inspection was marked done without a measured value"],
    ["did-not-pass", "verify-corrective-action", [unfixed], "the correction did not hold"],
    ["other-role", "inspect-reported-material", [helped], "the Shift Supervisor inspected"],
    ["sent-back", "execute-approved-disposition", [rushed], "moved a second time after the approval"],
    ["sent-back", "inspect-reported-material", [helped], "inspected twice"],
    ["both-sides", "QualityEngineer and QualityInspector", [never], "one person inspected and decided"],
    ["late", "execute-approved-disposition", [never], "moved after four days, two are allowed"],
    ["not-recorded", "investigate-root-cause", [never], "closed without looking for the cause"],
    ["not-recorded", "verify-corrective-action", [never], "closed without verifying"],
    ["cannot-tell", "approve-disposition", [never], "nobody wrote down the risk"],
    ["unfinished", "case", [unfixed], "still open"],
  ];
  const key = (kind: string, about: string, cases: readonly string[]): string => `${kind} | ${about} | ${cases.map((c) => names[c] ?? c).sort().join(", ")}`;
  const found = seen.findings.map((f) => key(f.kind, f.about, f.cases)), wanted = planted.map(([kind, about, cases]) => key(kind, about, cases));
  const missed = wanted.filter((k) => !found.includes(k)), invented = found.filter((k) => !wanted.includes(k));
  Object.assign(result, { world_ref: world, planted: wanted, found, missed, invented });
  must(missed.length + invented.length === 0, `the analysis differs from what was planted\n  missed   ${missed.join("\n           ")}\n  made up  ${invented.join("\n           ")}`);
  tell(`${seen.events} records of ${seen.cases} cases, from Workbench and from the plant's own log. ${planted.length} departures were planted; **${found.length} were found, none was missed and none made up**. The clean lot has no finding.\n`);
  tell("| Case | What was planted | What Horizon said |\n| --- | --- | --- |");
  for (const [kind, about, cases, why] of planted) tell(`| ${cases.map((c) => names[c]).join(", ")} | ${why} | ${seen.findings.find((f) => key(f.kind, f.about, f.cases) === key(kind, about, cases))!.words} |`);
  must(o.approved!.version === 1 && o.approved!.institution.world_ref === world, "the records changed the model");
  tell("\nThe model is unchanged: records never rewrite it.");
  await look("Records", "5-deviations");

  stage(6, "The organization answers, and what came before stays as it was");
  await change({ op: "branch", title: "Tell the customer", why: "Engineers already phone the customer; the procedure should say so", edits: [{ do: "add", step: "tell-the-customer", role: "Quality Engineer", kind: "work", after: ["determine-disposition"], reviews: null, when: null, result: "Customer Notice" }] });
  const told = o.branches.find((b) => b.title === "Tell the customer")!;
  await change({ op: "try", scenario: withAssumptions(firstScenario(model, [told.institution])), branches: [told.id] });
  const cost = o.trials[0]!.results[1]!.against_approved!.find((c) => c.measure === "resolution_minutes")!;
  await approving(() => post("", { id: o.id, expected_rev: o.rev, op: "adopt", branch: told.id, world_ref: told.institution.world_ref }), "adoption");
  must(Number(o.approved!.version) === 2 && o.approved!.institution.interactions.some((i) => i.id === "tell-the-customer"), "version 2 has no such step");
  same(o.earlier.map((e) => [e.version, e.world_ref, e.institution.interactions.length]), [[1, world, model.interactions.length]], "version 1, kept whole");
  work = await page.evaluate(async (q) => (await (await fetch(`/desk/organization/work?id=${q}`)).json()) as WorkView, o.id);
  must(mine().institution.worldRef === world && mine().cases.length === 5, "the cases left their version");
  tell(`Engineers phoned the customer and no procedure said so. The new step was tried first (time to resolve: ${cost.verdict}), then adopted as version 2 with a code. Version 1 is kept whole, and the five cases still belong to it.\nIdentity: \`${o.approved!.institution.world_ref}\``);
  await look("Model", "6-version-2");

  stage(7, "SEA-Forge reports the same organization's work under an approved binding");
  const forge = option("sea-forge");
  if (!forge) tell("Not run. Give `--sea-forge <checkout>` to include it.");
  else {
    const ran = spawnSync("cargo", ["test", "-p", "sea-forge-server", "--test", "institution_conformance", "--", "--ignored", "--exact", "any_approved_organization_is_reported_in_its_own_terms"], { cwd: resolve(forge), encoding: "utf8", env: { ...process.env, SEA_FORGE_INSTITUTION: OUT } });
    must(ran.status === 0 && /1 passed/.test(ran.stdout), `SEA-Forge refused it:\n${`${ran.stdout}\n${ran.stderr}`.slice(-2500)}`);
    tell(`For each of the ${model.interactions.length} steps of version 1: one person proposed what SEA-Forge's records mean, was refused when approving it, another person approved it, and every event then named this organization and that step. This ran in SEA-Forge's test harness, not in the running service.`);
  }
  failed = false;
} catch (error) {
  tell(`\n**Stopped.** ${error instanceof Error ? error.message : String(error)}`);
} finally {
  Object.assign(result, { ok: !failed });
  writeFileSync(join(OUT, "REPORT.md"), `${report.join("\n")}\n`);
  writeFileSync(join(OUT, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
  await browser?.close();
  horizon.kill(); await horizon.exited;
  await workbench.stop?.();
  rmSync(root, { recursive: true, force: true });
}
console.log(`\n${failed ? "FAILED" : "PASSED"}. Report and pictures: ${OUT}`);
process.exit(failed ? 1 : 0);
