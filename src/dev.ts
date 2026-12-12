import { existsSync } from "node:fs";
import { join } from "node:path";
import * as rex from "./rex.ts";
import { run } from "./sh.ts";

/** First port from `start` that nothing listens on. */
export async function freePort(start = 3100, taken: Set<number> = new Set()): Promise<number> {
  for (let p = start; p < start + 200; p++) {
    if (taken.has(p)) continue;
    const busy = await run(["lsof", "-nP", `-iTCP:${p}`, "-sTCP:LISTEN"]);
    if (busy.ok && busy.stdout) continue;
    return p;
  }
  throw new Error(`no free port from ${start}`);
}

/** The repo's dev script, or null when package.json has none. */
export async function devScript(dir: string): Promise<string | null> {
  const pkg = await Bun.file(join(dir, "package.json")).json().catch(() => null) as { scripts?: Record<string, string> } | null;
  return pkg?.scripts?.dev ? "dev" : pkg?.scripts?.start ? "start" : null;
}

/** Package manager from the lockfile; npm when there is none. */
export function packageManager(dir: string): "pnpm" | "bun" | "yarn" | "npm" {
  if (existsSync(join(dir, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(dir, "bun.lock")) || existsSync(join(dir, "bun.lockb"))) return "bun";
  if (existsSync(join(dir, "yarn.lock"))) return "yarn";
  return "npm";
}

/** Shell line that starts the dev server on a port; PORT and --port cover Next, Vite and Astro. */
export function devCommand(dir: string, script: string, port: number): string {
  const pm = packageManager(dir);
  const install = existsSync(join(dir, "node_modules")) ? "" : `${pm} install && `;
  const sep = pm === "npm" ? " --" : "";
  return `${install}PORT=${port} ${pm} run ${script}${sep} --port ${port}`;
}

/** Start the dev server in the issue's shell pane on a free port. */
export async function startDevServer(opts: { sessionId: string; shellBlock: string; worktree: string; taken: Set<number> }) {
  const script = await devScript(opts.worktree);
  if (!script) throw new Error("package.json has no dev or start script");
  const port = await freePort(3100, opts.taken);
  await rex.sendLine(opts.sessionId, opts.shellBlock, devCommand(opts.worktree, script, port));
  return port;
}

/** Wait until something listens on the port, up to the timeout. */
export async function waitForPort(port: number, timeoutMs = 120_000): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const r = await run(["lsof", "-nP", `-iTCP:${port}`, "-sTCP:LISTEN"]);
    if (r.ok && r.stdout) return true;
    await Bun.sleep(1500);
  }
  return false;
}
