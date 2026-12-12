// End-to-end check of the session workflow against real git and Rex:
// account env, lost tab and resume, handoff, local task, wrap-up on merge,
// worktrees left behind, and the dev server. No Linear or GitHub writes:
// the agent is a script that prints what it got, and `gh` is a fake on PATH.
// Usage: bun test/e2e-workflow.ts <scratch-dir>
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

const base = process.argv[2];
if (!base) throw new Error("usage: bun test/e2e-workflow.ts <scratch-dir>");
await rm(base, { recursive: true, force: true });
await mkdir(join(base, "bin"), { recursive: true });

// Fake agent: prints its env mark and arguments, then echoes what it is sent.
const agent = join(base, "bin", "agent.sh");
await Bun.write(agent, '#!/bin/sh\necho "MARK=$ORBIS_E2E_MARK"\necho "ARGS=$(printf %s "$*" | head -c 300 | tr "\\n" " ")"\nexec cat\n');
chmodSync(agent, 0o755);
// Fake gh: answers from files the test writes.
const gh = join(base, "bin", "gh");
await Bun.write(gh, `#!/bin/sh\ncase "$2" in list) cat "${base}/gh-list.json" 2>/dev/null || echo "[]";; view) cat "${base}/gh-view.json" 2>/dev/null || echo "{}";; esac\n`);
chmodSync(gh, 0o755);
process.env.PATH = `${join(base, "bin")}:${process.env.PATH}`;
process.env.ORBIS_AGENT_BIN = agent;
process.env.XDG_STATE_HOME = join(base, "state");
delete process.env.ORBIS_AGENT_CMD;

const { cleanupLaunch, launchIssue, localTask, resumeLaunch, syncLaunch } = await import("../src/launch.ts");
const { findOrphans } = await import("../src/jobs.ts");
const { startDevServer, waitForPort } = await import("../src/dev.ts");
const rex = await import("../src/rex.ts");
const { canRemoveWorktree, mainWorktree, removeWorktree } = await import("../src/git.ts");
const { must, run } = await import("../src/sh.ts");
type State = import("../src/state.ts").State;

const origin = join(base, "origin.git");
const repo = join(base, "flow-repo");
await must(["git", "init", "-q", "--bare", "-b", "main", origin]);
await must(["git", "clone", "-q", origin, repo]);
// Like a real dev server: reads PORT and accepts --port.
await Bun.write(join(repo, "server.js"), "require('http').createServer((q, s) => s.end('ok')).listen(process.env.PORT);\n");
await Bun.write(join(repo, "package.json"), JSON.stringify({ name: "flow", private: true, scripts: { dev: "node server.js" } }));
await must(["git", "-C", repo, "add", "."]);
await must(["git", "-C", repo, "commit", "-qm", "init"]);
await must(["git", "-C", repo, "push", "-q", "origin", "HEAD:main"]);
await must(["git", "-C", repo, "remote", "set-head", "origin", "main"]);

const checks: [string, boolean][] = [];
const screen = async (s: string, b: string) => {
  await Bun.sleep(1200);
  return must(["rex", "capture", "-s", s, "-b", b]);
};

const issue = {
  account: "test", id: "TEST-2", uuid: "x", title: "Workflow check",
  description: "demo", url: "https://linear.app/x/issue/TEST-2", branch: "edu/test-2-workflow",
  status: "In Progress", statusType: "started", priority: 0, project: "Orbis Flow E2E", team: "T", updatedAt: "",
  labels: [], parentId: null, assignee: null,
};
const acc = {
  agent: "claude", pr: "Open a pull request.", roots: [base], repos: {},
  env: { ORBIS_E2E_MARK: "~/mark-path" }, preamble: "PREAMBLE-LINE", on_merge: "WRAP-UP-NOW",
};
const state: State = { launches: {} };

// 1. Launch: the account env and the prompt reach the agent.
const l = await launchIssue({ state, issue, acc, repo, background: true, fetchDetail: false, goal: true });
let out = await screen(l.sessionId, l.agentBlock);
checks.push(["env reaches agent", out.includes(`MARK=${process.env.HOME}/mark-path`)]);
checks.push(["preamble first in prompt", out.includes("ARGS=PREAMBLE-LINE")]);
checks.push(["launch remembers env and goal", l.env?.ORBIS_E2E_MARK === `${process.env.HOME}/mark-path` && l.goal === true]);

// 2. Tab closed: sync marks it lost; resume opens a new tab with the agent's resume command.
await rex.closeWindow(l.sessionId, l.windowId);
await syncLaunch(l, acc);
checks.push(["closed tab is lost", l.lost === true]);
const oldWindow = l.windowId;
await resumeLaunch({ state, launch: l, acc, focus: false });
out = await screen(l.sessionId, l.agentBlock);
checks.push(["resume opens a new tab", l.windowId !== oldWindow && (await rex.windowExists(l.sessionId, l.windowId)) && !l.lost]);
checks.push(["resume runs claude --continue", out.includes("ARGS=--continue")]);

// 3. Handoff to another agent: a fresh agent with the handoff prompt, the old tab replaced.
await must(["git", "-C", l.worktree, "commit", "-q", "--allow-empty", "-m", "first step"]);
const beforeHandoff = l.windowId;
await resumeLaunch({ state, launch: l, acc, agent: "codex", focus: false });
out = await screen(l.sessionId, l.agentBlock);
checks.push(["handoff switches agent", l.agent === "codex" && !(await rex.windowExists(l.sessionId, beforeHandoff))]);
checks.push(["handoff prompt names the issue", out.includes("Take over Linear issue TEST-2")]);

// 4. Merged PR with an on-merge instruction: wrap-up first, cleanup once the agent settles.
await must(["git", "-C", l.worktree, "push", "-q", "-u", "origin", issue.branch]);
await Bun.write(join(base, "gh-list.json"), JSON.stringify([{ number: 7, url: "https://x/pull/7", state: "MERGED", isDraft: false, title: "t" }]));
await syncLaunch(l, acc);
out = await screen(l.sessionId, l.agentBlock);
checks.push(["merge sends the wrap-up", l.phase === "wrapping" && out.includes("WRAP-UP-NOW")]);
checks.push(["wrap-up waits before cleanup", existsSync(l.worktree)]);
l.wrapStartedAt = new Date(Date.now() - 2 * 60_000).toISOString();
await syncLaunch(l, acc);
checks.push(["settled agent gets cleaned up", l.phase === "cleaned" && !existsSync(l.worktree)]);

// 5. Open PR: checks and review state land on the launch.
await Bun.write(join(base, "gh-list.json"), "[]");
const local = localTask("test", "Probar la tarea local", "", repo);
const t = await launchIssue({ state, issue: local, acc, repo, background: true, local: true });
checks.push(["local task on task/ branch", t.branch === "task/probar-la-tarea-local" && existsSync(t.worktree) && t.local === true]);
await Bun.write(join(base, "gh-list.json"), JSON.stringify([{ number: 8, url: "https://x/pull/8", state: "OPEN", isDraft: false, title: "t" }]));
await Bun.write(
  join(base, "gh-view.json"),
  JSON.stringify({ statusCheckRollup: [{ status: "COMPLETED", conclusion: "FAILURE" }], reviewDecision: "REVIEW_REQUIRED", body: "![after](x.gif)" }),
);
await syncLaunch(t, acc);
checks.push(["open PR records checks, review and media", t.phase === "pr" && t.pr?.checks === "fail" && t.pr?.review === "REVIEW_REQUIRED" && t.pr?.media === true]);

// 6. Dev server on a free port in the shell pane.
mkdirSync(join(t.worktree, "node_modules"), { recursive: true });
const port = await startDevServer({ sessionId: t.sessionId, shellBlock: t.shellBlock, worktree: t.worktree, taken: new Set() });
const up = await waitForPort(port, 30_000);
if (!up) console.log((await must(["rex", "capture", "-s", t.sessionId, "-b", t.shellBlock])).split("\n").filter(Boolean).slice(-8).join("\n"));
const body = up ? await fetch(`http://localhost:${port}`).then((r) => r.text()).catch(() => "") : "";
checks.push(["dev server answers on its port", body === "ok"]);
await rex.sendKey(t.sessionId, t.shellBlock, "ctrl+c");

// 7. A worktree no session owns shows up as left behind, and is removed only when safe.
const strayDir = join(base, "flow-repo.worktrees", "stray");
await must(["git", "-C", repo, "worktree", "add", "-q", "--no-track", "-b", "stray", strayDir, "origin/main"]);
await must(["git", "-C", strayDir, "commit", "-q", "--allow-empty", "-m", "stray work"]);
const owned = new Set([t.worktree]);
const orphans = await findOrphans([base], owned);
checks.push(["stray worktree found, owned one skipped", orphans.some((o) => o.dir === strayDir) && !orphans.some((o) => o.dir === t.worktree)]);
const unpushed = await canRemoveWorktree(strayDir);
checks.push(["never-pushed worktree is kept", !unpushed.ok]);
await must(["git", "-C", strayDir, "push", "-q", "-u", "origin", "stray"]);
if ((await canRemoveWorktree(strayDir)).ok) await removeWorktree(await mainWorktree(strayDir), strayDir, "stray");
checks.push(["pushed stray worktree removed", !existsSync(strayDir)]);

await cleanupLaunch(t, true);
await run(["rex", "kill", l.sessionId]);
if (t.sessionId !== l.sessionId) await run(["rex", "kill", t.sessionId]);
await Bun.sleep(300);
const leftover = await run(["lsof", "-nP", `-iTCP:${port}`, "-sTCP:LISTEN"]);
checks.push(["no dev server left running", !leftover.stdout]);
for (const [name, ok] of checks) console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
