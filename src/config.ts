import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parse, stringify } from "smol-toml";
import { expandHome } from "./sh.ts";

export type AccountConfig = {
  /** Linear workspace name and URL, filled in when the account connects. */
  workspace?: string;
  url?: string;
  /** Linear user the account is logged in as. */
  user?: string;
  /** Agent CLI started for each issue, e.g. "claude" or "codex". */
  agent: string;
  /** What the agent is told to do when the work is ready for review. */
  pr: string;
  /** Folders searched for git repos when an issue's project has no repo yet. */
  roots: string[];
  /** Linear project name (or team name) to local repo path. */
  repos: Record<string, string>;
};

export type Config = {
  /** macOS notifications when an agent needs you, a PR opens or work merges (default on). */
  notify?: boolean;
  accounts: Record<string, AccountConfig>;
};

export const CONFIG_PATH = join(
  process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"),
  "orbis",
  "config.toml",
);

export const PR_PRESETS = [
  {
    label: "Open a PR and leave it for me to review",
    text: "Commit, push the branch and open a pull request with `gh pr create`. Do not merge it.",
  },
  {
    label: "Open a PR and merge it once the checks pass",
    text: "Commit, push the branch and open a pull request with `gh pr create`. Wait for the checks; when they pass, merge it with `gh pr merge --squash --delete-branch`.",
  },
  {
    label: "Only commit, I open the PR myself",
    text: "Commit the work on this branch. Do not push and do not open a pull request.",
  },
] as const;

/** Folders that commonly hold code, for the first-run suggestion. */
export function suggestRoots(): string[] {
  const home = homedir();
  const found = ["Developer", "Code", "code", "Projects", "projects", "src", "dev", "work", "repos", "git"]
    .map((d) => join(home, d))
    .filter((p) => existsSync(p));
  return (found.length ? found : [home]).map((p) => p.replace(home, "~"));
}

export async function loadConfig(): Promise<Config> {
  const file = Bun.file(CONFIG_PATH);
  if (!(await file.exists())) return { notify: true, accounts: {} };
  const raw = parse(await file.text()) as unknown as { accounts?: Record<string, AccountConfig & { pr_flow?: string }> };
  const accounts: Record<string, AccountConfig> = {};
  for (const [name, acc] of Object.entries(raw.accounts ?? {})) {
    // Older configs named a skill in pr_flow; turn it into an instruction.
    const { pr_flow, ...rest } = acc;
    accounts[name] = {
      ...rest,
      agent: acc.agent ?? "claude",
      pr: acc.pr ?? (pr_flow ? `Open the pull request with the ${pr_flow} skill.` : PR_PRESETS[0].text),
      roots: acc.roots ?? [],
      repos: acc.repos ?? {},
    };
  }
  return { notify: (raw as { notify?: boolean }).notify ?? true, accounts };
}

export async function saveConfig(cfg: Config): Promise<void> {
  await mkdir(dirname(CONFIG_PATH), { recursive: true });
  const header =
    "# orbis config. Each account is a Linear workspace; add or remove them in orbis (7 Settings).\n" +
    "# repos maps a Linear project (or team) name to a local repo; orbis fills it in when you pick one.\n\n";
  await Bun.write(CONFIG_PATH, header + stringify(cfg as unknown as Record<string, unknown>) + "\n");
}

/** Repo for an issue: its project first, then its team. Undefined when not mapped yet. */
export function repoFor(acc: AccountConfig, project: string | null, team: string): string | undefined {
  const hit = (project && acc.repos[project]) || acc.repos[team];
  return hit ? expandHome(hit) : undefined;
}
