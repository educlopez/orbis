import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentCommand } from "../../src/agents.ts";
import { accountNameFor } from "../../src/linear/mcp.ts";
import { editText, fitHints, plainText, priorityMark, tabLabel, type Key } from "../../src/tui/theme.ts";

const key = (k: Partial<Key>): Key => ({ name: "", sequence: "", ctrl: false, meta: false, shift: false, ...k });

describe("editText", () => {
  test("types printable text and pastes", () => {
    expect(editText("ab", key({ name: "c", sequence: "c" }))).toBe("abc");
    expect(editText("", key({ sequence: "~/Developer, ~/code" }))).toBe("~/Developer, ~/code");
  });
  test("backspace, ctrl+u and ctrl+w edit", () => {
    expect(editText("abc", key({ name: "backspace" }))).toBe("ab");
    expect(editText("abc", key({ name: "u", ctrl: true }))).toBe("");
    expect(editText("one two", key({ name: "w", ctrl: true }))).toBe("one ");
  });
  test("ignores enter, escape and arrows", () => {
    expect(editText("a", key({ name: "return", sequence: "\r" }))).toBeNull();
    expect(editText("a", key({ name: "escape", sequence: "\x1b" }))).toBeNull();
    expect(editText("a", key({ name: "up", sequence: "\x1b[A" }))).toBeNull();
  });
});

describe("plainText", () => {
  test("strips markdown the details pane cannot render", () => {
    expect(plainText("## Title\n\nSee **this** and `code` in [docs](https://x.y).\n\n\n\nEnd")).toBe(
      "Title\n\nSee this and code in docs.\n\nEnd",
    );
    expect(plainText("![shot](https://img)")).toBe("[image]");
  });
});

describe("priorityMark", () => {
  test("maps Linear priorities", () => {
    expect(priorityMark(1).label).toBe("Urgent");
    expect(priorityMark(4).label).toBe("Low");
    expect(priorityMark(0).label).toBe("No priority");
  });
});

describe("layout", () => {
  test("tab labels shrink to fit", () => {
    expect(tabLabel("Backlog", 99)).toBe(" Backlog");
    expect(tabLabel("Backlog", 3)).toBe(" Bac");
    expect(tabLabel("Backlog", 0)).toBe("");
  });
  test("fitHints drops hints from the end but keeps help", () => {
    const hints: Array<[string, string]> = [["enter", "launch"], ["b", "background"], ["x", "mark"], ["?", "help"]];
    expect(fitHints(hints, 200)).toEqual(hints);
    const fit = fitHints(hints, 28);
    expect(fit.at(-1)).toEqual(["?", "help"]);
    expect(fit.length).toBeLessThan(hints.length);
  });
});

describe("accounts", () => {
  test("account name comes from the workspace URL", () => {
    const me = (url: string) => ({ user: { name: "U", email: "" }, workspace: { name: "W", url } });
    expect(accountNameFor(me("https://linear.app/edu-design"))).toBe("edu-design");
    expect(accountNameFor(me("https://linear.app/Sapira_AI/"))).toBe("sapira-ai");
  });
});

describe("agents", () => {
  test("each agent gets the prompt the way its CLI takes it", () => {
    expect(agentCommand("claude", "do it")).toEqual(["claude", "do it"]);
    expect(agentCommand("opencode", "do it")).toEqual(["opencode", "--prompt", "do it"]);
    expect(agentCommand("unknown-cli", "do it")).toEqual(["unknown-cli", "do it"]);
  });
});

describe("config", () => {
  test("missing file means no accounts, so the first-run wizard opens", async () => {
    process.env.XDG_CONFIG_HOME = mkdtempSync(join(tmpdir(), "orbis-cfg-"));
    const { loadConfig } = await import(`../../src/config.ts?empty=${Date.now()}`);
    expect(await loadConfig()).toEqual({ notify: true, auto_update: true, accounts: {} });
  });
  test("old pr_flow configs become a PR instruction", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orbis-cfg-"));
    mkdirSync(join(dir, "orbis"));
    writeFileSync(
      join(dir, "orbis", "config.toml"),
      '[accounts.personal]\nagent = "claude"\npr_flow = "haz-pr"\nroots = ["~/Developer"]\n',
    );
    process.env.XDG_CONFIG_HOME = dir;
    const { loadConfig } = await import(`../../src/config.ts?old=${Date.now()}`);
    const cfg = await loadConfig();
    expect(cfg.accounts.personal.pr).toBe("Open the pull request with the haz-pr skill.");
    expect(cfg.accounts.personal.repos).toEqual({});
    expect("pr_flow" in cfg.accounts.personal).toBe(false);
  });
});
