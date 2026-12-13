import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { parse } from "smol-toml";
import { AGENTS } from "./agents.ts";
import { CONFIG_PATH, isGithub, loadConfig, type Config } from "./config.ts";
import { findOrphans } from "./jobs.ts";
import { whoami } from "./linear/issues.ts";
import { hasCredentials } from "./linear/oauth.ts";
import { expandHome, run, type RunResult } from "./sh.ts";
import { loadState, type State } from "./state.ts";
import { compareVersions, INSTALL_COMMAND, installMethod, latestRelease, VERSION } from "./update.ts";

export type CheckStatus = "ok" | "warn" | "fail";
export type Check = { name: string; status: CheckStatus; detail: string; fix?: string };

/** Everything the checks touch outside orbis, so tests can replace it. */
export type DoctorDeps = {
  readConfig: () => Promise<{ text: string | null; path: string }>;
  loadConfig: () => Promise<Config>;
  loadState: () => Promise<State>;
  which: (cmd: string) => string | null;
  run: (cmd: string[]) => Promise<RunResult>;
  exists: (path: string) => boolean;
  isDir: (path: string) => boolean;
  hasCredentials: (account: string) => Promise<boolean>;
  linearWhoami: (account: string) => Promise<{ user: string; workspace: string }>;
  orphans: (roots: string[], owned: Set<string>) => Promise<number>;
  latest: () => Promise<string | null>;
  version: string;
  installMethod: () => string;
  platform: string;
};

const withTimeout = <T>(p: Promise<T>, ms: number, what: string) =>
  Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${what} timed out after ${ms / 1000}s`)), ms))]);

export const realDeps = (): DoctorDeps => ({
  readConfig: async () => {
    const f = Bun.file(CONFIG_PATH);
    return { text: (await f.exists()) ? await f.text() : null, path: CONFIG_PATH };
  },
  loadConfig,
  loadState,
  which: (cmd) => Bun.which(cmd),
  run: (cmd) => run(cmd, { timeoutMs: 15_000 }),
  exists: existsSync,
  isDir: (p) => {
    try {
      return statSync(p).isDirectory();
    } catch {
      return false;
    }
  },
  hasCredentials,
  linearWhoami: async (account) => {
    const me = await withTimeout(whoami(account), 15_000, "Linear");
    return { user: me.user.name, workspace: me.workspace.name };
  },
  orphans: async (roots, owned) => (await findOrphans(roots, owned)).length,
  latest: () => latestRelease(),
  version: VERSION,
  installMethod: () => installMethod(),
  platform: process.platform,
});

const ok = (name: string, detail: string): Check => ({ name, status: "ok", detail });
const warn = (name: string, detail: string, fix?: string): Check => ({ name, status: "warn", detail, ...(fix ? { fix } : {}) });
const fail = (name: string, detail: string, fix?: string): Check => ({ name, status: "fail", detail, ...(fix ? { fix } : {}) });
const tilde = (p: string) => (process.env.HOME ? p.replace(process.env.HOME, "~") : p);

/** Run every check. Each one is independent: one failing does not stop the rest. */
export async function runDoctor(d: DoctorDeps = realDeps()): Promise<Check[]> {
  const out: Check[] = [];
  const safe = async (name: string, fn: () => Promise<Check | Check[]>) => {
    try {
      const r = await fn();
      out.push(...(Array.isArray(r) ? r : [r]));
    } catch (err) {
      out.push(fail(name, (err as Error).message));
    }
  };

  // Config: the file parses and has at least one account.
  let cfg: Config | null = null;
  await safe("config", async () => {
    const { text, path } = await d.readConfig();
    if (text === null) return warn("config", `no config file at ${tilde(path)}`, "Run orbis once to connect a workspace");
    try {
      parse(text);
    } catch (err) {
      return fail("config", `${tilde(path)} does not parse: ${(err as Error).message.split("\n")[0]}`, "Fix the TOML by hand (orbis config prints the path), or move it away and run orbis again");
    }
    cfg = await d.loadConfig();
    const n = Object.keys(cfg.accounts).length;
    if (!n) return warn("config", `${tilde(path)} has no accounts`, "Run orbis and add a workspace (7 Settings, a)");
    return ok("config", `${tilde(path)}, ${n} account${n === 1 ? "" : "s"}`);
  });
  const accounts = Object.entries((cfg as Config | null)?.accounts ?? {});

  // gh first: GitHub accounts and PR tracking both need it.
  const ghPath = d.which("gh");
  const ghAuth = ghPath ? await d.run(["gh", "auth", "status"]).catch(() => null) : null;

  // Each account's login.
  for (const [name, acc] of accounts) {
    await safe(`account ${name}`, async () => {
      if (isGithub(acc)) {
        if (!ghPath) return fail(`account ${name}`, "GitHub Issues needs gh, and gh is not installed", "brew install gh, then gh auth login");
        return ghAuth?.ok
          ? ok(`account ${name}`, `GitHub Issues through gh${acc.watch?.length ? `, watching ${acc.watch.join(", ")}` : ""}`)
          : fail(`account ${name}`, "gh is not logged in", "gh auth login");
      }
      if (!(await d.hasCredentials(name))) {
        return fail(`account ${name}`, "no Linear login in the Keychain", `orbis auth ${name}, or 7 Settings, R`);
      }
      const me = await d.linearWhoami(name).catch((err: Error) => err);
      if (me instanceof Error) return fail(`account ${name}`, `Linear login is saved but did not work: ${me.message}`, `orbis auth ${name}`);
      return ok(`account ${name}`, `Linear, ${me.user} @ ${me.workspace}`);
    });
  }

  // Rex: installed and its server answering.
  await safe("rex", async () => {
    if (!d.which("rex")) return fail("rex", "the rex CLI is not on PATH", "Install Rex (by Superlogical) and its CLI");
    const r = await d.run(["rex", "ls", "--json"]);
    return r.ok ? ok("rex", "CLI installed, server reachable") : fail("rex", `server not reachable: ${(r.stderr || r.stdout).split("\n")[0]}`, "Open the Rex app so its server starts");
  });

  // git and gh.
  await safe("git", async () => (d.which("git") ? ok("git", "installed") : fail("git", "git is not on PATH", "xcode-select --install")));
  await safe("gh", async () => {
    if (!ghPath) return fail("gh", "the GitHub CLI is not on PATH", "brew install gh, then gh auth login");
    return ghAuth?.ok ? ok("gh", "installed and logged in") : fail("gh", "installed but not logged in", "gh auth login");
  });

  // Agent CLIs the accounts use.
  const agents = [...new Set(accounts.map(([, a]) => a.agent))];
  for (const agent of agents) {
    await safe(`agent ${agent}`, async () =>
      d.which(agent)
        ? ok(`agent ${agent}`, `${AGENTS[agent]?.label ?? agent} on PATH`)
        : fail(`agent ${agent}`, `${AGENTS[agent]?.label ?? agent} (${agent}) is not on PATH`, `Install it, or pick another agent in 7 Settings, g`),
    );
  }

  // Repo paths and folders in the config.
  await safe("repos", async () => {
    const bad: string[] = [];
    const notRepo: string[] = [];
    let count = 0;
    for (const [, acc] of accounts) {
      for (const p of Object.values(acc.repos)) {
        count++;
        const full = expandHome(p);
        if (!d.exists(full)) bad.push(p);
        else if (!d.exists(join(full, ".git"))) notRepo.push(p);
      }
    }
    if (bad.length || notRepo.length) {
      return fail(
        "repos",
        [bad.length ? `missing: ${bad.join(", ")}` : "", notRepo.length ? `not a git repo: ${notRepo.join(", ")}` : ""].filter(Boolean).join("; "),
        "Remove or fix those lines under repos in the config (7 Settings, e); orbis asks again on the next launch",
      );
    }
    return ok("repos", `${count} mapped repo${count === 1 ? "" : "s"} found`);
  });
  await safe("folders", async () => {
    const missing = [...new Set(accounts.flatMap(([, a]) => a.roots))].filter((r) => !d.isDir(expandHome(r)));
    return missing.length
      ? warn("folders", `repo folders not found: ${missing.join(", ")}`, "Change them in 7 Settings, f")
      : ok("folders", "every repo folder exists");
  });

  // Sessions whose worktree is gone, and worktrees no session owns.
  await safe("sessions", async () => {
    const state = await d.loadState();
    const live = Object.values(state.launches).filter((l) => l.phase !== "cleaned");
    const gone = live.filter((l) => !d.exists(l.worktree));
    if (gone.length) {
      const first = gone[0]!;
      return warn(
        "sessions",
        `${gone.length} session${gone.length === 1 ? " points" : "s point"} to a missing worktree: ${gone.map((l) => l.issueId).join(", ")}`,
        `Clean up with C in 3 Sessions, or orbis cleanup ${first.account} ${first.issueId} --force`,
      );
    }
    return ok("sessions", `${live.length} active session${live.length === 1 ? "" : "s"}, all worktrees present`);
  });
  await safe("worktrees", async () => {
    const state = await d.loadState();
    const owned = new Set(Object.values(state.launches).filter((l) => l.phase !== "cleaned").map((l) => l.worktree));
    const n = await d.orphans(accounts.flatMap(([, a]) => a.roots), owned);
    return n ? warn("worktrees", `${n} worktree${n === 1 ? "" : "s"} or empty folders no session owns`, "Review them in 9 Jobs; d removes one") : ok("worktrees", "none left behind");
  });

  // Notifications: osascript is the only way orbis sends them; macOS does not report the permission.
  await safe("notifications", async () => {
    if ((cfg as Config | null)?.notify === false) return ok("notifications", "off in the config");
    if (!d.which("osascript")) return warn("notifications", "osascript not found, so orbis cannot notify", "orbis notifications need macOS");
    const r = await d.run(["osascript", "-e", "return 1"]);
    return r.ok
      ? ok("notifications", "osascript works; if none show up, allow Script Editor in System Settings, Notifications")
      : warn("notifications", "osascript failed", "Allow Script Editor in System Settings, Notifications");
  });

  // Version against the latest release.
  await safe("version", async () => {
    const method = d.installMethod();
    const latest = await d.latest();
    if (!latest) return warn("version", `v${d.version}; could not read the latest release from GitHub`, "Check your connection, or run orbis update later");
    if (compareVersions(latest, d.version) > 0) {
      return warn("version", `v${d.version}, latest is v${latest}`, method === "brew" ? "orbis update" : method === "source" ? "git pull in the orbis checkout" : INSTALL_COMMAND);
    }
    return ok("version", `v${d.version} is the latest${method === "source" ? " (running from source)" : ""}`);
  });

  // macOS 13 or newer.
  await safe("macos", async () => {
    if (d.platform !== "darwin") return warn("macos", `running on ${d.platform}; orbis is built for macOS`, "Keychain logins, notifications and open need macOS");
    const r = await d.run(["sw_vers", "-productVersion"]);
    const major = Number.parseInt(r.stdout, 10);
    if (!r.ok || !major) return warn("macos", "could not read the macOS version");
    return major >= 13 ? ok("macos", `macOS ${r.stdout}`) : fail("macos", `macOS ${r.stdout} is older than 13`, "Update macOS to 13 (Ventura) or newer");
  });

  return out;
}

export const doctorFailed = (checks: Check[]) => checks.some((c) => c.status === "fail");

/** Plain-text report, one check per line and its fix under it. */
export function formatDoctor(checks: Check[]): string {
  const lines: string[] = [];
  for (const c of checks) {
    lines.push(`${c.status.padEnd(5)} ${c.name.padEnd(18)} ${c.detail}`);
    if (c.fix && c.status !== "ok") lines.push(`${" ".repeat(24)}fix: ${c.fix}`);
  }
  const fails = checks.filter((c) => c.status === "fail").length;
  const warns = checks.filter((c) => c.status === "warn").length;
  lines.push("", fails || warns ? `${fails} failed, ${warns} warnings` : "Everything looks fine");
  return lines.join("\n");
}
