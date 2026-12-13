import { existsSync, readdirSync, readFileSync, rmdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse } from "smol-toml";
import { DEMO, demoJobs, demoOrphans } from "./demo.ts";
import { prForBranch, type PullRequest } from "./gh.ts";
import { expandHome, run } from "./sh.ts";

/** A scheduled job from Codex automations or a launchd agent of this user. Read only. */
export type Job = {
  source: "codex" | "launchd";
  name: string;
  schedule: string;
  /** active / paused for Codex; loaded / not loaded for launchd. */
  status: string;
  /** launchd: last exit code (0 ok); running when it has a pid. */
  lastExit?: number | null;
  running?: boolean;
  detail: string;
};

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const hm = (h?: number, m?: number) => `${String(h ?? 0).padStart(2, "0")}:${String(m ?? 0).padStart(2, "0")}`;

/** RRULE to words: FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=30 → "weekly Mon 09:30". */
export function describeRrule(rrule: string): string {
  const p = Object.fromEntries(rrule.split(";").map((kv) => kv.split("=") as [string, string]));
  const every = p.INTERVAL && p.INTERVAL !== "1" ? `every ${p.INTERVAL} ` : "";
  const unit: Record<string, string> = { MINUTELY: "min", HOURLY: "h", DAILY: "days", WEEKLY: "weeks", MONTHLY: "months" };
  const base = every ? `${every}${unit[p.FREQ ?? ""] ?? ""}` : (p.FREQ ?? "").toLowerCase();
  const day = p.BYDAY ? ` ${p.BYDAY.split(",").map((d) => d.charAt(0) + d.slice(1).toLowerCase()).join(",")}` : "";
  const date = p.BYMONTHDAY ? ` day ${p.BYMONTHDAY}` : "";
  const time = p.BYHOUR ? ` ${hm(Number(p.BYHOUR), Number(p.BYMINUTE ?? 0))}` : "";
  const once = p.COUNT === "1" ? " (once)" : "";
  return `${base}${day}${date}${time}${once}`.trim();
}

function codexJobs(): Job[] {
  const root = join(expandHome(process.env.CODEX_HOME ?? "~/.codex"), "automations");
  if (!existsSync(root)) return [];
  const out: Job[] = [];
  for (const id of readdirSync(root)) {
    const f = join(root, id, "automation.toml");
    if (!existsSync(f)) continue;
    try {
      const t = parse(readFileSync(f, "utf8")) as Record<string, unknown>;
      out.push({
        source: "codex",
        name: String(t.name ?? id),
        schedule: t.rrule ? describeRrule(String(t.rrule)) : "",
        status: String(t.status ?? "").toLowerCase(),
        detail: String(t.prompt ?? "").slice(0, 300),
      });
    } catch {}
  }
  return out;
}

type Plist = {
  Label?: string;
  ProgramArguments?: string[];
  Program?: string;
  StartCalendarInterval?: Record<string, number> | Record<string, number>[];
  StartInterval?: number;
  KeepAlive?: unknown;
  RunAtLoad?: boolean;
  WatchPaths?: string[];
};

export function describeLaunchd(p: Plist): string {
  const cal = p.StartCalendarInterval;
  if (cal) {
    const list = Array.isArray(cal) ? cal : [cal];
    return list
      .map((c) => `${c.Weekday !== undefined ? `${DAYS[c.Weekday % 7]} ` : c.Day !== undefined ? `day ${c.Day} ` : "daily "}${c.Hour !== undefined ? hm(c.Hour, c.Minute) : `:${String(c.Minute ?? 0).padStart(2, "0")} hourly`}`)
      .join(", ");
  }
  if (p.StartInterval) return p.StartInterval % 3600 === 0 ? `every ${p.StartInterval / 3600} h` : `every ${Math.round(p.StartInterval / 60)} min`;
  if (p.KeepAlive) return "always on";
  if (p.WatchPaths?.length) return "on file change";
  if (p.RunAtLoad) return "at login";
  return "manual";
}

async function launchdJobs(): Promise<Job[]> {
  const dir = join(homedir(), "Library", "LaunchAgents");
  if (!existsSync(dir)) return [];
  const listed = new Map<string, { pid: string; status: string }>();
  const l = await run(["launchctl", "list"]);
  for (const line of l.stdout.split("\n").slice(1)) {
    const [pid, status, label] = line.split("\t");
    if (label) listed.set(label, { pid: pid ?? "-", status: status ?? "" });
  }
  const out: Job[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".plist"))) {
    const r = await run(["plutil", "-convert", "json", "-o", "-", join(dir, f)]);
    if (!r.ok) continue;
    let p: Plist;
    try {
      p = JSON.parse(r.stdout);
    } catch {
      continue;
    }
    const cmd = (p.ProgramArguments ?? (p.Program ? [p.Program] : [])).join(" ");
    // Only the user's own jobs: a command in the home folder, but not an app's helper in ~/Library.
    if (!cmd.includes(homedir()) || cmd.split(" ")[0]!.startsWith(join(homedir(), "Library"))) continue;
    if (/AppTranslocation|\.app\/Contents\//.test(cmd)) continue;
    const label = p.Label ?? f.replace(/\.plist$/, "");
    const live = listed.get(label);
    out.push({
      source: "launchd",
      name: label,
      schedule: describeLaunchd(p),
      status: live ? "loaded" : "not loaded",
      lastExit: live && live.status !== "" ? Number(live.status) : null,
      running: !!live && live.pid !== "-",
      detail: cmd.replace(homedir(), "~"),
    });
  }
  return out;
}

/** Codex automations and the user's launchd jobs. Claude Code and Grok schedules are not read. */
export async function listJobs(): Promise<Job[]> {
  if (DEMO) return demoJobs();
  const [c, l] = [codexJobs(), await launchdJobs()];
  return [...c, ...l].sort((a, b) => a.source.localeCompare(b.source) || a.name.localeCompare(b.name));
}

/** A worktree left behind in a *.worktrees folder that no orbis session owns. */
export type Orphan = {
  dir: string;
  branch: string;
  dirty: number;
  /** Commits not on the upstream; null when the branch was never pushed. */
  ahead: number | null;
  lastCommit: string;
  pr?: PullRequest | null;
  /** Not a worktree: an empty folder a removed worktree left behind. */
  empty?: boolean;
};

/** True when a folder holds no files at any depth. */
export function isEmptyTree(dir: string): boolean {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (!statSync(full).isDirectory() || !isEmptyTree(full)) return false;
  }
  return true;
}

/** Remove an empty folder tree, and its *.worktrees parent when that ends up empty. Refuses anything with files. */
export function removeEmptyTree(dir: string): void {
  if (!isEmptyTree(dir)) throw new Error("folder is not empty");
  const rm = (d: string) => {
    for (const name of readdirSync(d)) rm(join(d, name));
    rmdirSync(d);
  };
  rm(dir);
  const parent = join(dir, "..");
  if (parent.endsWith(".worktrees") && !readdirSync(parent).length) rmdirSync(parent);
}

/** *.worktrees folders up to three levels under the roots. */
function worktreeParents(roots: string[]): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number) => {
    let entries: string[] = [];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (name.startsWith(".") || name === "node_modules") continue;
      const full = join(dir, name);
      try {
        if (!statSync(full).isDirectory()) continue;
      } catch {
        continue;
      }
      if (name.endsWith(".worktrees")) found.push(full);
      else if (depth > 1 && !existsSync(join(full, ".git"))) walk(full, depth - 1);
    }
  };
  for (const r of new Set(roots.map(expandHome))) walk(r, 3);
  return found;
}

export async function findOrphans(roots: string[], owned: Set<string>): Promise<Orphan[]> {
  if (DEMO) return demoOrphans();
  const out: Orphan[] = [];
  for (const parent of worktreeParents(roots)) {
    for (const name of readdirSync(parent)) {
      const dir = join(parent, name);
      if (owned.has(dir)) continue;
      if (!existsSync(join(dir, ".git"))) {
        try {
          if (statSync(dir).isDirectory() && isEmptyTree(dir)) out.push({ dir, branch: "", dirty: 0, ahead: 0, lastCommit: statSync(dir).mtime.toISOString(), empty: true });
        } catch {}
        continue;
      }
      const git = (args: string[]) => run(["git", "-C", dir, ...args]);
      const [branch, status, up, last] = await Promise.all([
        git(["branch", "--show-current"]),
        git(["status", "--porcelain"]),
        git(["rev-list", "--count", "@{u}..HEAD"]),
        git(["log", "-1", "--format=%cI"]),
      ]);
      out.push({
        dir,
        branch: branch.stdout || "(detached)",
        dirty: status.stdout ? status.stdout.split("\n").length : 0,
        ahead: up.ok ? Number(up.stdout) : null,
        lastCommit: last.stdout,
      });
    }
  }
  await Promise.all(out.map(async (o) => (o.pr = o.empty || o.branch.startsWith("(") ? null : await prForBranch(o.dir, o.branch).catch(() => null))));
  return out.sort((a, b) => a.lastCommit.localeCompare(b.lastCommit));
}
