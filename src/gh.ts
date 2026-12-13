import { DEMO, demoGh } from "./demo.ts";
import { run } from "./sh.ts";

export type PullRequest = {
  number: number;
  url: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  isDraft: boolean;
  title: string;
  /** Filled for open PRs by syncLaunch. */
  checks?: "pass" | "fail" | "pending" | "none";
  review?: string;
  /** The PR body has an image, GIF or video: before/after evidence. */
  media?: boolean;
};

/** Most recent PR whose head is this branch, in any state. */
export async function prForBranch(repoDir: string, branch: string): Promise<PullRequest | null> {
  if (DEMO) return demoGh.prForBranch(branch);
  const r = await run(
    ["gh", "pr", "list", "--head", branch, "--state", "all", "--limit", "1",
      "--json", "number,url,state,isDraft,title"],
    { cwd: repoDir, timeoutMs: 30_000 },
  );
  if (!r.ok) return null;
  const list = JSON.parse(r.stdout || "[]") as PullRequest[];
  return list[0] ?? null;
}

export type PrReview = {
  /** pass: all checks green · fail: one failed · pending: still running · none: no checks. */
  checks: "pass" | "fail" | "pending" | "none";
  /** APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED, or empty when the repo needs no review. */
  review: string;
  media: boolean;
};

type Check = { conclusion?: string | null; status?: string | null; state?: string | null };

/** Checks and review decision of an open PR. */
export async function prReview(repoDir: string, number: number): Promise<PrReview | null> {
  if (DEMO) return demoGh.prReview(number);
  const r = await run(["gh", "pr", "view", String(number), "--json", "statusCheckRollup,reviewDecision,body"], {
    cwd: repoDir,
    timeoutMs: 30_000,
  });
  if (!r.ok) return null;
  const d = JSON.parse(r.stdout || "{}") as { statusCheckRollup?: Check[]; reviewDecision?: string; body?: string };
  return { checks: summarizeChecks(d.statusCheckRollup ?? []), review: d.reviewDecision ?? "", media: hasMedia(d.body ?? "") };
}

/** CheckRun items carry status + conclusion; StatusContext items carry state. */
export function summarizeChecks(list: Check[]): PrReview["checks"] {
  if (!list.length) return "none";
  const bad = ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"];
  if (list.some((c) => bad.includes(c.conclusion ?? "") || bad.includes(c.state ?? ""))) return "fail";
  const done = (c: Check) => (c.status ? c.status === "COMPLETED" : c.state !== "PENDING" && c.state !== "EXPECTED");
  return list.every(done) ? "pass" : "pending";
}

/** Images, GIFs or videos in a PR body (markdown, HTML or GitHub attachment links). */
export function hasMedia(body: string): boolean {
  return /!\[[^\]]*\]\(|<img\s|<video\s|\.(gif|png|jpe?g|webp|mp4|mov|webm)\b|github\.com\/user-attachments\//i.test(body);
}
