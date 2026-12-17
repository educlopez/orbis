import { homedir } from "node:os";
import { DEMO } from "./demo.ts";

export type RunResult = { ok: boolean; code: number; stdout: string; stderr: string };

/** Run a command without a shell and capture its output. Never throws on a non-zero exit. */
export async function run(
  cmd: string[],
  /** raw keeps stdout as printed: a diff's trailing blank context line is part of it. */
  opts: { cwd?: string; timeoutMs?: number; raw?: boolean } = {},
): Promise<RunResult> {
  // Safety net: the demo never starts another program (git, gh, rex, open, osascript).
  if (DEMO) return { ok: false, code: 1, stdout: "", stderr: `demo mode: ${cmd[0]} not run` };
  const proc = Bun.spawn(cmd, {
    cwd: opts.cwd,
    // Explicit, so PATH or HOME changed at runtime (tests) reach the child.
    env: process.env,
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  });
  const timer = setTimeout(() => proc.kill("SIGKILL"), opts.timeoutMs ?? 60_000);
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  clearTimeout(timer);
  return { ok: code === 0, code, stdout: opts.raw ? stdout : stdout.trim(), stderr: stderr.trim() };
}

/** Like run, but throws with the command's stderr when it fails. */
export async function must(cmd: string[], opts: { cwd?: string; timeoutMs?: number } = {}) {
  const r = await run(cmd, opts);
  if (!r.ok) throw new Error(`${cmd.slice(0, 3).join(" ")} failed (${r.code}): ${r.stderr || r.stdout}`);
  return r.stdout;
}

/** Home folder; HOME wins so tests can point it at a scratch folder. */
export const home = () => process.env.HOME || homedir();

export function expandHome(p: string): string {
  return p === "~" ? home() : p.startsWith("~/") ? home() + p.slice(1) : p;
}
