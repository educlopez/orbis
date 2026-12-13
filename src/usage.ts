import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { agentHome, readHead } from "./agents.ts";
import { DEMO, demoUsage } from "./demo.ts";
import type { Launch } from "./state.ts";

export type Usage = { tokens: number; activeMs: number };

/** Gaps longer than this between transcript entries count as idle, not agent time. */
const IDLE_GAP_MS = 5 * 60_000;

const cache = new Map<string, { mtime: number; usage: Usage }>();

function activeTime(stamps: number[]): number {
  stamps.sort((a, b) => a - b);
  let total = 0;
  for (let i = 1; i < stamps.length; i++) {
    const gap = stamps[i]! - stamps[i - 1]!;
    if (gap > 0 && gap < IDLE_GAP_MS) total += gap;
  }
  return total;
}

/** Claude Code keeps one folder per working directory, named after its path. */
function claudeFiles(worktree: string, env: Record<string, string>): string[] {
  const dir = join(agentHome("claude", env), "projects", worktree.replace(/[^A-Za-z0-9]/g, "-"));
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".jsonl")).map((f) => join(dir, f));
}

async function claudeUsage(file: string): Promise<Usage> {
  const seen = new Set<string>();
  let tokens = 0;
  const stamps: number[] = [];
  for (const line of (await Bun.file(file).text()).split("\n")) {
    if (!line) continue;
    let e: { timestamp?: string; message?: { id?: string; usage?: Record<string, number> } };
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.timestamp) stamps.push(Date.parse(e.timestamp));
    const u = e.message?.usage;
    const id = e.message?.id;
    // Streaming writes one entry per content block with the same message id.
    if (!u || (id && seen.has(id))) continue;
    if (id) seen.add(id);
    tokens +=
      (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
  }
  return { tokens, activeMs: activeTime(stamps) };
}

/** Codex sessions live in ~/.codex/sessions/YYYY/MM/DD; the first line names the cwd. */
function codexFiles(worktree: string, since: string, env: Record<string, string>): string[] {
  const root = join(agentHome("codex", env), "sessions");
  if (!existsSync(root)) return [];
  const out: string[] = [];
  const start = new Date(since);
  start.setHours(0, 0, 0, 0);
  for (let d = new Date(start); d <= new Date(); d.setDate(d.getDate() + 1)) {
    const dir = join(root, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".jsonl")) continue;
      const full = join(dir, f);
      if (readHead(full).includes(`"cwd":${JSON.stringify(worktree)}`)) out.push(full);
    }
  }
  return out;
}

async function codexUsage(file: string): Promise<Usage> {
  let tokens = 0;
  const stamps: number[] = [];
  for (const line of (await Bun.file(file).text()).split("\n")) {
    if (!line) continue;
    const ts = line.slice(14, 38);
    const t = Date.parse(ts);
    if (!Number.isNaN(t)) stamps.push(t);
    if (!line.includes('"token_count"')) continue;
    try {
      const total = JSON.parse(line).payload?.info?.total_token_usage?.total_tokens;
      if (typeof total === "number") tokens = total;
    } catch {}
  }
  return { tokens, activeMs: activeTime(stamps) };
}

/** Grok keeps ~/.grok/sessions/<url-encoded cwd>/<session>/updates.jsonl. */
function grokFiles(worktree: string): string[] {
  const root = join(agentHome("grok"), "sessions");
  if (!existsSync(root)) return [];
  const out: string[] = [];
  for (const enc of readdirSync(root)) {
    let cwd = enc;
    try {
      cwd = decodeURIComponent(enc);
    } catch {}
    if (cwd !== worktree) continue;
    for (const id of readdirSync(join(root, enc))) {
      const f = join(root, enc, id, "updates.jsonl");
      if (existsSync(f)) out.push(f);
    }
  }
  return out;
}

/** Each finished turn reports its usage; the turns add up to the session. */
async function grokUsage(file: string): Promise<Usage> {
  let tokens = 0;
  const stamps: number[] = [];
  for (const line of (await Bun.file(file).text()).split("\n")) {
    if (!line) continue;
    const ts = line.match(/^\{"timestamp":(\d+)/)?.[1];
    if (ts) stamps.push(Number(ts) * 1000);
    if (!line.includes('"turn_completed"')) continue;
    try {
      const total = JSON.parse(line).params?.update?.usage?.totalTokens;
      if (typeof total === "number") tokens += total;
    } catch {}
  }
  return { tokens, activeMs: activeTime(stamps) };
}

async function fileUsage(file: string, read: (f: string) => Promise<Usage>): Promise<Usage> {
  const mtime = statSync(file).mtimeMs;
  const hit = cache.get(file);
  if (hit && hit.mtime === mtime) return hit.usage;
  const usage = await read(file);
  cache.set(file, { mtime, usage });
  return usage;
}

/**
 * Tokens and active agent time for one launch, read from the agent's own
 * transcripts. Supported: Claude Code, Codex and Grok. Others return null.
 */
export async function launchUsage(l: Launch): Promise<Usage | null> {
  if (DEMO) return demoUsage(l);
  const env = l.env ?? {};
  const files =
    l.agent === "claude" ? claudeFiles(l.worktree, env).map((f) => [f, claudeUsage] as const)
    : l.agent === "codex" ? codexFiles(l.worktree, l.startedAt, env).map((f) => [f, codexUsage] as const)
    : l.agent === "grok" ? grokFiles(l.worktree).map((f) => [f, grokUsage] as const)
    : null;
  if (!files) return null;
  const total: Usage = { tokens: 0, activeMs: 0 };
  for (const [f, read] of files) {
    const u = await fileUsage(f, read).catch(() => null);
    if (!u) continue;
    total.tokens += u.tokens;
    total.activeMs += u.activeMs;
  }
  return total;
}

export const fmtTokens = (n: number) =>
  n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(0)}k` : String(n);

export const fmtDuration = (ms: number) => {
  const m = Math.round(ms / 60_000);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
};
