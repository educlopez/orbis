import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parse, stringify } from "smol-toml";
import { DEMO, demoConfig } from "./demo.ts";
import { expandHome } from "./sh.ts";

export type AccountConfig = {
  /** Where the issues come from: a Linear workspace (default) or GitHub Issues through gh. */
  kind?: "linear" | "github";
  /** GitHub only: owner/repo or owner entries to watch. Empty watches every issue assigned to you. */
  watch?: string[];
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
  /**
   * Environment for the agent, e.g. CLAUDE_CONFIG_DIR or CODEX_HOME to run this
   * workspace's issues with another login of the same agent.
   */
  env?: Record<string, string>;
  /** Added to the start of every launch prompt, e.g. "read the project notes first". */
  preamble?: string;
  /** Sent to the agent when its PR merges, before orbis cleans up (e.g. a session wrap-up). */
  on_merge?: string;
  /** Goal-mode instruction for launches with G: how to set a verifiable done condition. */
  goal?: string;
};

export const DEFAULT_GOAL =
  "Before writing code, write down a verifiable definition of done for this issue: the tests, checks or commands that must pass, " +
  "including that nothing that works today breaks. Keep working until every one of them passes, and show the output.";

export type Config = {
  /** macOS notifications when an agent needs you, a PR opens or work merges (default on). */
  notify?: boolean;
  /** Upgrade orbis in the background when a new release is out (Homebrew installs only; default on). */
  auto_update?: boolean;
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

export const isGithub = (acc: AccountConfig | undefined) => acc?.kind === "github";

export async function loadConfig(): Promise<Config> {
  if (DEMO) return demoConfig();
  const file = Bun.file(CONFIG_PATH);
  if (!(await file.exists())) return { notify: true, auto_update: true, accounts: {} };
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
  const top = raw as { notify?: boolean; auto_update?: boolean };
  return { notify: top.notify ?? true, auto_update: top.auto_update ?? true, accounts };
}

export async function saveConfig(cfg: Config): Promise<void> {
  if (DEMO) return;
  await mkdir(dirname(CONFIG_PATH), { recursive: true });
  const header =
    "# orbis config. Each account is a Linear workspace or, with kind = \"github\", GitHub Issues; add or remove them in orbis (7 Settings).\n" +
    "# repos maps a Linear project (or team, or GitHub repo) name to a local repo; orbis fills it in when you pick one.\n\n";
  // TOML has no null: drop unset fields (e.g. an empty on_merge) before writing.
  const clean = JSON.parse(JSON.stringify(cfg)) as Record<string, unknown>;
  await Bun.write(CONFIG_PATH, header + stringify(clean) + "\n");
}

/** Repo for an issue: its project first, then its team. Undefined when not mapped yet. */
export function repoFor(acc: AccountConfig, project: string | null, team: string): string | undefined {
  const hit = (project && acc.repos[project]) || acc.repos[team];
  return hit ? expandHome(hit) : undefined;
}
