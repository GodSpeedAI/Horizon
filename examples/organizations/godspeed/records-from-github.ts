/**
 * Real records of how a repository delivers, as the CSV Horizon reads: bun records-from-github.ts OWNER/REPO [how many].
 * It says what GitHub says and no more. The columns below are my reading of GitHub's words in the terms of the FDE
 * procedure; check that reading before you rely on a finding:
 *   issue opened, when the pull request closes one  -> open-case
 *   pull request opened                             -> move       (an execution actor offers the work)
 *   last required check finished                    -> claim      (an independent program tried it)
 *   pull request merged                             -> dispose    (somebody decided to accept it)
 * GitHub names an account. It cannot tell a person from an agent that uses the same account.
 */
const [repo, many = "40"] = process.argv.slice(2);
if (!repo) { console.error("Usage: bun records-from-github.ts OWNER/REPO [how many]"); process.exit(2); }
const gh = (...args: string[]): unknown => {
  const run = Bun.spawnSync(["gh", ...args, "-R", repo]);
  if (run.exitCode !== 0) { console.error(run.stderr.toString().trim()); process.exit(1); }
  return JSON.parse(run.stdout.toString());
};
interface Check { readonly conclusion?: string; readonly completedAt?: string }
interface Pull { readonly number: number; readonly createdAt: string; readonly mergedAt: string; readonly url: string; readonly author: { readonly login: string }; readonly mergedBy: { readonly login: string } | null; readonly statusCheckRollup: readonly Check[]; readonly closingIssuesReferences: readonly { readonly number: number }[] }
const pulls = gh("pr", "list", "--state", "merged", "--limit", many, "--json", "number,createdAt,mergedAt,url,author,mergedBy,statusCheckRollup,closingIssuesReferences") as readonly Pull[];
const issues = new Map((gh("issue", "list", "--state", "all", "--limit", "500", "--json", "number,createdAt,author,url") as readonly { number: number; createdAt: string; author: { login: string }; url: string }[]).map((i) => [i.number, i]));
const rows = [["record_id", "case_id", "operation", "actor", "role", "at", "outcome", "evidence"]];
for (const p of pulls) {
  const id = `pr-${p.number}`, issue = issues.get(p.closingIssuesReferences[0]?.number ?? -1);
  if (issue) rows.push([`${id}/issue`, id, "open-case", issue.author.login, "FDECaseLead", issue.createdAt, "done", issue.url]);
  rows.push([`${id}/opened`, id, "move", p.author.login, "ExecutionActors", p.createdAt, "done", p.url]);
  // Checks that ended after the merge did not inform it.
  const ended = p.statusCheckRollup.filter((c) => c.completedAt && c.completedAt <= p.mergedAt && (c.conclusion === "SUCCESS" || c.conclusion === "FAILURE")).sort((a, b) => a.completedAt!.localeCompare(b.completedAt!));
  if (ended.length) rows.push([`${id}/checks`, id, "claim", "github-actions", "IndependentObserverVerifier", ended.at(-1)!.completedAt!, ended.some((c) => c.conclusion === "FAILURE") ? "failed" : "done", `${p.url}/checks`]);
  if (p.mergedBy) rows.push([`${id}/merged`, id, "dispose", p.mergedBy.login, "DispositionAuthority", p.mergedAt, "done", p.url]);
}
console.log(rows.map((r) => r.map((v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(",")).join("\n"));
