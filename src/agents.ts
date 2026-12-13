import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { DEMO } from "./demo.ts";
import { expandHome, home } from "./sh.ts";

/**
 * Agent CLIs orbis can start in a tab. Each takes the first prompt on its
 * command line and stays interactive afterwards (checked against each CLI's
 * --help: claude, codex, grok and cursor-agent take it as a positional
 * argument, opencode as --prompt).
 *
 * resume: arguments that reopen the agent's last conversation in the current
 * folder (each worktree is its own folder, so "last in this folder" is the
 * issue's conversation). Checked against each CLI's --help on 2026-12-12.
 */
export const AGENTS: Record<
  string,
  { label: string; args: (prompt: string) => string[]; resume: (worktree: string, env: Record<string, string>) => string[] }
> = {
  claude: { label: "Claude Code", args: (p) => [p], resume: () => ["--continue"] },
  codex: {
    label: "Codex",
    args: (p) => [p],
    // `codex resume --last` is not limited to the folder, so find the session that ran here.
    resume: (wt, env) => {
      const id = latestCodexSession(wt, env);
      return id ? ["resume", id] : ["resume", "--last"];
    },
  },
  grok: { label: "Grok", args: (p) => [p], resume: () => ["--continue"] },
  "cursor-agent": { label: "Cursor Agent", args: (p) => [p], resume: () => ["--continue"] },
  opencode: { label: "opencode", args: (p) => ["--prompt", p], resume: () => ["--continue"] },
};

/** Agents from the table that are installed on this machine. */
export function installedAgents(): string[] {
  if (DEMO) return ["claude", "codex"];
  return Object.keys(AGENTS).filter((a) => Bun.which(a));
}

/**
 * Tests swap the agent: ORBIS_AGENT_CMD replaces the whole command (e.g. "cat"),
 * ORBIS_AGENT_BIN only the program, so the arguments orbis builds still reach it.
 */
const bin = (agent: string) => process.env.ORBIS_AGENT_BIN || agent;

export function agentCommand(agent: string, prompt: string): string[] {
  const override = process.env.ORBIS_AGENT_CMD;
  if (override) return override.split(" ");
  const known = AGENTS[agent];
  return [bin(agent), ...(known ? known.args(prompt) : [prompt])];
}

/** Command that reopens the agent's conversation in this worktree. */
export function resumeCommand(agent: string, worktree: string, env: Record<string, string> = {}): string[] {
  const override = process.env.ORBIS_AGENT_CMD;
  if (override) return override.split(" ");
  const known = AGENTS[agent];
  return [bin(agent), ...(known ? known.resume(worktree, env) : [])];
}

/** Where each agent keeps its config and transcripts; an account can point them elsewhere. */
export function agentHome(agent: "claude" | "codex" | "grok", env: Record<string, string> = {}): string {
  if (agent === "claude") return expandHome(env.CLAUDE_CONFIG_DIR ?? join(home(), ".claude"));
  if (agent === "codex") return expandHome(env.CODEX_HOME ?? join(home(), ".codex"));
  return join(home(), ".grok");
}

/** Newest Codex session whose first line names this folder as its cwd. Returns its id. */
export function latestCodexSession(worktree: string, env: Record<string, string> = {}): string | null {
  const root = join(agentHome("codex", env), "sessions");
  if (!existsSync(root)) return null;
  let best: { id: string; mtime: number } | null = null;
  const days: string[] = [];
  for (const y of safeList(root)) for (const m of safeList(join(root, y))) for (const d of safeList(join(root, y, m))) days.push(join(root, y, m, d));
  for (const dir of days.sort().slice(-30)) {
    for (const f of safeList(dir)) {
      if (!f.endsWith(".jsonl")) continue;
      const full = join(dir, f);
      const head = readHead(full);
      if (!head.includes(`"cwd":${JSON.stringify(worktree)}`)) continue;
      const id = f.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/)?.[1];
      const mtime = statSync(full).mtimeMs;
      if (id && (!best || mtime > best.mtime)) best = { id, mtime };
    }
  }
  return best?.id ?? null;
}

function safeList(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

export function readHead(file: string, bytes = 4000): string {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(bytes);
    const n = readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n).toString("utf8");
  } finally {
    closeSync(fd);
  }
}
