import { existsSync, readdirSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { agentCommand } from "./agents.ts";
import type { AccountConfig } from "./config.ts";
import { DEMO } from "./demo.ts";
import { agentEnv } from "./launch.ts";
import * as rex from "./rex.ts";
import { STATE_DIR, type State } from "./state.ts";

/**
 * Inbox: paste a Slack thread, a Granola meeting, a Loom or Drive video, or
 * plain notes; an agent reads it with its own connectors and writes Linear
 * issue drafts to a file. orbis lists the drafts; you approve each one.
 */
export const INBOX_DIR = join(STATE_DIR, "inbox");
const INBOX_SESSION = "orbis-inbox";

export type Draft = {
  title: string;
  description: string;
  /** Team key or name the agent suggests, matched against the workspace's teams. */
  team?: string;
  project?: string;
  priority?: number;
  /** Set by orbis: the issue it became, or that it was dropped. */
  created?: string;
  dropped?: boolean;
};

export type Batch = {
  id: string;
  account: string;
  source: string;
  startedAt: string;
  summary?: string;
  drafts: Draft[];
  /** The agent has not written drafts.json yet. */
  pending: boolean;
  dir: string;
  /** Where the intake agent runs. */
  tab?: { sessionId: string; windowId: string };
};

type BatchFile = { account: string; source: string; startedAt: string; tab?: Batch["tab"] };

export function intakePrompt(source: string, workspace: string, out: string): string {
  return [
    `Turn the source below into Linear issue drafts for the "${workspace}" workspace.`,
    "",
    "Source:",
    source,
    "",
    "Read it with whatever tools you have (Slack, Granola, Google Drive, Loom, the web, local files).",
    "Do not create, edit or comment on anything in Linear or anywhere else: only write the file below.",
    "One draft per piece of work someone asked for or that clearly needs doing. Skip chit-chat and things already done.",
    "Titles: short, in the language of the source. Descriptions: for people, short sentences, with the link to the source.",
    "",
    `Write the result as JSON to ${out}:`,
    '{"summary": "one line on what the source is", "drafts": [{"title": "", "description": "", "team": "optional team key", "project": "optional project name", "priority": 0}]}',
    "priority: 0 none, 1 urgent, 2 high, 3 medium, 4 low.",
    "When the file is written, say so in one line and stop.",
  ].join("\n");
}

/** Start an intake agent for a source. Returns the batch id. */
export async function startIntake(opts: {
  state: State;
  account: string;
  acc: AccountConfig;
  source: string;
  focus: boolean;
}): Promise<string> {
  if (DEMO) throw new Error("Pasting a source is off in the demo");
  const id = `${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}-${Math.random().toString(36).slice(2, 6)}`;
  const dir = join(INBOX_DIR, id);
  await mkdir(dir, { recursive: true });
  const meta: BatchFile = { account: opts.account, source: opts.source, startedAt: new Date().toISOString() };
  await Bun.write(join(dir, "batch.json"), JSON.stringify(meta, null, 2));
  const out = join(dir, "drafts.json");
  opts.state.sessions ??= {};
  const session = await rex.ensureSession(INBOX_SESSION, dir, opts.state.sessions[INBOX_SESSION]);
  opts.state.sessions[INBOX_SESSION] = session.id;
  const short = opts.source.replace(/^https?:\/\/(www\.)?/, "").slice(0, 40);
  const tab = await rex.openIssueTab({
    sessionId: session.id,
    label: `Inbox ${short}`,
    cwd: dir,
    agentCmd: agentCommand(opts.acc.agent, intakePrompt(opts.source, opts.acc.workspace ?? opts.account, out)),
    focus: opts.focus,
    env: agentEnv(opts.acc),
    replaceWindow: session.firstWindow,
  });
  meta.tab = { sessionId: tab.sessionId, windowId: tab.windowId };
  await Bun.write(join(dir, "batch.json"), JSON.stringify(meta, null, 2));
  return id;
}

/** All batches, newest first. A batch is pending until its drafts.json exists and parses. */
export async function listBatches(): Promise<Batch[]> {
  if (DEMO) return [];
  if (!existsSync(INBOX_DIR)) return [];
  const out: Batch[] = [];
  for (const id of readdirSync(INBOX_DIR)) {
    const dir = join(INBOX_DIR, id);
    const meta = await Bun.file(join(dir, "batch.json")).json().catch(() => null) as BatchFile | null;
    if (!meta) continue;
    const drafts = await Bun.file(join(dir, "drafts.json")).json().catch(() => null) as { summary?: string; drafts?: Draft[] } | null;
    out.push({
      id,
      account: meta.account,
      source: meta.source,
      startedAt: meta.startedAt,
      summary: drafts?.summary,
      drafts: Array.isArray(drafts?.drafts) ? drafts!.drafts.filter((d) => d && typeof d.title === "string") : [],
      pending: !drafts,
      dir,
      ...(meta.tab ? { tab: meta.tab } : {}),
    });
  }
  return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

/** Record what happened to a draft (created as an issue, or dropped). */
export async function markDraft(batch: Batch, index: number, patch: Pick<Draft, "created" | "dropped">): Promise<void> {
  if (DEMO) return;
  const file = join(batch.dir, "drafts.json");
  const data = (await Bun.file(file).json()) as { summary?: string; drafts: Draft[] };
  data.drafts[index] = { ...data.drafts[index]!, ...patch };
  await Bun.write(file, JSON.stringify(data, null, 2));
}

/** Batches whose drafts are all created or dropped are done. */
export const openDrafts = (b: Batch) => b.drafts.filter((d) => !d.created && !d.dropped).length;
