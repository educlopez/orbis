import { run } from "./sh.ts";

export type PullRequest = {
  number: number;
  url: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  isDraft: boolean;
  title: string;
};

/** Most recent PR whose head is this branch, in any state. */
export async function prForBranch(repoDir: string, branch: string): Promise<PullRequest | null> {
  const r = await run(
    ["gh", "pr", "list", "--head", branch, "--state", "all", "--limit", "1",
      "--json", "number,url,state,isDraft,title"],
    { cwd: repoDir, timeoutMs: 30_000 },
  );
  if (!r.ok) return null;
  const list = JSON.parse(r.stdout || "[]") as PullRequest[];
  return list[0] ?? null;
}
