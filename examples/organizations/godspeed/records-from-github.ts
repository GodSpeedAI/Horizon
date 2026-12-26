/**
 * Real records of how a repository delivers, as the CSV Horizon reads: bun records-from-github.ts OWNER/REPO [how many].
 * It says what GitHub says and no more. The columns below are my reading of GitHub's words in the terms of the FDE
 * procedure; check that reading before you rely on a finding:
 *   issue opened, when the pull request closes one  -> open-case
 *   pull request opened                             -> move       (an execution actor offers the work)
 *   last required check finished                    -> claim      (an independent program tried it)
 *   pull request merged                             -> dispose    (somebody decided to accept it)
 * "Required" is what GitHub marks required for that pull request. Where it marks none, every finished check is counted,
 * required or not, so a failed optional one shows as a failed claim; the run says how many records are like that.
 * GitHub names an account. It cannot tell a person from an agent that uses the same account.
 */
export interface Check { readonly __typename: "CheckRun" | "StatusContext"; readonly conclusion?: string | null; readonly completedAt?: string | null; readonly state?: string; readonly createdAt?: string; readonly isRequired?: boolean }
export interface Issue { readonly createdAt: string; readonly url: string; readonly author: { readonly login: string } | null }
export interface Pull { readonly number: number; readonly createdAt: string; readonly mergedAt: string; readonly url: string; readonly author: { readonly login: string } | null; readonly mergedBy: { readonly login: string } | null; readonly checks: readonly Check[] }
/** A check run and a commit status say the same two things in different words. */
const ended = (c: Check): { readonly at: string; readonly failed: boolean } | null => {
  const [at, said] = c.__typename === "StatusContext" ? [c.createdAt, c.state] : [c.completedAt, c.conclusion];
  return at && (said === "SUCCESS" || said === "FAILURE" || said === "ERROR") ? { at, failed: said !== "SUCCESS" } : null;
};
/** The rows for one pull request. `all` says that no check was marked required, so each one was counted. */
export function rowsOf(p: Pull, issue: Issue | null): { readonly rows: readonly string[][]; readonly all: boolean } {
  const id = `pr-${p.number}`, rows: string[][] = [], required = p.checks.filter((c) => c.isRequired);
  if (issue) rows.push([`${id}/issue`, id, "open-case", issue.author?.login ?? "unknown", "FDECaseLead", issue.createdAt, "done", issue.url]);
  rows.push([`${id}/opened`, id, "move", p.author?.login ?? "unknown", "ExecutionActors", p.createdAt, "done", p.url]);
  // Checks that ended after the merge did not inform it.
  const done = (required.length ? required : p.checks).flatMap((c) => ended(c) ?? []).filter((c) => c.at <= p.mergedAt).sort((a, b) => a.at.localeCompare(b.at));
  if (done.length) rows.push([`${id}/checks`, id, "claim", "github-actions", "IndependentObserverVerifier", done.at(-1)!.at, done.some((c) => c.failed) ? "failed" : "done", `${p.url}/checks`]);
  if (p.mergedBy) rows.push([`${id}/merged`, id, "dispose", p.mergedBy.login, "DispositionAuthority", p.mergedAt, "done", p.url]);
  return { rows, all: required.length === 0 && done.length > 0 };
}

const CHECKS = `query($owner:String!,$name:String!,$number:Int!,$endCursor:String){repository(owner:$owner,name:$name){pullRequest(number:$number){commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100,after:$endCursor){pageInfo{hasNextPage endCursor} nodes{__typename ... on CheckRun{conclusion completedAt isRequired(pullRequestNumber:$number)} ... on StatusContext{state createdAt isRequired(pullRequestNumber:$number)}}}}}}}}}}`;

function main(repo: string, many: string): void {
  const gh = (...args: string[]): unknown => {
    const run = Bun.spawnSync(["gh", ...args]);
    if (run.exitCode !== 0) { console.error(run.stderr.toString().trim()); process.exit(1); }
    return JSON.parse(run.stdout.toString());
  };
  const [owner, name] = repo.split("/");
  type Listed = Omit<Pull, "checks"> & { readonly closingIssuesReferences: readonly { readonly url: string }[] };
  type Page = { readonly data: { readonly repository: { readonly pullRequest: { readonly commits: { readonly nodes: readonly { readonly commit: { readonly statusCheckRollup: { readonly contexts: { readonly nodes: readonly Check[] } } | null } }[] } } } } };
  const pulls = gh("pr", "list", "-R", repo, "--state", "merged", "--limit", many, "--json", "number,createdAt,mergedAt,url,author,mergedBy,closingIssuesReferences") as readonly Listed[];
  const rows = [["record_id", "case_id", "operation", "actor", "role", "at", "outcome", "evidence"]];
  let unmarked = 0;
  for (const p of pulls) {
    const pages = gh("api", "graphql", "--paginate", "--slurp", "-f", `query=${CHECKS}`, "-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `number=${p.number}`) as readonly Page[];
    const checks = pages.flatMap((x) => x.data.repository.pullRequest.commits.nodes.flatMap((n) => n.commit.statusCheckRollup?.contexts.nodes ?? []));
    // By its address: the issue a pull request closes may be in another repository, where the number means another issue.
    const closes = p.closingIssuesReferences[0]?.url, issue = closes ? (gh("issue", "view", closes, "--json", "createdAt,author,url") as Issue) : null;
    const made = rowsOf({ ...p, checks }, issue);
    rows.push(...made.rows);
    unmarked += made.all ? 1 : 0;
  }
  if (unmarked) console.error(`${unmarked} of ${pulls.length} pull requests had no check marked required, so every finished check was counted for them.`);
  console.log(rows.map((r) => r.map((v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(",")).join("\n"));
}

if (import.meta.main) {
  const [repo, many = "40"] = process.argv.slice(2);
  if (!repo) { console.error("Usage: bun records-from-github.ts OWNER/REPO [how many]"); process.exit(2); }
  main(repo, many);
}
