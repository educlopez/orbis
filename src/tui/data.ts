import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "../config.ts";
import { callTool, NotConnectedError } from "../linear/mcp.ts";
import { linear, myIssues, type Issue } from "../linear/issues.ts";
import { expandHome } from "../sh.ts";

export type IssueBuckets = { active: Issue[]; backlog: Issue[]; errors: string[]; disconnected: string[] };

/** Issues assigned to me in every account: started + unstarted, and backlog. */
export async function loadIssues(cfg: Config): Promise<IssueBuckets> {
  const out: IssueBuckets = { active: [], backlog: [], errors: [], disconnected: [] };
  await Promise.all(
    Object.keys(cfg.accounts).map(async (account) => {
      try {
        const [started, unstarted, backlog] = await Promise.all([
          myIssues(account, "started"),
          myIssues(account, "unstarted"),
          myIssues(account, "backlog"),
        ]);
        out.active.push(...started, ...unstarted);
        out.backlog.push(...backlog);
      } catch (err) {
        if (err instanceof NotConnectedError) out.disconnected.push(account);
        else out.errors.push(`${account}: ${(err as Error).message}`);
      }
    }),
  );
  const rank = (i: Issue) => (i.statusType === "started" ? 0 : 1);
  out.active.sort((a, b) => rank(a) - rank(b) || b.updatedAt.localeCompare(a.updatedAt));
  out.backlog.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return out;
}

const isRepo = (dir: string) => existsSync(join(dir, ".git"));

/** Git repos up to two levels under the account's roots, skipping *.worktrees. */
export function findRepos(roots: string[]): string[] {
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
  for (const r of roots) walk(expandHome(r), 2);
  return found.sort();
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
