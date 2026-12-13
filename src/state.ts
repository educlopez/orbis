import { appendFile, mkdir, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { DEMO, demoState } from "./demo.ts";
import type { PullRequest } from "./gh.ts";

export const STATE_DIR = join(
  process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"),
  "orbis",
);
const STATE_FILE = join(STATE_DIR, "state.json");
const EVENTS_FILE = join(STATE_DIR, "events.jsonl");

export type LaunchPhase = "working" | "pr" | "wrapping" | "merged" | "closed" | "cleaned" | "blocked";

export type Launch = {
  key: string; // account:ISSUE-ID
  account: string;
  issueId: string;
  title: string;
  url: string;
  project: string | null;
  team: string;
  repo: string;
  worktree: string;
  branch: string;
  agent: string;
  sessionId: string;
  sessionLabel: string;
  windowId: string;
  agentBlock: string;
  shellBlock: string;
  prBlock?: string;
  pr?: PullRequest;
  phase: LaunchPhase;
  /** The user interrupted the agent with z; z again resumes it. */
  paused?: boolean;
  /** Why cleanup could not run, shown to the user. */
  note?: string;
  /** Environment the agent was started with (from the account's env). */
  env?: Record<string, string>;
  /** The agent's tab no longer exists in Rex (closed, or the server restarted). */
  lost?: boolean;
  /** Launched with a goal: a done condition the agent must prove. */
  goal?: boolean;
  /** No Linear issue behind it: a quick local task. */
  local?: boolean;
  /** The issue is a GitHub issue (the id is repo#123), not a Linear one. */
  provider?: "github";
  /** Dev server port started from orbis in the shell pane. */
  devPort?: number;
  /** When the on-merge instruction was sent to the agent. */
  wrapStartedAt?: string;
  startedAt: string;
  updatedAt: string;
};

export type State = {
  launches: Record<string, Launch>;
  /** Project session label to the Rex session ID orbis created or reused. */
  sessions?: Record<string, string>;
};

export type EventKind =
  | "launch"
  | "pr_opened"
  | "merged"
  | "closed"
  | "cleaned"
  | "cleanup_blocked"
  | "issue_created"
  | "resumed"
  | "handoff"
  | "wrap_up";
export type OrbisEvent = { at: string; kind: EventKind; key: string; detail?: string };

export const keyOf = (account: string, issueId: string) => `${account}:${issueId}`;

export async function loadState(): Promise<State> {
  if (DEMO) return demoState.load();
  const f = Bun.file(STATE_FILE);
  if (!(await f.exists())) return { launches: {} };
  return JSON.parse(await f.text()) as State;
}

export async function saveState(state: State): Promise<void> {
  if (DEMO) return demoState.save(state);
  await mkdir(STATE_DIR, { recursive: true });
  const tmp = `${STATE_FILE}.tmp`;
  await Bun.write(tmp, JSON.stringify(state, null, 2));
  await rename(tmp, STATE_FILE);
}

export async function logEvent(kind: EventKind, key: string, detail?: string): Promise<void> {
  const ev: OrbisEvent = { at: new Date().toISOString(), kind, key, ...(detail ? { detail } : {}) };
  if (DEMO) return demoState.log(ev);
  await mkdir(STATE_DIR, { recursive: true });
  await appendFile(EVENTS_FILE, JSON.stringify(ev) + "\n");
}

export async function readEvents(): Promise<OrbisEvent[]> {
  if (DEMO) return demoState.events();
  const f = Bun.file(EVENTS_FILE);
  if (!(await f.exists())) return [];
  return (await f.text())
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as OrbisEvent);
}
