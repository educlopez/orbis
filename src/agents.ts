/**
 * Agent CLIs orbis can start in a tab. Each takes the first prompt on its
 * command line and stays interactive afterwards (checked against each CLI's
 * --help: claude, codex, grok and cursor-agent take it as a positional
 * argument, opencode as --prompt).
 */
export const AGENTS: Record<string, { label: string; args: (prompt: string) => string[] }> = {
  claude: { label: "Claude Code", args: (p) => [p] },
  codex: { label: "Codex", args: (p) => [p] },
  grok: { label: "Grok", args: (p) => [p] },
  "cursor-agent": { label: "Cursor Agent", args: (p) => [p] },
  opencode: { label: "opencode", args: (p) => ["--prompt", p] },
};

/** Agents from the table that are installed on this machine. */
export function installedAgents(): string[] {
  return Object.keys(AGENTS).filter((a) => Bun.which(a));
}

export function agentCommand(agent: string, prompt: string): string[] {
  // Tests replace the agent with a harmless command (e.g. "sleep 600").
  const override = process.env.ORBIS_AGENT_CMD;
  if (override) return override.split(" ");
  const known = AGENTS[agent];
  return [agent, ...(known ? known.args(prompt) : [prompt])];
}
