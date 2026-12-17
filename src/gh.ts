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
  /** Image URLs in the PR body, in order: what the details pane can draw. */
  mediaUrls?: string[];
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
  mediaUrls: string[];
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
  const body = d.body ?? "";
  return { checks: summarizeChecks(d.statusCheckRollup ?? []), review: d.reviewDecision ?? "", media: hasMedia(body), mediaUrls: imageUrls(body) };
}

/** Unified diff of a PR, as gh prints it. */
export async function prDiff(repoDir: string, number: number): Promise<string | null> {
  if (DEMO) return demoGh.prDiff(number);
  const r = await run(["gh", "pr", "diff", String(number), "--color", "never"], { cwd: repoDir, timeoutMs: 30_000, raw: true });
  return r.ok ? r.stdout : null;
}

/** One file of a unified diff: its path and its own patch. */
export type FilePatch = { path: string; patch: string };

/** Splits a multi-file unified diff at each "diff --git" header. */
export function splitDiff(diff: string): FilePatch[] {
  const parts = diff.split(/^(?=diff --git )/m).filter((p) => p.startsWith("diff --git "));
  return parts.map((patch) => {
    const path = patch.match(/^\+\+\+ b\/(.+)$/m)?.[1] ?? patch.match(/^diff --git a\/\S+ b\/(\S+)/)?.[1] ?? "?";
    return { path, patch };
  });
}

/** Image URLs in a PR body: markdown images, <img> tags and bare GitHub attachment links. Videos are left out. */
export function imageUrls(body: string): string[] {
  const urls = [
    ...[...body.matchAll(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)/g)].map((m) => m[1]!),
    ...[...body.matchAll(/<img\s[^>]*src=["'](https?:\/\/[^"']+)["']/gi)].map((m) => m[1]!),
    ...[...body.matchAll(/^\s*(https:\/\/github\.com\/user-attachments\/assets\/[\w-]+)\s*$/gm)].map((m) => m[1]!),
  ];
  return [...new Set(urls)].filter((u) => !/\.(mp4|mov|webm)(\?|$)/i.test(u));
}

let ghToken: Promise<string | null> | undefined;

/**
 * Bytes of an image from a PR body. GitHub attachments of private repos need
 * gh's token; other hosts get no credentials.
 */
export async function fetchImage(url: string): Promise<Uint8Array | null> {
  const github = /^https:\/\/(github\.com|[\w.-]+\.githubusercontent\.com)\//.test(url);
  const headers: Record<string, string> = {};
  if (github) {
    ghToken ??= run(["gh", "auth", "token"], { timeoutMs: 5000 }).then((r) => (r.ok ? r.stdout.trim() : null));
    const token = await ghToken;
    if (token) headers.Authorization = `token ${token}`;
  }
  // GitHub answers with a redirect to a signed storage URL: follow it by hand so the token never leaves GitHub.
  let res = await fetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(15_000) }).catch(() => null);
  const next = res && res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
  if (next) res = await fetch(new URL(next, url), { signal: AbortSignal.timeout(15_000) }).catch(() => null);
  if (!res?.ok || !(res.headers.get("content-type") ?? "").startsWith("image/")) return null;
  return new Uint8Array(await res.arrayBuffer());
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
