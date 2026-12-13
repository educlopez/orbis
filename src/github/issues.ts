import type { AccountConfig } from "../config.ts";
import type { Issue } from "../linear/issues.ts";
import { run, type RunResult } from "../sh.ts";

/** Fields asked of `gh search issues`. */
const FIELDS = "number,title,body,url,state,labels,repository,updatedAt,assignees";

export type RawGithubIssue = {
  number: number;
  title: string;
  body?: string;
  url: string;
  state: string; // open | closed
  labels?: Array<{ name: string }>;
  repository: { name: string; nameWithOwner: string };
  updatedAt: string;
  assignees?: Array<{ login: string }>;
};

type Runner = (cmd: string[]) => Promise<RunResult>;
const gh: Runner = (cmd) => run(cmd, { timeoutMs: 30_000 });

/** Branch for an issue: issue-123-short-title. */
export function githubBranch(number: number, title: string): string {
  const slug = title
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40)
    .replace(/-$/, "");
  return slug ? `issue-${number}-${slug}` : `issue-${number}`;
}

/** A GitHub issue in orbis's issue model. The id is repo#123; the project is the repo's name. */
export function toGithubIssue(account: string, r: RawGithubIssue): Issue {
  const open = r.state.toLowerCase() === "open";
  return {
    account,
    id: `${r.repository.name}#${r.number}`,
    uuid: r.url,
    title: r.title,
    description: r.body ?? "",
    url: r.url,
    branch: githubBranch(r.number, r.title),
    status: open ? "Open" : "Closed",
    statusType: open ? "unstarted" : "completed",
    priority: 0,
    project: r.repository.name,
    team: r.repository.nameWithOwner,
    labels: (r.labels ?? []).map((l) => l.name),
    parentId: null,
    assignee: r.assignees?.[0]?.login ?? null,
    updatedAt: r.updatedAt,
    provider: "github",
    repo: r.repository.nameWithOwner,
  };
}

/** Number of a GitHub issue from its orbis id (repo#123). */
export const githubNumber = (id: string) => Number(id.split("#").pop());

/**
 * `gh search issues` calls for the account's watch list: one for all owner/repo
 * entries, one per owner. No entries searches everywhere.
 */
export function searchCalls(watch: string[], extra: string[]): string[][] {
  const base = ["gh", "search", "issues", ...extra, "--json", FIELDS];
  const repos = watch.filter((w) => w.includes("/"));
  const owners = watch.filter((w) => w && !w.includes("/"));
  if (!repos.length && !owners.length) return [base];
  const calls: string[][] = [];
  if (repos.length) calls.push([...base, ...repos.flatMap((r) => ["--repo", r])]);
  for (const o of owners) calls.push([...base, "--owner", o]);
  return calls;
}

async function searchAll(account: string, calls: string[][], runner: Runner): Promise<Issue[]> {
  const out: Issue[] = [];
  const seen = new Set<string>();
  for (const cmd of calls) {
    const r = await runner(cmd);
    if (!r.ok) throw new Error(`gh search issues failed: ${r.stderr || r.stdout}`);
    for (const raw of JSON.parse(r.stdout || "[]") as RawGithubIssue[]) {
      if (seen.has(raw.url)) continue;
      seen.add(raw.url);
      out.push(toGithubIssue(account, raw));
    }
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Open issues assigned to you in the watched repos and owners. */
export function githubIssues(account: string, acc: AccountConfig, runner: Runner = gh): Promise<Issue[]> {
  const calls = searchCalls(acc.watch ?? [], ["--assignee", "@me", "--state", "open", "--limit", "200"]);
  return searchAll(account, calls, runner);
}

/**
 * Keyword search in the watched repos, whoever the issues are assigned to.
 * With nothing watched, only issues you are involved in: all of GitHub is too wide.
 */
export function searchGithub(account: string, acc: AccountConfig, query: string, runner: Runner = gh): Promise<Issue[]> {
  const scope = acc.watch?.length ? [] : ["--involves", "@me"];
  const calls = searchCalls(acc.watch ?? [], [query, "--state", "open", "--limit", "25", ...scope]);
  return searchAll(account, calls, runner);
}

/** gh is installed and logged in. */
export async function ghAuthOk(runner: Runner = gh): Promise<boolean> {
  return (await runner(["gh", "auth", "status"]).catch(() => null))?.ok ?? false;
}

/** Login of the gh user, or null when gh is not logged in. */
export async function ghLogin(runner: Runner = gh): Promise<string | null> {
  const r = await runner(["gh", "api", "user", "--jq", ".login"]).catch(() => null);
  return r?.ok && r.stdout ? r.stdout : null;
}
