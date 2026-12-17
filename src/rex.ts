import { DEMO, demoRex } from "./demo.ts";
import { must, run } from "./sh.ts";

const TERMINAL = "com.superlogical.terminal";

type Session = { session_id: string; label: string };

export async function listSessions(): Promise<Session[]> {
  if (DEMO) return demoRex.sessions();
  const out = JSON.parse(await must(["rex", "ls", "--json"])) as { sessions: Session[] | null };
  return out.sessions ?? [];
}

/**
 * Session for a project. Prefers the ID orbis saw last time (agents may rename
 * the session), then a session with the label; creates one when neither exists.
 * A renamed session gets its project label back.
 */
export async function ensureSession(
  label: string,
  cwd: string,
  knownId?: string,
): Promise<{ id: string; created: boolean; firstWindow?: string }> {
  if (DEMO) return demoRex.ensureSession(label);
  const sessions = await listSessions();
  const byId = knownId ? sessions.find((s) => s.session_id === knownId) : undefined;
  if (byId) {
    if (byId.label !== label) await run(["rex", "session", "rename", byId.session_id, label]);
    return { id: byId.session_id, created: false };
  }
  const hit = sessions.find((s) => s.label === label);
  if (hit) return { id: hit.session_id, created: false };
  const out = JSON.parse(await must(["rex", "new", label, "--cwd", cwd, "--json"])) as {
    session_id: string;
    initial_windows: { window_id: string; block_ids: string[] }[];
  };
  return { id: out.session_id, created: true, firstWindow: out.initial_windows[0]?.window_id };
}

export type IssueTab = { sessionId: string; windowId: string; agentBlock: string; shellBlock: string };

/**
 * New tab in a session: the agent on the left (60%) and a shell on the right,
 * both in dir. The tab is labelled with the issue. replaceWindow is closed once
 * the tab exists: the empty shell tab Rex opens with a new session.
 */
export async function openIssueTab(opts: {
  sessionId: string;
  label: string;
  cwd: string;
  agentCmd: string[];
  focus: boolean;
  /** Environment for the agent, e.g. CLAUDE_CONFIG_DIR. Paths only: Rex saves it with the tab. */
  env?: Record<string, string>;
  replaceWindow?: string;
}): Promise<IssueTab> {
  if (DEMO) return demoRex.openIssueTab(opts.sessionId, opts.cwd);
  const envArgs = Object.entries(opts.env ?? {}).flatMap(([k, v]) => ["--env", `${k}=${v}`]);
  const win = JSON.parse(
    await must([
      "rex", "window", "new", "-s", opts.sessionId, opts.label,
      "--cwd", opts.cwd, "--interactive", `--focus=${opts.focus}`, ...envArgs, "--json",
      "--", ...opts.agentCmd,
    ]),
  ) as { window_id: string; block_ids: string[] };
  const agentBlock = win.block_ids[0]!;
  const split = JSON.parse(
    await must([
      "rex", "split", "-s", opts.sessionId, "-b", agentBlock, "--split", "right",
      "--ratio", "40", "--cwd", opts.cwd, "--focus=false", "--json",
    ]),
  ) as { block_id?: string; block_ids?: string[] };
  const shellBlock = split.block_id ?? split.block_ids?.[0] ?? "";
  if (opts.replaceWindow) await run(["rex", "window", "close", "-s", opts.sessionId, opts.replaceWindow]);
  return { sessionId: opts.sessionId, windowId: win.window_id, agentBlock, shellBlock };
}

/** Program status the agent reports to Rex (OSC 7501), newest record. */
export async function agentStatus(sessionId: string, block: string): Promise<string | null> {
  if (DEMO) return demoRex.agentStatus(block);
  const r = await run(["rex", "block", "call", "-s", sessionId, "-b", block, "program_status"]);
  if (!r.ok) return r.stderr.includes("not found") ? "gone" : null;
  const recs = (JSON.parse(r.stdout || "{}").records ?? []) as { state: string; updated_at: string }[];
  if (!recs.length) return null;
  recs.sort((a, b) => a.updated_at.localeCompare(b.updated_at));
  return recs.at(-1)!.state;
}

/** Open a URL or run a command in a split next to a block, then zoom it. */
export async function openSplitZoomed(sessionId: string, anchor: string, cmd: string[]): Promise<string> {
  if (DEMO) return `pr-${anchor}`;
  const split = JSON.parse(
    await must([
      "rex", "split", "-s", sessionId, "-b", anchor, "--split", "below", "--keep-open", "--json",
      "--", ...cmd,
    ]),
  ) as { block_id?: string; block_ids?: string[] };
  const block = split.block_id ?? split.block_ids?.[0] ?? "";
  if (block) await run(["rex", "zoom", "-s", sessionId, "-b", block, "--on"]);
  return block;
}

/** Open a shell split below a block, in a folder, and focus it. */
export async function splitShell(sessionId: string, anchor: string, cwd: string): Promise<string> {
  if (DEMO) return `sh-${anchor}`;
  const split = JSON.parse(
    await must(["rex", "split", "-s", sessionId, "-b", anchor, "--split", "below", "--cwd", cwd, "--json"]),
  ) as { block_id?: string; block_ids?: string[] };
  return split.block_id ?? split.block_ids?.[0] ?? "";
}

/** Press a key in a block, e.g. "escape" or "enter". */
export async function sendKey(sessionId: string, block: string, key: string): Promise<void> {
  if (DEMO) return;
  await must(["rex", "send-key", "-s", sessionId, "-b", block, key]);
}

/** Type text into a block, then press enter. */
export async function sendLine(sessionId: string, block: string, text: string): Promise<void> {
  if (DEMO) return;
  await must(["rex", "send", "-s", sessionId, "-b", block, text]);
  await sendKey(sessionId, block, "enter");
}

export async function closeWindow(sessionId: string, windowId: string): Promise<void> {
  if (DEMO) return demoRex.closeWindow(windowId);
  await run(["rex", "window", "close", "-s", sessionId, windowId]);
}

export async function focusWindow(sessionId: string, windowId: string): Promise<void> {
  if (DEMO) return;
  await run(["rex", "window", "focus", "-s", sessionId, windowId]);
}

export async function windowExists(sessionId: string, windowId: string): Promise<boolean> {
  if (DEMO) return demoRex.windowExists(windowId);
  const r = await run(["rex", "window", "ls", "-s", sessionId, "--json"]);
  return r.ok && r.stdout.includes(windowId);
}

export { TERMINAL };
