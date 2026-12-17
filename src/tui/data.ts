import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { isGithub, type Config } from "../config.ts";
import { githubIssues, searchGithub } from "../github/issues.ts";
import { clonesByRemote, listGhRepos, type Picker } from "../github/repos.ts";
import { callTool, NotConnectedError } from "../linear/mcp.ts";
import { linear, myIssues, searchIssues, type Issue } from "../linear/issues.ts";
import { expandHome } from "../sh.ts";

export type IssueBuckets = { active: Issue[]; backlog: Issue[]; errors: string[]; disconnected: string[] };

/** Issues assigned to me in every account: started, unstarted and triage, and backlog. */
export async function loadIssues(cfg: Config): Promise<IssueBuckets> {
  const out: IssueBuckets = { active: [], backlog: [], errors: [], disconnected: [] };
  await Promise.all(
    Object.keys(cfg.accounts).map(async (account) => {
      try {
        if (isGithub(cfg.accounts[account])) {
          out.active.push(...(await githubIssues(account, cfg.accounts[account]!)));
          return;
        }
        const [started, unstarted, triage, backlog] = await Promise.all([
          myIssues(account, "started"),
          myIssues(account, "unstarted"),
          // Not every team has triage; its absence must not hide the rest.
          myIssues(account, "triage").catch(() => []),
          myIssues(account, "backlog"),
        ]);
        out.active.push(...started, ...unstarted, ...triage);
        out.backlog.push(...backlog);
      } catch (err) {
        if (err instanceof NotConnectedError) out.disconnected.push(account);
        else out.errors.push(`${account}: ${(err as Error).message}`);
      }
    }),
  );
  const rank = (i: Issue) => (i.statusType === "started" ? 0 : i.statusType === "unstarted" ? 1 : 2);
  out.active.sort((a, b) => rank(a) - rank(b) || b.updatedAt.localeCompare(a.updatedAt));
  out.backlog.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return out;
}

/**
 * Server-side search in every account, for issues not assigned to me or not
 * loaded: Linear's list_issues query, and gh search for GitHub accounts.
 */
export async function searchRemote(cfg: Config, query: string): Promise<Issue[]> {
  const found = await Promise.all(
    Object.entries(cfg.accounts).map(([account, acc]) =>
      (isGithub(acc) ? searchGithub(account, acc, query) : searchIssues(account, query)).catch(() => [] as Issue[]),
    ),
  );
  return found.flat();
}

const isRepo = (dir: string) => existsSync(join(dir, ".git"));

/** Git repos up to depth levels (two by default) under the account's roots, skipping *.worktrees. */
export function findRepos(roots: string[], depth = 2): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number) => {
    let entries: string[] = [];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (name.startsWith(".") || name.endsWith(".worktrees") || name === "node_modules") continue;
      const full = join(dir, name);
      try {
        if (!statSync(full).isDirectory()) continue;
      } catch {
        continue;
      }
      if (isRepo(full)) found.push(full);
      else if (depth > 1) walk(full, depth - 1);
    }
  };
  for (const r of roots) {
    const root = expandHome(r);
    if (isRepo(root)) found.push(root);
    else walk(root, depth);
  }
  return found.sort();
}

/**
 * Fill a repo picker: the gh repo list, and the local clones under roots by
 * their remote. Each part updates the picker when it lands.
 */
export function fillPicker(roots: string[], set: (fn: (p: Picker) => Picker) => void): void {
  listGhRepos()
    .then((repos) => set((p) => ({ ...p, repos })))
    .catch((err) => set((p) => ({ ...p, repos: [], error: (err as Error).message })));
  setTimeout(() => void clonesByRemote(findRepos(roots, CLONE_DEPTH)).then((clones) => set((p) => ({ ...p, clones }))), 0);
}

/** Clones are looked for 4 levels down, deeper than the repo list (2): a remote match cannot pick the wrong repo. */
const CLONE_DEPTH = 4;

/** Local clone of owner/repo under roots, matched by its origin remote. */
export async function findClone(roots: string[], nameWithOwner: string): Promise<string | undefined> {
  return (await clonesByRemote(findRepos(roots, CLONE_DEPTH))).get(nameWithOwner.toLowerCase());
}

export type Team = { id: string; key: string; name: string };

export async function listTeams(account: string): Promise<Team[]> {
  const res = await callTool<{ teams: Team[] } | Team[]>(await linear(account), "list_teams", {});
  return Array.isArray(res) ? res : res.teams;
}

/** Create an issue assigned to me in Todo. Returns its identifier. */
export async function createIssue(
  account: string,
  team: string,
  title: string,
  extra: { description?: string; project?: string; priority?: number } = {},
): Promise<string> {
  const res = await callTool<{ id?: string; identifier?: string }>(await linear(account), "save_issue", {
    team,
    title,
    assignee: "me",
    state: "Todo",
    ...(extra.description ? { description: extra.description } : {}),
    ...(extra.project ? { project: extra.project } : {}),
    ...(extra.priority ? { priority: extra.priority } : {}),
  });
  return res.identifier ?? res.id ?? "";
}
