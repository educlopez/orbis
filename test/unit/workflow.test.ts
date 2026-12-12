import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Point state and agent homes at a scratch folder before the modules load.
const scratch = mkdtempSync(join(tmpdir(), "orbis-unit-"));
process.env.XDG_STATE_HOME = join(scratch, "state");
process.env.HOME = scratch;

const { resumeCommand, latestCodexSession } = await import("../../src/agents.ts");
const { hasMedia, summarizeChecks } = await import("../../src/gh.ts");
const { describeLaunchd, describeRrule, isEmptyTree, removeEmptyTree } = await import("../../src/jobs.ts");
const { intakePrompt, listBatches, markDraft, openDrafts, INBOX_DIR } = await import("../../src/inbox.ts");
const { buildPrompt, localTask, agentEnv } = await import("../../src/launch.ts");
const { issueIdFromUrl } = await import("../../src/linear/updates.ts");
const { launchUsage } = await import("../../src/usage.ts");

const acc = { agent: "claude", pr: "Open a PR.", roots: [], repos: {} };

describe("PR review state", () => {
  test("checks roll up to fail, pending or pass", () => {
    expect(summarizeChecks([])).toBe("none");
    expect(summarizeChecks([{ status: "COMPLETED", conclusion: "SUCCESS" }, { state: "SUCCESS" }])).toBe("pass");
    expect(summarizeChecks([{ status: "IN_PROGRESS", conclusion: null }, { status: "COMPLETED", conclusion: "SUCCESS" }])).toBe("pending");
    expect(summarizeChecks([{ status: "IN_PROGRESS" }, { status: "COMPLETED", conclusion: "FAILURE" }])).toBe("fail");
    expect(summarizeChecks([{ state: "PENDING" }])).toBe("pending");
  });
  test("before/after media in a PR body", () => {
    expect(hasMedia("![antes](https://x/a.png)")).toBe(true);
    expect(hasMedia('<img src="x">')).toBe(true);
    expect(hasMedia("https://github.com/user-attachments/assets/abc")).toBe(true);
    expect(hasMedia("Plain text, no evidence.")).toBe(false);
  });
});

describe("scheduled jobs", () => {
  test("RRULE in words", () => {
    expect(describeRrule("FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=30;BYSECOND=0")).toBe("weekly Mo 09:30");
    expect(describeRrule("FREQ=HOURLY;INTERVAL=4")).toBe("every 4 h");
    expect(describeRrule("FREQ=MINUTELY;INTERVAL=30")).toBe("every 30 min");
    expect(describeRrule("FREQ=MONTHLY;BYMONTH=1;BYMONTHDAY=5;BYHOUR=10;BYMINUTE=0;COUNT=1")).toBe("monthly day 5 10:00 (once)");
  });
  test("launchd schedule in words", () => {
    expect(describeLaunchd({ StartCalendarInterval: { Weekday: 5, Hour: 18, Minute: 30 } })).toBe("Fri 18:30");
    expect(describeLaunchd({ StartCalendarInterval: { Hour: 8, Minute: 0 } })).toBe("daily 08:00");
    expect(describeLaunchd({ StartInterval: 1800 })).toBe("every 30 min");
    expect(describeLaunchd({ KeepAlive: true })).toBe("always on");
  });
});

describe("prompts", () => {
  const issue = localTask("personal", "Arreglar el menú móvil", "", "/r/site");
  test("local task gets a task/ branch and no issue URL", () => {
    expect(issue.branch).toBe("task/arreglar-el-menu-movil");
    expect(issue.id).toMatch(/^T-/);
    const p = buildPrompt(issue, acc, { local: true });
    expect(p).toContain("Task: Arreglar el menú móvil");
    expect(p).not.toContain("Linear issue");
  });
  test("preamble goes first and goal mode adds the done condition", () => {
    const p = buildPrompt(issue, { ...acc, preamble: "Read the notes first.", goal: "Prove it with tests." }, { goal: true });
    expect(p.startsWith("Read the notes first.")).toBe(true);
    expect(p).toContain("Goal mode: Prove it with tests.");
    expect(buildPrompt(issue, acc)).not.toContain("Goal mode");
  });
  test("intake prompt forbids writing to Linear and names the output file", () => {
    const p = intakePrompt("https://slack.com/archives/C1/p1", "Sapira", "/tmp/out.json");
    expect(p).toContain("Do not create, edit or comment on anything in Linear");
    expect(p).toContain("/tmp/out.json");
  });
  test("account env expands ~", () => {
    expect(agentEnv({ ...acc, env: { CLAUDE_CONFIG_DIR: "~/.claude-personal" } })).toEqual({ CLAUDE_CONFIG_DIR: `${scratch}/.claude-personal` });
  });
  test("issue id from a Linear URL", () => {
    expect(issueIdFromUrl("https://linear.app/sapira-ai/issue/SAI-9275/email-mostrar#comment-1")).toBe("SAI-9275");
    expect(issueIdFromUrl("https://linear.app/sapira-ai/project/dguard")).toBeNull();
  });
});

describe("resume", () => {
  test("each agent reopens its own conversation in the worktree", () => {
    expect(resumeCommand("claude", "/w")).toEqual(["claude", "--continue"]);
    expect(resumeCommand("grok", "/w")).toEqual(["grok", "--continue"]);
    expect(resumeCommand("opencode", "/w")).toEqual(["opencode", "--continue"]);
    expect(resumeCommand("codex", "/nowhere")).toEqual(["codex", "resume", "--last"]);
  });
  test("codex resumes the session that ran in this folder", () => {
    const day = join(scratch, ".codex", "sessions", "2026", "12", "12");
    mkdirSync(day, { recursive: true });
    const id = "01a26767-260c-7fe0-946a-9c63f02364fa";
    writeFileSync(join(day, `rollout-2026-12-12T00-19-03-${id}.jsonl`), `{"type":"session_meta","payload":{"cwd":"/w/issue-1"}}\n`);
    writeFileSync(join(day, "rollout-2026-12-12T00-19-08-01a26767-3cfc-7340-8ddd-4584181f43c6.jsonl"), `{"payload":{"cwd":"/w/other"}}\n`);
    expect(latestCodexSession("/w/issue-1")).toBe(id);
    expect(resumeCommand("codex", "/w/issue-1")).toEqual(["codex", "resume", id]);
  });
});

describe("Grok usage", () => {
  test("adds up finished turns from updates.jsonl", async () => {
    const wt = "/Users/x/Developer/site.worktrees/feat-a";
    const dir = join(scratch, ".grok", "sessions", encodeURIComponent(wt), "s1");
    mkdirSync(dir, { recursive: true });
    const line = (t: number, upd: object) => JSON.stringify({ timestamp: t, method: "_x.ai/session/update", params: { update: upd } });
    writeFileSync(
      join(dir, "updates.jsonl"),
      [
        line(1000, { sessionUpdate: "hook_execution" }),
        line(1060, { sessionUpdate: "turn_completed", usage: { totalTokens: 1500 } }),
        line(1120, { sessionUpdate: "turn_completed", usage: { totalTokens: 2500 } }),
      ].join("\n") + "\n",
    );
    const u = await launchUsage({ agent: "grok", worktree: wt, startedAt: new Date().toISOString() } as never);
    expect(u).toEqual({ tokens: 4000, activeMs: 120_000 });
  });
});

describe("inbox drafts", () => {
  test("a batch is pending until drafts.json exists, then drafts can be created or dropped", async () => {
    const dir = join(INBOX_DIR, "b1");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "batch.json"), JSON.stringify({ account: "sapira", source: "notes", startedAt: "2026-12-12T10:00:00Z" }));
    let [b] = await listBatches();
    expect(b!.pending).toBe(true);
    writeFileSync(join(dir, "drafts.json"), JSON.stringify({ summary: "Call", drafts: [{ title: "A", description: "a" }, { title: "B", description: "b" }] }));
    [b] = await listBatches();
    expect(b!.pending).toBe(false);
    expect(openDrafts(b!)).toBe(2);
    await markDraft(b!, 0, { created: "SAI-1" });
    await markDraft(b!, 1, { dropped: true });
    [b] = await listBatches();
    expect(openDrafts(b!)).toBe(0);
    expect(b!.drafts[0]!.created).toBe("SAI-1");
  });
});

describe("folders left behind", () => {
  test("an empty tree is removed with its empty .worktrees parent; a folder with a file is kept", () => {
    const parent = join(scratch, "site.worktrees");
    mkdirSync(join(parent, "fix", "a", "b"), { recursive: true });
    expect(isEmptyTree(join(parent, "fix"))).toBe(true);
    removeEmptyTree(join(parent, "fix"));
    expect(require("node:fs").existsSync(parent)).toBe(false);
    mkdirSync(join(scratch, "other.worktrees", "wip"), { recursive: true });
    writeFileSync(join(scratch, "other.worktrees", "wip", "notes.md"), "keep");
    expect(() => removeEmptyTree(join(scratch, "other.worktrees", "wip"))).toThrow("not empty");
  });
});
