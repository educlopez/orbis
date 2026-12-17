import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { agentHome, readHead } from "./agents.ts";
import { DEMO, demoReport } from "./demo.ts";
import type { Launch } from "./state.ts";

/** The agent's last report: the text of its last message, and when it was written. */
export type Report = { text: string; at: string };

/** Only the end of a transcript is read: the last report is there. */
const TAIL_BYTES = 512 * 1024;

const cache = new Map<string, { mtime: number; report: Report | null }>();

async function tail(file: string): Promise<string[]> {
  const f = Bun.file(file);
  const text = await f.slice(Math.max(0, f.size - TAIL_BYTES)).text();
  return text.split("\n");
}

const newest = (files: string[]) =>
  files.map((f) => ({ f, m: statSync(f).mtimeMs })).sort((a, b) => b.m - a.m)[0]?.f;

/** Claude Code: the last main-thread assistant entry that has text. */
export function claudeReport(lines: string[]): Report | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes('"type":"assistant"')) continue;
    try {
      const e = JSON.parse(line) as {
        type?: string;
        isSidechain?: boolean;
        timestamp?: string;
        message?: { content?: Array<{ type: string; text?: string }> };
      };
      if (e.type !== "assistant" || e.isSidechain) continue;
      const text = (e.message?.content ?? []).filter((c) => c.type === "text" && c.text).map((c) => c.text).join("\n\n").trim();
      if (text) return { text, at: e.timestamp ?? "" };
    } catch {}
  }
  return null;
}

/** Codex: the last finished turn's message, or failing that the last assistant message. */
export function codexReport(lines: string[]): Report | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes('"task_complete"') && !line.includes('"role":"assistant"')) continue;
    try {
      const e = JSON.parse(line) as {
        timestamp?: string;
        payload?: { type?: string; role?: string; last_agent_message?: string; content?: Array<{ type: string; text?: string }> };
      };
      const p = e.payload;
      if (p?.type === "task_complete" && p.last_agent_message?.trim()) return { text: p.last_agent_message.trim(), at: e.timestamp ?? "" };
      if (p?.type === "message" && p.role === "assistant") {
        const text = (p.content ?? []).filter((c) => c.type === "output_text" && c.text).map((c) => c.text).join("\n\n").trim();
        if (text) return { text, at: e.timestamp ?? "" };
      }
    } catch {}
  }
  return null;
}

function claudeFile(worktree: string, env: Record<string, string>): string | undefined {
  const dir = join(agentHome("claude", env), "projects", worktree.replace(/[^A-Za-z0-9]/g, "-"));
  if (!existsSync(dir)) return undefined;
  return newest(readdirSync(dir).filter((f) => f.endsWith(".jsonl")).map((f) => join(dir, f)));
}

/** Codex sessions live in sessions/YYYY/MM/DD; the first line names the cwd. Newest day first. */
function codexFile(worktree: string, since: string, env: Record<string, string>): string | undefined {
  const root = join(agentHome("codex", env), "sessions");
  if (!existsSync(root)) return undefined;
  const start = new Date(since);
  start.setHours(0, 0, 0, 0);
  for (let d = new Date(); d >= start; d.setDate(d.getDate() - 1)) {
    const dir = join(root, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
    if (!existsSync(dir)) continue;
    const hits = readdirSync(dir)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => join(dir, f))
      .filter((f) => readHead(f).includes(`"cwd":${JSON.stringify(worktree)}`));
    const hit = newest(hits);
    if (hit) return hit;
  }
  return undefined;
}

/**
 * The agent's last report for a launch, read from its own transcript.
 * Supported: Claude Code and Codex. Others return null.
 */
export async function launchReport(l: Launch): Promise<Report | null> {
  if (DEMO) return demoReport(l);
  const env = l.env ?? {};
  const file =
    l.agent === "claude" ? claudeFile(l.worktree, env)
    : l.agent === "codex" ? codexFile(l.worktree, l.startedAt, env)
    : undefined;
  if (!file) return null;
  const mtime = statSync(file).mtimeMs;
  const hit = cache.get(file);
  if (hit && hit.mtime === mtime) return hit.report;
  const lines = await tail(file);
  const report = l.agent === "claude" ? claudeReport(lines) : codexReport(lines);
  cache.set(file, { mtime, report });
  return report;
}
