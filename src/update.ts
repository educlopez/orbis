import { realpathSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import pkg from "../package.json" with { type: "json" };
import type { Config } from "./config.ts";
import { RELEASES_REPO } from "./integrations.ts";
import { run } from "./sh.ts";
import { STATE_DIR } from "./state.ts";

export const VERSION: string = pkg.version;
export const INSTALL_COMMAND = "brew install --cask educlopez/tap/orbis";
export const UPGRADE_COMMAND = ["brew", "upgrade", "--cask", "orbis"];
const CACHE_FILE = join(STATE_DIR, "update.json");
const CACHE_MS = 6 * 3600_000;
const TIMEOUT_MS = 3000;

/** Compare two versions like 0.2.0, v1.10.3 or 1.0.0-beta.2: negative when a is older. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [core = "", pre] = v.trim().replace(/^v/i, "").split("-", 2);
    return { nums: core.split(".").map((n) => Number.parseInt(n, 10) || 0), pre };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return d;
  }
  // A release outranks its pre-releases: 1.0.0 > 1.0.0-beta.
  if (x.pre && !y.pre) return -1;
  if (!x.pre && y.pre) return 1;
  return (x.pre ?? "").localeCompare(y.pre ?? "", undefined, { numeric: true });
}

/** How this orbis was installed, from its executable's path. */
export function installMethod(execPath = process.execPath, argv1 = process.argv[1] ?? ""): "brew" | "source" | "binary" {
  // `bun src/cli.ts`, `bun link` and `bun run dev` all run the TypeScript source.
  if (/\.(ts|tsx)$/.test(argv1) || /(^|\/)bun$/.test(execPath)) return "source";
  let real = execPath;
  try {
    real = realpathSync(execPath);
  } catch {}
  return /\/Caskroom\/orbis\//.test(real) || /\/Caskroom\/orbis\//.test(execPath) ? "brew" : "binary";
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Tag of the newest release, or null when GitHub cannot be reached in time. */
export async function fetchLatest(fetcher: Fetch = fetch, timeoutMs = TIMEOUT_MS): Promise<string | null> {
  try {
    const res = await fetcher(`https://api.github.com/repos/${RELEASES_REPO}/releases/latest`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "orbis" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const tag = ((await res.json()) as { tag_name?: string }).tag_name;
    return tag ? tag.replace(/^v/i, "") : null;
  } catch {
    return null;
  }
}

type Cache = { checkedAt: string; latest: string };

/** Latest release, read from a 6-hour cache in the state dir before asking GitHub. */
export async function latestRelease(opts: { force?: boolean; fetcher?: Fetch; now?: number } = {}): Promise<string | null> {
  const now = opts.now ?? Date.now();
  const file = Bun.file(CACHE_FILE);
  if (!opts.force && (await file.exists())) {
    try {
      const c = (await file.json()) as Cache;
      if (now - Date.parse(c.checkedAt) < CACHE_MS && c.latest) return c.latest;
    } catch {}
  }
  const latest = await fetchLatest(opts.fetcher);
  if (latest) {
    await mkdir(STATE_DIR, { recursive: true }).catch(() => {});
    await Bun.write(CACHE_FILE, JSON.stringify({ checkedAt: new Date(now).toISOString(), latest } satisfies Cache)).catch(() => {});
  }
  return latest;
}

/** Why orbis does not check for updates right now, or null when it may. */
export function updateDisabled(cfg: Pick<Config, "auto_update">, env = process.env, method = installMethod()): string | null {
  if (env.ORBIS_NO_UPDATE === "1") return "ORBIS_NO_UPDATE=1";
  if (env.ORBIS_DEMO === "1") return "demo mode";
  if (method === "source") return "running from source";
  return null;
}

export type UpdateStatus =
  | { kind: "current"; version: string }
  | { kind: "available"; version: string; latest: string; command: string }
  | { kind: "upgrading"; latest: string }
  | { kind: "updated"; latest: string }
  | { kind: "failed"; latest: string; error: string };

/** Message for the interface; null when there is nothing to say. */
export function updateMessage(s: UpdateStatus): string | null {
  switch (s.kind) {
    case "current":
      return null;
    case "available":
      return `orbis v${s.latest} is out (you have v${s.version}). Update: ${s.command}`;
    case "upgrading":
      return `Updating orbis to v${s.latest} in the background…`;
    case "updated":
      return `Updated to v${s.latest}, restart orbis to use it`;
    case "failed":
      return `Could not update to v${s.latest}: ${s.error}. Run: brew upgrade --cask orbis`;
  }
}

/** brew upgrade --cask orbis; never throws. */
export async function brewUpgrade(): Promise<{ ok: boolean; error: string }> {
  const r = await run(UPGRADE_COMMAND, { timeoutMs: 10 * 60_000 }).catch((err: Error) => ({ ok: false, stderr: err.message, stdout: "" }));
  return { ok: r.ok, error: (r.stderr || r.stdout).split("\n").pop() ?? "" };
}

/**
 * The start-up check: never blocks, never throws. Reports through onStatus;
 * with a Homebrew install and auto_update on, upgrades in the background.
 */
export async function startupUpdate(cfg: Pick<Config, "auto_update">, onStatus: (s: UpdateStatus) => void): Promise<void> {
  const method = installMethod();
  if (updateDisabled(cfg, process.env, method)) return;
  const latest = await latestRelease();
  if (!latest || compareVersions(latest, VERSION) <= 0) return onStatus({ kind: "current", version: VERSION });
  if (method !== "brew" || cfg.auto_update === false) {
    return onStatus({ kind: "available", version: VERSION, latest, command: method === "brew" ? UPGRADE_COMMAND.join(" ") : INSTALL_COMMAND });
  }
  onStatus({ kind: "upgrading", latest });
  const r = await brewUpgrade();
  onStatus(r.ok ? { kind: "updated", latest } : { kind: "failed", latest, error: r.error || "brew failed" });
}
