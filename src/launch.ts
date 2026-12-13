import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { agentCommand, agentHome, AGENTS, latestCodexSession, resumeCommand } from "./agents.ts";
import { DEFAULT_GOAL, type AccountConfig } from "./config.ts";
import { canRemoveWorktree, ensureWorktree, mainWorktree, removeWorktree } from "./git.ts";
import { prForBranch, prReview } from "./gh.ts";
import { githubNumber } from "./github/issues.ts";
import { issueDetail, setIssueState, type Issue } from "./linear/issues.ts";
import * as rex from "./rex.ts";
import { expandHome, run } from "./sh.ts";
import { keyOf, logEvent, type Launch, type State } from "./state.ts";

const MAX_PROMPT_DESCRIPTION = 4000;
/** After the on-merge instruction, wait at least this long before cleaning up... */
const WRAP_MIN_MS = 60_000;
/** ...and at most this long, even if the agent never goes idle. */
const WRAP_MAX_MS = 30 * 60_000;

export function buildPrompt(issue: Issue, acc: AccountConfig, opts: { goal?: boolean; local?: boolean } = {}): string {
  const desc = issue.description.length > MAX_PROMPT_DESCRIPTION
    ? issue.description.slice(0, MAX_PROMPT_DESCRIPTION) + "\n…(truncated; read the full issue in Linear)"
    : issue.description;
  return [
    ...(acc.preamble ? [acc.preamble, ""] : []),
    opts.local
      ? `Task: ${issue.title}`
      : issue.provider === "github"
        ? `Work on GitHub issue ${issue.repo ?? issue.team}#${githubNumber(issue.id)}: ${issue.title}`
        : `Work on Linear issue ${issue.id}: ${issue.title}`,
    ...(issue.url ? [issue.url] : []),
    "",
    desc || "(no description)",
    "",
    `You are in a dedicated git worktree on branch ${issue.branch}. Stay on this branch.`,
    "orbis manages this Rex session and tab: do not rename the Rex session or the tab.",
    ...(opts.goal ? ["", `Goal mode: ${acc.goal ?? DEFAULT_GOAL}`] : []),
    `When the work is done and verified: ${acc.pr}`,
    ...(issue.provider === "github" ? [closesLine(issue.id)] : []),
  ].join("\n");
}

/** GitHub closes the issue when a PR whose body says "Fixes #123" merges. */
const closesLine = (id: string) =>
  `In the pull request body, include the line "Fixes #${githubNumber(id)}" so GitHub closes the issue when the PR merges.`;

export function sessionLabelFor(project: string | null, repo: string): string {
  return (project ?? basename(repo)).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/** The account's env with ~ expanded, ready for Rex. */
export function agentEnv(acc: AccountConfig): Record<string, string> {
  return Object.fromEntries(Object.entries(acc.env ?? {}).map(([k, v]) => [k, expandHome(v)]));
}

async function openTab(opts: {
  state: State;
  project: string | null;
  repoMain: string;
  label: string;
  cwd: string;
  cmd: string[];
  env: Record<string, string>;
  focus: boolean;
}) {
  const sessionLabel = sessionLabelFor(opts.project, opts.repoMain);
  opts.state.sessions ??= {};
  const session = await rex.ensureSession(sessionLabel, opts.repoMain, opts.state.sessions[sessionLabel]);
  opts.state.sessions[sessionLabel] = session.id;
  const tab = await rex.openIssueTab({
    sessionId: session.id,
    label: opts.label.slice(0, 60),
    cwd: opts.cwd,
    agentCmd: opts.cmd,
    focus: opts.focus,
    env: opts.env,
  });
  return { sessionLabel, tab };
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
  goal?: boolean;
  /** No Linear issue behind it (a quick local task). */
  local?: boolean;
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
  const github = opts.issue.provider === "github";
  // GitHub search results already carry the full body; only Linear needs a second read.
  const issue = opts.fetchDetail === false || opts.local || github
    ? opts.issue
    : await issueDetail(opts.issue.account, opts.issue.id).catch(() => opts.issue);
  const agent = opts.agent ?? acc.agent;
  const env = agentEnv(acc);
  const main = await mainWorktree(repo);
  const worktree = await ensureWorktree(main, issue.branch);
  const { sessionLabel, tab } = await openTab({
    state,
    project: issue.project,
    repoMain: main,
    label: `${opts.local ? "" : `${issue.id} `}${issue.title}`,
    cwd: worktree,
    cmd: agentCommand(agent, buildPrompt(issue, acc, { goal: opts.goal, local: opts.local })),
    env,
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
    sessionId: tab.sessionId,
    sessionLabel,
    windowId: tab.windowId,
    agentBlock: tab.agentBlock,
    shellBlock: tab.shellBlock,
    phase: "working",
    ...(Object.keys(env).length ? { env } : {}),
    ...(opts.goal ? { goal: true } : {}),
    ...(opts.local ? { local: true } : {}),
    ...(github ? { provider: "github" as const } : {}),
    startedAt: now,
    updatedAt: now,
  };
  state.launches[key] = launch;
  await logEvent("launch", key, `${agent} in ${worktree}${opts.goal ? " (goal)" : ""}`);
  if (!opts.local && !github && issue.statusType !== "started") {
    await setIssueState(issue.account, issue.id, "In Progress").catch(() =>
      setIssueState(issue.account, issue.id, "started").catch(() => {}),
    );
  }
  return launch;
}

/** A quick task with no Linear issue: branch task/<slug>, same worktree and tab flow. */
export function localTask(account: string, title: string, description: string, repo: string): Issue {
  const slug = title.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
  const id = `T-${Date.now().toString(36).slice(-5).toUpperCase()}`;
  return {
    account,
    id,
    uuid: "",
    title,
    description,
    url: "",
    status: "Local",
    statusType: "started",
    priority: 0,
    project: basename(repo),
    team: "local",
    branch: `task/${slug || id.toLowerCase()}`,
    updatedAt: new Date().toISOString(),
    labels: [],
    parentId: null,
    assignee: null,
  };
}

/** Newest transcript the agent wrote in this worktree, for a handoff. */
export function transcriptPath(l: Launch): string | null {
  const env = l.env ?? {};
  const newest = (files: string[]) =>
    files.filter((f) => existsSync(f)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0] ?? null;
  if (l.agent === "claude") {
    const dir = join(agentHome("claude", env), "projects", l.worktree.replace(/[^A-Za-z0-9]/g, "-"));
    return existsSync(dir) ? newest(readdirSync(dir).filter((f) => f.endsWith(".jsonl")).map((f) => join(dir, f))) : null;
  }
  if (l.agent === "codex") {
    const id = latestCodexSession(l.worktree, env);
    if (!id) return null;
    const root = join(agentHome("codex", env), "sessions");
    const r = Bun.spawnSync(["find", root, "-name", `*${id}.jsonl`]);
    return new TextDecoder().decode(r.stdout).trim().split("\n")[0] || null;
  }
  if (l.agent === "grok") {
    const dir = join(agentHome("grok"), "sessions", encodeURIComponent(l.worktree));
    return existsSync(dir) ? newest(readdirSync(dir).map((s) => join(dir, s, "chat_history.jsonl"))) : null;
  }
  return null;
}

/** First message for an agent taking over work another agent started. */
export async function handoffPrompt(l: Launch, acc: AccountConfig, issue?: Issue): Promise<string> {
  const git = async (args: string[]) => (await run(["git", "-C", l.worktree, ...args])).stdout;
  const [log, status, stat] = await Promise.all([
    git(["log", "--oneline", "-20", "@{u}..HEAD"]).then((x) => x || git(["log", "--oneline", "-10"])),
    git(["status", "--short"]),
    git(["diff", "--stat", "HEAD"]),
  ]);
  const transcript = transcriptPath(l);
  const from = AGENTS[l.agent]?.label ?? l.agent;
  return [
    ...(acc.preamble ? [acc.preamble, ""] : []),
    l.local
      ? `Take over this task: ${l.title}`
      : `Take over ${l.provider === "github" ? "GitHub" : "Linear"} issue ${l.issueId}: ${l.title}`,
    ...(l.url ? [l.url] : []),
    ...(issue?.description ? ["", issue.description.slice(0, MAX_PROMPT_DESCRIPTION)] : []),
    "",
    `${from} started this work in this worktree (branch ${l.branch}) and stopped. Continue from where it left off; do not start over.`,
    ...(transcript ? [`Its conversation is in ${transcript}: read the last part of it first to see what it was doing and what was left.`] : []),
    "",
    "Commits on this branch:",
    log || "(none yet)",
    "",
    "Uncommitted changes:",
    status || "(none)",
    ...(stat ? ["", stat] : []),
    "",
    "orbis manages this Rex session and tab: do not rename the Rex session or the tab.",
    `When the work is done and verified: ${acc.pr}`,
    ...(l.provider === "github" ? [closesLine(l.issueId)] : []),
  ].join("\n");
}

/**
 * Reopen a session whose tab is gone: a new tab in the same worktree with the
 * agent's own resume command. With another agent, start it with a handoff.
 */
export async function resumeLaunch(opts: {
  state: State;
  launch: Launch;
  acc: AccountConfig;
  agent?: string;
  issue?: Issue;
  focus?: boolean;
}): Promise<Launch> {
  const l = opts.launch;
  if (!existsSync(l.worktree)) throw new Error(`worktree is gone: ${l.worktree}`);
  const agent = opts.agent ?? l.agent;
  const handoff = agent !== l.agent;
  // A handoff may switch login too (the account's env); a resume keeps the one that holds the conversation.
  const env = handoff ? agentEnv(opts.acc) : (l.env ?? agentEnv(opts.acc));
  const cmd = handoff
    ? agentCommand(agent, await handoffPrompt(l, opts.acc, opts.issue))
    : resumeCommand(agent, l.worktree, env);
  // One tab per issue: an old tab still open (e.g. the agent hit its limit) makes way for the new one.
  if (await rex.windowExists(l.sessionId, l.windowId)) await rex.closeWindow(l.sessionId, l.windowId);
  const { sessionLabel, tab } = await openTab({
    state: opts.state,
    project: l.project,
    repoMain: l.repo,
    label: `${l.local ? "" : `${l.issueId} `}${l.title}`,
    cwd: l.worktree,
    cmd,
    env,
    focus: opts.focus ?? true,
  });
  Object.assign(l, {
    agent,
    sessionId: tab.sessionId,
    sessionLabel,
    windowId: tab.windowId,
    agentBlock: tab.agentBlock,
    shellBlock: tab.shellBlock,
    prBlock: undefined,
    lost: false,
    paused: false,
    devPort: undefined,
    updatedAt: new Date().toISOString(),
  });
  if (Object.keys(env).length) l.env = env;
  else delete l.env;
  await logEvent(handoff ? "handoff" : "resumed", l.key, handoff ? `to ${agent}` : agent);
  return l;
}

/**
 * Advance one launch: notice a lost tab, find its PR and its review state,
 * show it in a zoomed split when it opens, run the on-merge instruction and
 * clean up once it is merged or closed. Returns true when it changed.
 */
export async function syncLaunch(launch: Launch, acc?: AccountConfig): Promise<boolean> {
  if (launch.phase === "cleaned") return false;
  const before = JSON.stringify(launch);
  const tabAlive = await rex.windowExists(launch.sessionId, launch.windowId);
  launch.lost = tabAlive ? undefined : true;
  if (!launch.lost) delete launch.lost;

  const pr = await prForBranch(launch.repo, launch.branch);
  if (pr) launch.pr = { ...launch.pr, ...pr };

  if (pr?.state === "OPEN") {
    const review = await prReview(launch.repo, pr.number).catch(() => null);
    if (review && launch.pr) Object.assign(launch.pr, review);
    if (launch.phase === "working") {
      launch.phase = "pr";
      await logEvent("pr_opened", launch.key, pr.url);
      if (!launch.prBlock && tabAlive) {
        launch.prBlock = await rex
          .openSplitZoomed(launch.sessionId, launch.agentBlock, ["gh", "pr", "view", String(pr.number), "--comments"])
          .catch(() => undefined);
      }
    }
  }

  if (pr && (pr.state === "MERGED" || pr.state === "CLOSED") && launch.phase !== "blocked") {
    const merged = pr.state === "MERGED";
    if (launch.phase !== "merged" && launch.phase !== "closed" && launch.phase !== "wrapping") {
      await logEvent(merged ? "merged" : "closed", launch.key, pr.url);
    }
    if (merged && acc?.on_merge && !launch.wrapStartedAt && tabAlive) {
      await rex.sendLine(launch.sessionId, launch.agentBlock, acc.on_merge);
      launch.phase = "wrapping";
      launch.wrapStartedAt = new Date().toISOString();
      await logEvent("wrap_up", launch.key);
    } else if (launch.phase === "wrapping") {
      const waited = Date.now() - Date.parse(launch.wrapStartedAt ?? launch.updatedAt);
      const status = tabAlive ? await rex.agentStatus(launch.sessionId, launch.agentBlock) : "gone";
      const settled = status !== "working" && status !== "blocked";
      if (!tabAlive || waited > WRAP_MAX_MS || (waited > WRAP_MIN_MS && settled)) {
        launch.phase = "merged";
        await cleanupLaunch(launch);
      }
    } else {
      launch.phase = merged ? "merged" : "closed";
      await cleanupLaunch(launch);
    }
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
  launch.lost = undefined;
  await logEvent("cleaned", launch.key);
}
