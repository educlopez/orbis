import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DEMO, demoGit } from "./demo.ts";
import { must, run } from "./sh.ts";

/** Main worktree of the repo that contains dir. */
export async function mainWorktree(dir: string): Promise<string> {
  if (DEMO) return dir;
  const out = await must(["git", "-C", dir, "worktree", "list", "--porcelain"]);
  const first = out.split("\n").find((l) => l.startsWith("worktree "));
  if (!first) throw new Error(`orbis: ${dir} is not a git repository`);
  return first.slice("worktree ".length);
}

/** Same layout as the `wt` shell function: <repo>/../<repo>.worktrees/<branch with / as ->. */
export function worktreePath(main: string, branch: string): string {
  return join(dirname(main), `${basename(main)}.worktrees`, branch.replaceAll("/", "-"));
}

async function defaultBranch(main: string): Promise<string> {
  const r = await run(["git", "-C", main, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  if (r.ok && r.stdout) return r.stdout; // e.g. origin/main
  for (const b of ["origin/main", "origin/master"]) {
    if ((await run(["git", "-C", main, "rev-parse", "--verify", "--quiet", b])).ok) return b;
  }
  return "HEAD";
}

/**
 * Create (or reuse) the worktree for a branch. New branches start from the
 * remote default branch after a fetch, so they never inherit local WIP.
 */
export async function ensureWorktree(repo: string, branch: string): Promise<string> {
  if (DEMO) return demoGit.ensureWorktree(repo, branch);
  const main = await mainWorktree(repo);
  const dir = worktreePath(main, branch);
  if (existsSync(dir)) return dir;
  await run(["git", "-C", main, "fetch", "--quiet", "origin"], { timeoutMs: 120_000 });
  const has = async (ref: string) =>
    (await run(["git", "-C", main, "show-ref", "--verify", "--quiet", ref])).ok;
  if (await has(`refs/heads/${branch}`)) {
    await must(["git", "-C", main, "worktree", "add", dir, branch]);
  } else if (await has(`refs/remotes/origin/${branch}`)) {
    await must(["git", "-C", main, "worktree", "add", "--track", "-b", branch, dir, `origin/${branch}`]);
  } else {
    const base = await defaultBranch(main);
    await must(["git", "-C", main, "worktree", "add", "--no-track", "-b", branch, dir, base]);
  }
  return dir;
}

export type RemovalCheck = { ok: true } | { ok: false; reason: string };

/** Same rules as `wt-rm`: no uncommitted changes, and nothing left unpushed. */
export async function canRemoveWorktree(dir: string): Promise<RemovalCheck> {
  if (DEMO) return demoGit.canRemove(dir);
  if (!existsSync(dir)) return { ok: true };
  const status = await must(["git", "-C", dir, "status", "--porcelain"]);
  if (status) return { ok: false, reason: `uncommitted changes:\n${status}` };
  const up = await run(["git", "-C", dir, "rev-parse", "--abbrev-ref", "@{u}"]);
  if (!up.ok) return { ok: false, reason: "branch has no upstream (never pushed)" };
  const ahead = await must(["git", "-C", dir, "rev-list", "--count", "@{u}..HEAD"]);
  if (Number(ahead) > 0) return { ok: false, reason: `${ahead} commit(s) not pushed` };
  return { ok: true };
}

/** Remove a worktree and its local branch. Call canRemoveWorktree first. */
export async function removeWorktree(repo: string, dir: string, branch: string): Promise<void> {
  if (DEMO) return;
  const main = await mainWorktree(repo);
  if (existsSync(dir)) await must(["git", "-C", main, "worktree", "remove", dir]);
  await run(["git", "-C", main, "worktree", "prune"]);
  // Squash merges leave the branch "unmerged" for git; the PR is merged, so force.
  await run(["git", "-C", main, "branch", "-D", branch]);
}
