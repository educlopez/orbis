import { agentCommand } from "./agents.ts";
import type { AccountConfig } from "./config.ts";
import { canRemoveWorktree, ensureWorktree, mainWorktree, removeWorktree } from "./git.ts";
import { prForBranch } from "./gh.ts";
import { issueDetail, setIssueState, type Issue } from "./linear/issues.ts";
import * as rex from "./rex.ts";
import { keyOf, logEvent, type Launch, type State } from "./state.ts";
import { basename } from "node:path";

const MAX_PROMPT_DESCRIPTION = 4000;

export function buildPrompt(issue: Issue, acc: AccountConfig): string {
  const desc = issue.description.length > MAX_PROMPT_DESCRIPTION
    ? issue.description.slice(0, MAX_PROMPT_DESCRIPTION) + "\n…(truncated; read the full issue in Linear)"
    : issue.description;
  return [
    `Work on Linear issue ${issue.id}: ${issue.title}`,
    issue.url,
    "",
    desc || "(no description)",
    "",
    `You are in a dedicated git worktree on branch ${issue.branch}. Stay on this branch.`,
    "orbis manages this Rex session and tab: do not rename the Rex session or the tab.",
    `When the work is done and verified: ${acc.pr}`,
  ].join("\n");
}

export function sessionLabelFor(issue: Issue, repo: string): string {
  return (issue.project ?? basename(repo)).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/**
 * Start work on an issue: worktree, Rex session for the project, tab with the
 * agent and a shell, issue moved to started. Returns the launch record.
 */
export async function launchIssue(opts: {
  state: State;
  issue: Issue;
  acc: AccountConfig;
  repo: string;
  agent?: string;
  background?: boolean;
  /** Re-read the issue from Linear for its full description (default true). */
  fetchDetail?: boolean;
}): Promise<Launch> {
  const { state, acc, repo } = opts;
  const key = keyOf(opts.issue.account, opts.issue.id);
  const existing = state.launches[key];
  if (existing && existing.phase !== "cleaned") {
    if (await rex.windowExists(existing.sessionId, existing.windowId)) {
      if (!opts.background) await rex.focusWindow(existing.sessionId, existing.windowId);
      return existing;
    }
  }
  const issue = opts.fetchDetail === false
    ? opts.issue
    : await issueDetail(opts.issue.account, opts.issue.id).catch(() => opts.issue);
  const agent = opts.agent ?? acc.agent;
  const main = await mainWorktree(repo);
  const worktree = await ensureWorktree(main, issue.branch);
  const sessionLabel = sessionLabelFor(issue, main);
  state.sessions ??= {};
  const session = await rex.ensureSession(sessionLabel, main, state.sessions[sessionLabel]);
  state.sessions[sessionLabel] = session.id;
  const tab = await rex.openIssueTab({
    sessionId: session.id,
    label: `${issue.id} ${issue.title}`.slice(0, 60),
    cwd: worktree,
    agentCmd: agentCommand(agent, buildPrompt(issue, acc)),
    focus: !opts.background,
  });
  const now = new Date().toISOString();
  const launch: Launch = {
    key,
    account: issue.account,
    issueId: issue.id,
    title: issue.title,
    url: issue.url,
    project: issue.project,
    team: issue.team,
    repo: main,
    worktree,
    branch: issue.branch,
    agent,
    sessionId: session.id,
    sessionLabel,
    windowId: tab.windowId,
    agentBlock: tab.agentBlock,
    shellBlock: tab.shellBlock,
    phase: "working",
    startedAt: now,
    updatedAt: now,
  };
  state.launches[key] = launch;
  await logEvent("launch", key, `${agent} in ${worktree}`);
  if (issue.statusType !== "started") {
    await setIssueState(issue.account, issue.id, "In Progress").catch(() =>
      setIssueState(issue.account, issue.id, "started").catch(() => {}),
    );
  }
  return launch;
}

/**
 * Advance one launch: find its PR, show it in a zoomed split when it opens,
 * and clean up once it is merged or closed. Returns true when it changed.
 */
export async function syncLaunch(launch: Launch): Promise<boolean> {
  if (launch.phase === "cleaned") return false;
  const before = JSON.stringify(launch);
  const pr = await prForBranch(launch.repo, launch.branch);
  if (pr) launch.pr = pr;

  if (pr?.state === "OPEN" && launch.phase === "working") {
    launch.phase = "pr";
    await logEvent("pr_opened", launch.key, pr.url);
    if (!launch.prBlock && (await rex.windowExists(launch.sessionId, launch.windowId))) {
      launch.prBlock = await rex
        .openSplitZoomed(launch.sessionId, launch.agentBlock, ["gh", "pr", "view", String(pr.number), "--comments"])
        .catch(() => undefined);
    }
  }

  if (pr && (pr.state === "MERGED" || pr.state === "CLOSED") && launch.phase !== "blocked") {
    const merged = pr.state === "MERGED";
    if (launch.phase !== "merged" && launch.phase !== "closed") {
      await logEvent(merged ? "merged" : "closed", launch.key, pr.url);
    }
    launch.phase = merged ? "merged" : "closed";
    await cleanupLaunch(launch);
  }

  if (JSON.stringify(launch) !== before) {
    launch.updatedAt = new Date().toISOString();
    return true;
  }
  return false;
}

/** Remove worktree, branch and tab, following the wt-rm safety rules. */
export async function cleanupLaunch(launch: Launch, force = false): Promise<void> {
  if (!force) {
    const check = await canRemoveWorktree(launch.worktree);
    if (!check.ok) {
      launch.phase = "blocked";
      launch.note = `cleanup skipped: ${check.reason}`;
      await logEvent("cleanup_blocked", launch.key, check.reason);
      return;
    }
  }
  await rex.closeWindow(launch.sessionId, launch.windowId);
  await removeWorktree(launch.repo, launch.worktree, launch.branch);
  launch.phase = "cleaned";
  launch.note = undefined;
  await logEvent("cleaned", launch.key);
}
