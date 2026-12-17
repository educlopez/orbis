/**
 * Demo mode (ORBIS_DEMO=1): fixture data for screenshots and recordings.
 *
 * Every data-layer seam (Linear, gh, Rex, git, state, usage, inbox, jobs,
 * Keychain, notifications) checks DEMO and answers from here instead. Nothing
 * is read from or written to Linear, GitHub, Rex, git, the Keychain or the
 * orbis config and state folders. State lives in memory for the run.
 *
 * A session launched during the demo plays a short script so one recording
 * can show it end to end: working, needs you, PR with checks, merged, cleaned.
 */
import type { Config } from "./config.ts";
import type { PrReview, PullRequest } from "./gh.ts";
import type { RemovalCheck } from "./git.ts";
import type { Job, Orphan } from "./jobs.ts";
import type { WhoAmI } from "./linear/mcp.ts";
import type { EventKind, Launch, OrbisEvent, State } from "./state.ts";
import type { Usage } from "./usage.ts";

export const DEMO = process.env.ORBIS_DEMO === "1";

/** Seconds into a demo launch at which each step happens. */
const SCRIPT = { needsYou: 4, resumes: 8, prOpens: 10, checksPass: 13, merges: 17 };

const T0 = Date.now();
const ago = (min: number) => new Date(T0 - min * 60_000).toISOString();
const clone = <T>(x: T): T => structuredClone(x);

const PR_TEXT = "Commit, push the branch and open a pull request with `gh pr create`. Do not merge it.";
const CODE = "/Users/dev/code";

// ---------------------------------------------------------------- config

export function demoConfig(): Config {
  return {
    notify: true,
    accounts: {
      acme: {
        workspace: "Acme",
        url: "https://linear.app/acme",
        user: "Sam Rivera",
        agent: "claude",
        pr: PR_TEXT,
        roots: [`${CODE}/acme`],
        repos: { Platform: `${CODE}/acme/platform`, Web: `${CODE}/acme/web` },
      },
      personal: {
        workspace: "Personal",
        url: "https://linear.app/sam-personal",
        user: "Sam Rivera",
        agent: "codex",
        pr: PR_TEXT,
        roots: [`${CODE}/side`],
        repos: { "Reading list": `${CODE}/side/reading-list` },
      },
    },
  };
}

// ---------------------------------------------------------------- Linear

type DemoIssue = {
  account: string;
  id: string;
  title: string;
  description: string;
  statusType: "started" | "unstarted" | "backlog";
  priority: number;
  project: string;
  team: string;
  labels: string[];
  updatedMin: number;
};

const STATUS: Record<DemoIssue["statusType"], string> = { started: "In Progress", unstarted: "Todo", backlog: "Backlog" };

const ISSUES: DemoIssue[] = [
  { account: "acme", id: "ENG-212", title: "Retry failed webhooks with backoff", statusType: "started", priority: 2, project: "Platform", team: "Engineering", labels: ["backend"], updatedMin: 6,
    description: "Webhook deliveries that fail are dropped today. Retry them with exponential backoff (1m, 5m, 30m, 2h), then mark them failed and show it in the dashboard." },
  { account: "acme", id: "ENG-208", title: "Paginate the audit log export", statusType: "started", priority: 3, project: "Platform", team: "Engineering", labels: ["backend"], updatedMin: 12,
    description: "The CSV export times out for workspaces with more than 50k audit events. Stream it in pages of 5k rows." },
  { account: "acme", id: "WEB-91", title: "Empty state for the billing page", statusType: "started", priority: 3, project: "Web", team: "Web", labels: ["design"], updatedMin: 40,
    description: "New workspaces see an empty table on Billing. Add an empty state that explains the free plan and links to the plans page." },
  { account: "personal", id: "SIDE-12", title: "Export the reading list as CSV", statusType: "started", priority: 4, project: "Reading list", team: "Side", labels: [], updatedMin: 30,
    description: "One button on the settings page that downloads every saved article as CSV: title, URL, date added, read or not." },
  { account: "acme", id: "ENG-215", title: "Rate-limit the public search API", statusType: "unstarted", priority: 2, project: "Platform", team: "Engineering", labels: ["backend", "security"], updatedMin: 5,
    description: "Anonymous calls to /api/search have no limit. Cap them at 60 per minute per IP and return 429 with a Retry-After header. Signed-in users keep the current limit." },
  { account: "acme", id: "WEB-94", title: "Keyboard shortcuts in the command bar", statusType: "unstarted", priority: 3, project: "Web", team: "Web", labels: ["frontend"], updatedMin: 120,
    description: "Show each command's shortcut on the right of its row in the command bar, and let ? open the full list." },
  { account: "acme", id: "WEB-97", title: "Dark mode for marketing pages", statusType: "unstarted", priority: 0, project: "Web", team: "Web", labels: ["design"], updatedMin: 60 * 26,
    description: "Follow the system setting on the marketing pages, with the same tokens as the app." },
  { account: "personal", id: "SIDE-15", title: "Fix dates in the RSS feed", statusType: "unstarted", priority: 3, project: "Reading list", team: "Side", labels: [], updatedMin: 60 * 30,
    description: "Feed dates are in local time without an offset; readers show them a day off." },
  { account: "acme", id: "ENG-221", title: "Remove the legacy billing webhook", statusType: "backlog", priority: 4, project: "Platform", team: "Engineering", labels: ["cleanup"], updatedMin: 60 * 50,
    description: "Nothing has called /hooks/billing-v1 since March. Remove the route and its tests." },
  { account: "acme", id: "WEB-102", title: "Audit image sizes on the docs site", statusType: "backlog", priority: 0, project: "Web", team: "Web", labels: ["performance"], updatedMin: 60 * 72,
    description: "Several docs pages ship 2 MB screenshots. List them and convert to AVIF at 2x." },
  { account: "personal", id: "SIDE-18", title: "Try a serif font for article view", statusType: "backlog", priority: 0, project: "Reading list", team: "Side", labels: [], updatedMin: 60 * 120,
    description: "Compare two serif fonts for long reads on the article view." },
];

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const branchOf = (i: DemoIssue) => `${i.id.toLowerCase()}-${slug(i.title)}`.slice(0, 48).replace(/-$/, "");

function rawIssue(i: DemoIssue) {
  return {
    id: i.id,
    uuid: `demo-${i.id}`,
    title: i.title,
    description: i.description,
    url: `https://linear.app/${i.account}/issue/${i.id}`,
    gitBranchName: branchOf(i),
    status: STATUS[i.statusType],
    statusType: i.statusType,
    priority: { value: i.priority },
    project: i.project,
    team: i.team,
    labels: i.labels,
    parentId: null,
    assignee: "Sam Rivera",
    updatedAt: ago(i.updatedMin),
  };
}

type DemoUpdate = { account: string; id: string; type: string; title: string; subtitle: string; issue: string; min: number; read?: boolean };

const UPDATES: DemoUpdate[] = [
  { account: "acme", id: "n1", type: "issueNewComment", title: "ENG-215 Rate-limit the public search API", subtitle: "Maya Chen commented: can we keep signed-in users on the current limit?", issue: "ENG-215", min: 5 },
  { account: "acme", id: "n2", type: "issueAssignedToYou", title: "WEB-94 Keyboard shortcuts in the command bar", subtitle: "Tom Okafor assigned the issue to you", issue: "WEB-94", min: 120 },
  { account: "personal", id: "n3", type: "issueStatusChanged", title: "SIDE-12 Export the reading list as CSV", subtitle: "Moved to In Review", issue: "SIDE-12", min: 60 * 24 },
];

const TEAMS = [
  { id: "team-eng", key: "ENG", name: "Engineering" },
  { id: "team-web", key: "WEB", name: "Web" },
];

let created = 230;

/** Answers for the Linear MCP tools orbis calls, from the fixtures. */
export function demoLinear(account: string, name: string, args: Record<string, unknown>): unknown {
  const mine = ISSUES.filter((i) => i.account === account);
  switch (name) {
    case "whoami": {
      const acc = demoConfig().accounts[account];
      const me: WhoAmI = {
        user: { name: "Sam Rivera", email: "sam@example.com" },
        workspace: { name: acc?.workspace ?? "Acme", url: acc?.url ?? "https://linear.app/acme" },
      };
      return me;
    }
    case "list_issues": {
      if (args.parentId) return { issues: [], hasNextPage: false };
      // Server-side search (ctrl+k): every issue of the workspace, whoever it is assigned to.
      if (typeof args.query === "string") {
        const words = args.query.toLowerCase().split(/\s+/).filter(Boolean);
        const hits = ISSUES.filter(
          (i) => i.account === account && words.every((w) => `${i.id} ${i.title} ${i.description}`.toLowerCase().includes(w)),
        );
        return { issues: hits.map(rawIssue), hasNextPage: false };
      }
      const list = mine.filter((i) => i.statusType === args.state).map(rawIssue);
      return { issues: list, hasNextPage: false };
    }
    case "get_issue": {
      const hit = ISSUES.find((i) => i.id === args.id);
      if (!hit) throw new Error(`Linear get_issue: ${String(args.id)} not found`);
      return rawIssue(hit);
    }
    case "save_issue": {
      if (args.id) {
        const hit = ISSUES.find((i) => i.id === args.id);
        if (hit && (args.state === "In Progress" || args.state === "started")) {
          hit.statusType = "started";
          hit.updatedMin = 0;
        }
        return { id: args.id, identifier: args.id };
      }
      const team = TEAMS.find((t) => t.id === args.team || t.key === args.team) ?? TEAMS[0]!;
      const id = `${team.key}-${++created}`;
      ISSUES.push({
        account, id, title: String(args.title ?? ""), description: String(args.description ?? ""), statusType: "unstarted",
        priority: Number(args.priority ?? 0), project: team.key === "WEB" ? "Web" : "Platform", team: team.name, labels: [], updatedMin: 0,
      });
      return { id, identifier: id };
    }
    case "get_notifications":
      return {
        notifications: UPDATES.filter((u) => u.account === account && !u.read).map((u) => ({
          id: u.id,
          type: u.type,
          title: u.title,
          subtitle: u.subtitle,
          url: `https://linear.app/${account}/issue/${u.issue}`,
          createdAt: ago(u.min),
          readAt: null,
        })),
      };
    case "mark_notification": {
      const hit = UPDATES.find((u) => u.id === args.id);
      if (hit) hit.read = true;
      return {};
    }
    case "list_teams":
      return { teams: TEAMS };
    default:
      return {};
  }
}

// ---------------------------------------------------------------- state and events

type Seed = {
  account: string;
  id: string;
  agent: string;
  phase: Launch["phase"];
  startedMin: number;
  status: string;
  usage: Usage;
  pr?: PullRequest;
  note?: string;
  title?: string;
  project?: string;
};

const SEEDS: Seed[] = [
  { account: "acme", id: "ENG-212", agent: "claude", phase: "working", startedMin: 48, status: "working", usage: { tokens: 410_000, activeMs: 41 * 60_000 } },
  { account: "acme", id: "ENG-208", agent: "codex", phase: "working", startedMin: 95, status: "blocked", usage: { tokens: 270_000, activeMs: 28 * 60_000 } },
  { account: "acme", id: "WEB-91", agent: "claude", phase: "pr", startedMin: 170, status: "idle", usage: { tokens: 150_000, activeMs: 16 * 60_000 },
    pr: { number: 418, url: "https://github.com/acme/web/pull/418", state: "OPEN", isDraft: false, title: "Empty state for the billing page", checks: "pass", review: "APPROVED", media: true } },
  { account: "personal", id: "SIDE-12", agent: "codex", phase: "working", startedMin: 30, status: "idle", usage: { tokens: 60_000, activeMs: 7 * 60_000 } },
  { account: "acme", id: "ENG-199", agent: "claude", phase: "blocked", startedMin: 60 * 26, status: "idle", usage: { tokens: 90_000, activeMs: 9 * 60_000 },
    title: "Cache the pricing lookup", project: "Platform",
    pr: { number: 409, url: "https://github.com/acme/platform/pull/409", state: "MERGED", isDraft: false, title: "Cache the pricing lookup" },
    note: "cleanup skipped: 2 commit(s) not pushed" },
  { account: "acme", id: "ENG-190", agent: "claude", phase: "cleaned", startedMin: 60 * 50, status: "idle", usage: { tokens: 220_000, activeMs: 22 * 60_000 },
    title: "Move session tokens to HttpOnly cookies", project: "Platform" },
  { account: "acme", id: "WEB-88", agent: "codex", phase: "cleaned", startedMin: 60 * 24 * 5, status: "idle", usage: { tokens: 130_000, activeMs: 14 * 60_000 },
    title: "Fix the pricing table on mobile", project: "Web" },
];

const repoOf = (project: string) => (project === "Web" ? `${CODE}/acme/web` : project === "Reading list" ? `${CODE}/side/reading-list` : `${CODE}/acme/platform`);
const wtPath = (repo: string, branch: string) => `${repo}.worktrees/${branch.replaceAll("/", "-")}`;
const labelOf = (project: string) => slug(project);

function seedLaunch(s: Seed): Launch {
  const issue = ISSUES.find((i) => i.id === s.id);
  const title = issue?.title ?? s.title ?? s.id;
  const project = issue?.project ?? s.project ?? "Platform";
  const branch = `${s.id.toLowerCase()}-${slug(title)}`.slice(0, 48).replace(/-$/, "");
  const repo = repoOf(project);
  const k = s.id.toLowerCase();
  return {
    key: `${s.account}:${s.id}`,
    account: s.account,
    issueId: s.id,
    title,
    url: `https://linear.app/${s.account}/issue/${s.id}`,
    project,
    team: issue?.team ?? "Engineering",
    repo,
    worktree: wtPath(repo, branch),
    branch,
    agent: s.agent,
    sessionId: `demo-${labelOf(project)}`,
    sessionLabel: labelOf(project),
    windowId: `w-${k}`,
    agentBlock: `a-${k}`,
    shellBlock: `s-${k}`,
    ...(s.pr ? { pr: s.pr } : {}),
    phase: s.phase,
    ...(s.note ? { note: s.note } : {}),
    startedAt: ago(s.startedMin),
    updatedAt: ago(Math.max(0, s.startedMin - 5)),
  };
}

const state: State = { launches: Object.fromEntries(SEEDS.map((s) => [`${s.account}:${s.id}`, seedLaunch(s)])) };

const ev = (min: number, kind: EventKind, key: string, detail?: string): OrbisEvent => ({ at: ago(min), kind, key, ...(detail ? { detail } : {}) });
const events: OrbisEvent[] = [
  ev(60 * 24 * 5, "launch", "acme:WEB-88", "codex"),
  ev(60 * 24 * 5 - 50, "pr_opened", "acme:WEB-88"),
  ev(60 * 24 * 4, "merged", "acme:WEB-88"),
  ev(60 * 24 * 4, "cleaned", "acme:WEB-88"),
  ev(60 * 50, "launch", "acme:ENG-190", "claude"),
  ev(60 * 49, "pr_opened", "acme:ENG-190"),
  ev(60 * 30, "merged", "acme:ENG-190"),
  ev(60 * 30, "cleaned", "acme:ENG-190"),
  ev(60 * 26, "launch", "acme:ENG-199", "claude"),
  ev(60 * 25, "pr_opened", "acme:ENG-199"),
  ev(170, "launch", "acme:WEB-91", "claude"),
  ev(95, "launch", "acme:ENG-208", "codex"),
  ev(70, "merged", "acme:ENG-199"),
  ev(70, "cleanup_blocked", "acme:ENG-199", "2 commit(s) not pushed"),
  ev(48, "launch", "acme:ENG-212", "claude"),
  ev(40, "pr_opened", "acme:WEB-91"),
  ev(30, "launch", "personal:SIDE-12", "codex"),
];

export const demoState = {
  load: (): State => clone(state),
  save: (s: State) => {
    state.launches = clone(s.launches);
    state.sessions = clone(s.sessions);
  },
  log: (e: OrbisEvent) => void events.push(e),
  events: (): OrbisEvent[] => clone(events),
};

// ---------------------------------------------------------------- live script for new launches

/** Branch to the time it was launched in this demo run. */
const born = new Map<string, number>();
/** Agent block to branch, for agent status. */
const blockBranch = new Map<string, string>();
const prBranch = new Map<number, string>();
const closed = new Set<string>();
let nextPr = 421;

const since = (branch: string) => (Date.now() - (born.get(branch) ?? Date.now())) / 1000;
const seedByBlock = (block: string) => SEEDS.find((s) => `a-${s.id.toLowerCase()}` === block);
const seedByBranch = (branch: string) => Object.values(state.launches).find((l) => l.branch === branch && !born.has(branch));

function scriptedStatus(branch: string): string {
  const t = since(branch);
  if (t < SCRIPT.needsYou) return "working";
  if (t < SCRIPT.resumes) return "blocked";
  if (t < SCRIPT.prOpens) return "working";
  return "idle";
}

let tabs = 0;

export const demoRex = {
  sessions: () => [...new Set(Object.values(state.launches).map((l) => l.sessionLabel))].map((label) => ({ session_id: `demo-${label}`, label })),
  ensureSession: (label: string) => ({ id: `demo-${label}`, created: false }),
  openIssueTab: (sessionId: string, cwd: string) => {
    const n = ++tabs;
    const branch = cwd.split(".worktrees/")[1] ?? `tab-${n}`;
    blockBranch.set(`a-new-${n}`, branch);
    if (!born.has(branch)) born.set(branch, Date.now());
    return { sessionId, windowId: `w-new-${n}`, agentBlock: `a-new-${n}`, shellBlock: `s-new-${n}` };
  },
  agentStatus: (block: string): string | null => {
    const branch = blockBranch.get(block);
    if (branch) return scriptedStatus(branch);
    return seedByBlock(block)?.status ?? null;
  },
  closeWindow: (windowId: string) => void closed.add(windowId),
  windowExists: (windowId: string) => !closed.has(windowId),
};

export const demoGit = {
  ensureWorktree: (repo: string, branch: string) => {
    if (!born.has(branch)) born.set(branch, Date.now());
    return wtPath(repo, branch);
  },
  canRemove: (dir: string): RemovalCheck =>
    dir.includes("eng-199-") ? { ok: false, reason: "2 commit(s) not pushed" } : { ok: true },
};

export const demoGh = {
  prForBranch: (branch: string): PullRequest | null => {
    if (!born.has(branch)) return seedByBranch(branch)?.pr ? { ...seedByBranch(branch)!.pr! } : null;
    const t = since(branch);
    if (t < SCRIPT.prOpens) return null;
    let number = [...prBranch].find(([, b]) => b === branch)?.[0];
    if (!number) {
      number = nextPr++;
      prBranch.set(number, branch);
    }
    const issue = ISSUES.find((i) => branch.startsWith(i.id.toLowerCase() + "-"));
    const repo = issue?.project === "Web" ? "web" : "platform";
    return {
      number,
      url: `https://github.com/acme/${repo}/pull/${number}`,
      state: t < SCRIPT.merges ? "OPEN" : "MERGED",
      isDraft: false,
      title: issue?.title ?? branch,
    };
  },
  prReview: (number: number): PrReview | null => {
    const branch = prBranch.get(number);
    if (!branch) {
      const pr = Object.values(state.launches).find((l) => l.pr?.number === number)?.pr;
      return pr ? { checks: pr.checks ?? "none", review: pr.review ?? "", media: !!pr.media, mediaUrls: [] } : null;
    }
    const pass = since(branch) >= SCRIPT.checksPass;
    return { checks: pass ? "pass" : "pending", review: pass ? "APPROVED" : "REVIEW_REQUIRED", media: true, mediaUrls: [] };
  },
  prDiff: (_number: number): string =>
    `diff --git a/src/billing/Empty.tsx b/src/billing/Empty.tsx
--- a/src/billing/Empty.tsx
+++ b/src/billing/Empty.tsx
@@ -1,5 +1,8 @@
 export function Empty() {
-  return <p>No invoices</p>;
+  return (
+    <EmptyState title="No invoices yet" action="Create invoice" />
+  );
 }
`,
};

// ---------------------------------------------------------------- usage, jobs

export function demoUsage(l: Launch): Usage | null {
  const seed = SEEDS.find((s) => `${s.account}:${s.id}` === l.key);
  if (seed && !born.has(l.branch)) return seed.usage;
  const t = Math.min(since(l.branch), SCRIPT.merges);
  return { tokens: Math.round(6_000 + t * 9_500), activeMs: Math.round(t * 60_000 * 0.9) };
}

export function demoReport(l: Launch): { text: string; at: string } | null {
  if (l.phase === "working" && since(l.branch) < 1) return null;
  return {
    text: `Done with **${l.issueId}**.\n\n- Changed the empty state and its copy\n- Added a test for the \`Empty\` component\n\nThe PR is open; checks are running.`,
    at: new Date().toISOString(),
  };
}

export const demoJobs = (): Job[] => [
  { source: "codex", name: "Weekly dependency check", schedule: "weekly Mon 09:00", status: "active", detail: "Check outdated dependencies in the platform repo and open one PR with safe updates." },
  { source: "launchd", name: "dev.sam.backup-notes", schedule: "daily 02:00", status: "loaded", lastExit: 0, detail: "/Users/dev/bin/backup-notes" },
];

export const demoOrphans = (): Orphan[] => [];
