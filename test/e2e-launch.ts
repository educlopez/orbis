// End-to-end check of launch + cleanup against real git and Rex, with a fake
// issue (no Linear writes) and a scratch repo whose "origin" is a local bare repo.
// Usage: ORBIS_AGENT_CMD="cat" bun test/e2e-launch.ts <scratch-dir>
// The fake agent is `cat`, so text sent to it shows up in its pane.
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { cleanupLaunch, launchIssue } from "../src/launch.ts";
import * as rex from "../src/rex.ts";
import { must } from "../src/sh.ts";
import type { State } from "../src/state.ts";

const base = process.argv[2];
if (!base) throw new Error("usage: bun test/e2e-launch.ts <scratch-dir>");
const origin = join(base, "origin.git");
const repo = join(base, "demo-repo");
await rm(base, { recursive: true, force: true });
await mkdir(base, { recursive: true });
await must(["git", "init", "-q", "--bare", "-b", "main", origin]);
await must(["git", "clone", "-q", origin, repo]);
await Bun.write(join(repo, "README.md"), "demo\n");
await must(["git", "-C", repo, "add", "."]);
await must(["git", "-C", repo, "commit", "-qm", "init"]);
await must(["git", "-C", repo, "push", "-q", "origin", "HEAD:main"]);
await must(["git", "-C", repo, "remote", "set-head", "origin", "main"]);

const issue = {
  account: "test", id: "TEST-1", uuid: "x", title: "Fix the squashed logo",
  description: "demo", url: "https://linear.app/x/issue/TEST-1", branch: "edu/test-1-fix-logo",
  status: "In Progress", statusType: "started", priority: 0, project: "Orbis E2E", team: "T", updatedAt: "",
  labels: [], parentId: null, assignee: null,
};
const acc = { agent: "claude", pr: "Open a pull request.", roots: [], repos: {} };
const state: State = { launches: {} };

const l = await launchIssue({ state, issue, acc, repo, background: true, fetchDetail: false });
const checks: [string, boolean][] = [];
checks.push(["worktree exists", existsSync(l.worktree)]);
checks.push(["worktree on branch", (await must(["git", "-C", l.worktree, "branch", "--show-current"])) === issue.branch]);
checks.push(["session label", (await rex.listSessions()).some((s) => s.session_id === l.sessionId && s.label === "orbis-e2e")]);
checks.push(["tab exists", await rex.windowExists(l.sessionId, l.windowId)]);
checks.push(["two panes", Boolean(l.agentBlock && l.shellBlock)]);

// Relaunch must reuse the tab, not create a second one.
const again = await launchIssue({ state, issue, acc, repo, background: true, fetchDetail: false });
checks.push(["relaunch reuses tab", again.windowId === l.windowId]);

// z (pause/resume) talks to the agent pane: Esc, then a line of text.
await rex.sendKey(l.sessionId, l.agentBlock, "escape");
await rex.sendLine(l.sessionId, l.agentBlock, "Continue where you left off.");
await Bun.sleep(500);
const agentScreen = await must(["rex", "capture", "-s", l.sessionId, "-b", l.agentBlock]);
checks.push(["resume text reaches agent", agentScreen.includes("Continue where you left off.")]);

// S opens a shell split in the issue's tab, in the worktree.
const extra = await rex.splitShell(l.sessionId, l.agentBlock, l.worktree);
await Bun.sleep(500);
const blocks = await must(["rex", "window", "ls", "-s", l.sessionId, "--json"]);
checks.push(["shell split opened", Boolean(extra) && blocks.includes(extra)]);

// Dirty worktree blocks cleanup.
await Bun.write(join(l.worktree, "wip.txt"), "x");
await cleanupLaunch(l);
checks.push(["dirty blocks cleanup", l.phase === "blocked" && existsSync(l.worktree)]);

// Committed and pushed: cleanup removes worktree, branch and tab.
await must(["git", "-C", l.worktree, "add", "."]);
await must(["git", "-C", l.worktree, "commit", "-qm", "wip"]);
await must(["git", "-C", l.worktree, "push", "-q", "-u", "origin", issue.branch]);
await cleanupLaunch(l);
checks.push(["cleanup phase", l.phase === "cleaned"]);
checks.push(["worktree removed", !existsSync(l.worktree)]);
checks.push(["branch deleted", !(await must(["git", "-C", repo, "branch", "--list", issue.branch]))]);
checks.push(["tab closed", !(await rex.windowExists(l.sessionId, l.windowId))]);

await must(["rex", "kill", l.sessionId]);
for (const [name, ok] of checks) console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
