import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// State (update cache) goes to a scratch folder before the modules load.
const scratch = mkdtempSync(join(tmpdir(), "orbis-features-"));
process.env.XDG_STATE_HOME = join(scratch, "state");

const { normalize, tokens, rankIssues, scoreIssue, haystack, uniqueIssues } = await import("../../src/search.ts");
const { compareVersions, installMethod, updateDisabled, fetchLatest, latestRelease, updateMessage } = await import("../../src/update.ts");
const { runDoctor, doctorFailed, formatDoctor } = await import("../../src/doctor.ts");
const { toGithubIssue, githubBranch, githubNumber, searchCalls, githubIssues } = await import("../../src/github/issues.ts");
const { integrationRequestUrl, OTHER_TOOLS } = await import("../../src/integrations.ts");
const { buildPrompt } = await import("../../src/launch.ts");
type Issue = import("../../src/linear/issues.ts").Issue;
type DoctorDeps = import("../../src/doctor.ts").DoctorDeps;

const issue = (over: Partial<Issue>): Issue => ({
  account: "acme",
  id: "ACME-1",
  uuid: "u",
  title: "Untitled",
  description: "",
  url: "https://linear.app/acme/issue/ACME-1",
  branch: "acme-1",
  status: "Todo",
  statusType: "unstarted",
  priority: 0,
  project: "Web",
  team: "ACME",
  labels: [],
  parentId: null,
  assignee: null,
  updatedAt: "2026-12-01T00:00:00.000Z",
  ...over,
});

describe("search normalization", () => {
  test("lowercases, strips accents and collapses spaces", () => {
    expect(normalize("  Diseño   Móvil ÀÉÎ ")).toBe("diseno movil aei");
    expect(tokens("Añadir  Búsqueda")).toEqual(["anadir", "busqueda"]);
    expect(tokens("   ")).toEqual([]);
  });
});

describe("search ranking", () => {
  const parent = issue({ id: "PHA-14", title: "Onboarding rework", statusType: "started", status: "In Progress" });
  // The case from the founder: a backlog sub-issue hidden under its parent.
  const sub = issue({ id: "PHA-86", title: "Copy for the empty state", statusType: "backlog", status: "Backlog", parentId: "PHA-14" });
  const other = issue({ id: "PHA-8", title: "Empty state illustration", description: "copy reviewed by design" });
  const descOnly = issue({ id: "PHA-30", title: "Settings page", description: "Fix the onboarding copy" });
  const pool = [parent, sub, other, descOnly];

  test("exact identifier ranks first, in any spelling", () => {
    for (const q of ["PHA-86", "pha-86", "pha86", "PHA 86"]) expect(rankIssues(q, pool)[0]?.id).toBe("PHA-86");
    expect(rankIssues("PHA-8", pool)[0]?.id).toBe("PHA-8");
  });

  test("finds a backlog sub-issue by its parent's title and by its parent's id", () => {
    expect(rankIssues("onboarding empty", pool).map((i) => i.id)).toContain("PHA-86");
    expect(rankIssues("PHA-14 copy", pool).map((i) => i.id)).toContain("PHA-86");
  });

  test("title word prefix beats description", () => {
    const r = rankIssues("copy", pool).map((i) => i.id);
    expect(r[0]).toBe("PHA-86");
    expect(r.indexOf("PHA-86")).toBeLessThan(r.indexOf("PHA-30"));
    expect(r).toContain("PHA-8");
  });

  test("every word must match somewhere", () => {
    expect(rankIssues("empty settings", pool)).toEqual([]);
    expect(rankIssues("settings onboarding", pool).map((i) => i.id)).toEqual(["PHA-30"]);
  });

  test("accent and case insensitive, and one typo away still matches the title", () => {
    const acc = issue({ id: "ACME-9", title: "Añadir búsqueda global" });
    expect(rankIssues("BUSQUEDA", [acc]).length).toBe(1);
    expect(rankIssues("busqeda", [acc]).length).toBe(1);
    expect(rankIssues("zzzz", [acc]).length).toBe(0);
  });

  test("a GitHub issue is found by repo and number", () => {
    const g = issue({ id: "web#123", title: "Login loop", project: "web", team: "acme/web" });
    expect(rankIssues("#123", [g]).length).toBe(1);
    expect(rankIssues("web 123", [g]).length).toBe(1);
    expect(rankIssues("web#123", [g, issue({ id: "web#12" })])[0]?.id).toBe("web#123");
  });

  test("matches labels and project", () => {
    const l = issue({ id: "ACME-5", title: "Thing", labels: ["Frontend"], project: "Mobile App" });
    expect(scoreIssue("frontend", haystack(l))).toBeGreaterThan(0);
    expect(scoreIssue("mobile", haystack(l))).toBeGreaterThan(0);
    expect(scoreIssue("", haystack(l))).toBe(0);
  });

  test("ties keep started work first", () => {
    const a = issue({ id: "A-1", title: "Report", statusType: "backlog" });
    const b = issue({ id: "B-1", title: "Report", statusType: "started" });
    expect(rankIssues("report", [a, b]).map((i) => i.id)).toEqual(["B-1", "A-1"]);
  });

  test("uniqueIssues drops repeats by account and id", () => {
    expect(uniqueIssues([sub, { ...sub }, issue({ id: "PHA-86", account: "other" })]).length).toBe(2);
  });
});

describe("update check", () => {
  test("compares versions", () => {
    expect(compareVersions("0.2.0", "0.1.0")).toBeGreaterThan(0);
    expect(compareVersions("v0.10.0", "0.9.9")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("1.0", "1.0.0")).toBe(0);
    expect(compareVersions("1.0.0-beta.2", "1.0.0")).toBeLessThan(0);
    expect(compareVersions("1.0.0-beta.10", "1.0.0-beta.2")).toBeGreaterThan(0);
    expect(compareVersions("0.1.0", "0.1.1")).toBeLessThan(0);
  });

  test("tells Homebrew, a plain binary and the source apart", () => {
    expect(installMethod("/opt/homebrew/Caskroom/orbis/0.2.0/orbis", "")).toBe("brew");
    expect(installMethod("/usr/local/Caskroom/orbis/0.2.0/orbis", "")).toBe("brew");
    expect(installMethod("/Users/x/bin/orbis", "")).toBe("binary");
    expect(installMethod("/Users/x/.bun/bin/bun", "/Users/x/orbis/src/cli.ts")).toBe("source");
  });

  test("never checks from source, in demo mode or with ORBIS_NO_UPDATE", () => {
    expect(updateDisabled({}, {}, "brew")).toBeNull();
    expect(updateDisabled({}, { ORBIS_NO_UPDATE: "1" }, "brew")).not.toBeNull();
    expect(updateDisabled({}, { ORBIS_DEMO: "1" }, "brew")).not.toBeNull();
    expect(updateDisabled({}, {}, "source")).not.toBeNull();
  });

  test("reads the tag, and gives up quietly on errors and slow answers", async () => {
    const ok = async () => new Response(JSON.stringify({ tag_name: "v0.3.1" }), { status: 200 });
    expect(await fetchLatest(ok)).toBe("0.3.1");
    expect(await fetchLatest(async () => new Response("nope", { status: 403 }))).toBeNull();
    expect(await fetchLatest(async () => Promise.reject(new Error("offline")))).toBeNull();
    const slow = (_: string, init?: RequestInit) =>
      new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    expect(await fetchLatest(slow, 50)).toBeNull();
  });

  test("caches the latest release for 6 hours", async () => {
    let calls = 0;
    const fetcher = async () => (calls++, new Response(JSON.stringify({ tag_name: "v0.4.0" })));
    const now = Date.parse("2026-12-13T10:00:00Z");
    expect(await latestRelease({ fetcher, now, force: true })).toBe("0.4.0");
    expect(await latestRelease({ fetcher, now: now + 3600_000 })).toBe("0.4.0");
    expect(calls).toBe(1);
    await latestRelease({ fetcher, now: now + 7 * 3600_000 });
    expect(calls).toBe(2);
  });

  test("messages", () => {
    expect(updateMessage({ kind: "updated", latest: "0.4.0" })).toBe("Updated to v0.4.0, restart orbis to use it");
    expect(updateMessage({ kind: "current", version: "0.1.0" })).toBeNull();
    expect(updateMessage({ kind: "available", version: "0.1.0", latest: "0.4.0", command: "brew install x" })).toContain("brew install x");
  });
});

describe("doctor", () => {
  const ok = { ok: true, code: 0, stdout: "", stderr: "" };
  const deps = (over: Partial<DoctorDeps> = {}): DoctorDeps => ({
    readConfig: async () => ({ text: '[accounts.acme]\nagent = "claude"\n', path: "/cfg/config.toml" }),
    loadConfig: async () => ({
      notify: true,
      accounts: {
        acme: { agent: "claude", pr: "x", roots: ["/code"], repos: { Web: "/code/web" } },
        gh: { kind: "github", watch: ["acme/web"], agent: "codex", pr: "x", roots: ["/code"], repos: {} },
      },
    }),
    loadState: async () => ({ launches: {} }),
    which: (cmd) => `/usr/bin/${cmd}`,
    run: async (cmd) => (cmd[0] === "sw_vers" ? { ...ok, stdout: "15.2" } : ok),
    exists: () => true,
    isDir: () => true,
    hasCredentials: async () => true,
    linearWhoami: async () => ({ user: "Ana", workspace: "Acme" }),
    orphans: async () => 0,
    latest: async () => "0.1.0",
    version: "0.1.0",
    installMethod: () => "brew",
    platform: "darwin",
    ...over,
  });
  const by = (checks: Awaited<ReturnType<typeof runDoctor>>, name: string) => checks.find((c) => c.name === name);

  test("all good", async () => {
    const checks = await runDoctor(deps());
    expect(doctorFailed(checks)).toBe(false);
    expect(checks.every((c) => c.status === "ok")).toBe(true);
    expect(by(checks, "account acme")?.detail).toContain("Ana @ Acme");
    expect(by(checks, "account gh")?.detail).toContain("acme/web");
    expect(formatDoctor(checks)).toContain("Everything looks fine");
  });

  test("a broken config fails with a fix, and the other checks still run", async () => {
    const checks = await runDoctor(deps({ readConfig: async () => ({ text: "[accounts\nbroken", path: "/cfg/config.toml" }) }));
    expect(by(checks, "config")?.status).toBe("fail");
    expect(by(checks, "config")?.fix).toBeTruthy();
    expect(by(checks, "rex")?.status).toBe("ok");
    expect(doctorFailed(checks)).toBe(true);
  });

  test("missing login, rex down, gh logged out, agent missing, repo gone, old macOS", async () => {
    const checks = await runDoctor(
      deps({
        hasCredentials: async () => false,
        which: (cmd) => (cmd === "codex" ? null : `/usr/bin/${cmd}`),
        run: async (cmd) =>
          cmd[0] === "rex" ? { ok: false, code: 1, stdout: "", stderr: "connection refused" }
          : cmd[0] === "gh" ? { ok: false, code: 1, stdout: "", stderr: "not logged in" }
          : cmd[0] === "sw_vers" ? { ...ok, stdout: "12.6" }
          : ok,
        exists: (p) => p !== "/code/web",
      }),
    );
    for (const name of ["account acme", "account gh", "rex", "gh", "agent codex", "repos", "macos"]) {
      expect(by(checks, name)?.status).toBe("fail");
      expect(by(checks, name)?.fix).toBeTruthy();
    }
    expect(by(checks, "agent claude")?.status).toBe("ok");
  });

  test("warns on stale sessions, leftover worktrees and a newer release", async () => {
    const launch = { key: "acme:ACME-1", account: "acme", issueId: "ACME-1", worktree: "/gone", phase: "working" } as never;
    const checks = await runDoctor(
      deps({
        loadState: async () => ({ launches: { "acme:ACME-1": launch } }),
        exists: (p) => p !== "/gone",
        orphans: async () => 2,
        latest: async () => "0.2.0",
      }),
    );
    expect(by(checks, "sessions")?.status).toBe("warn");
    expect(by(checks, "sessions")?.fix).toContain("orbis cleanup acme ACME-1 --force");
    expect(by(checks, "worktrees")?.status).toBe("warn");
    expect(by(checks, "version")?.status).toBe("warn");
    expect(by(checks, "version")?.fix).toBe("orbis update");
    expect(doctorFailed(checks)).toBe(false);
  });

  test("a check that throws becomes a fail instead of stopping the rest", async () => {
    const checks = await runDoctor(deps({ linearWhoami: async () => Promise.reject(new Error("401")) }));
    expect(by(checks, "account acme")?.status).toBe("fail");
    expect(by(checks, "macos")?.status).toBe("ok");
  });
});

describe("GitHub issues", () => {
  const raw = {
    number: 123,
    title: "Fix the login: Señal rota!",
    body: "Steps to reproduce",
    url: "https://github.com/acme/web/issues/123",
    state: "open",
    labels: [{ name: "bug" }],
    repository: { name: "web", nameWithOwner: "acme/web" },
    updatedAt: "2026-12-10T00:00:00Z",
    assignees: [{ login: "ana" }],
  };

  test("maps to the issue model", () => {
    const i = toGithubIssue("gh", raw);
    expect(i.id).toBe("web#123");
    expect(i.branch).toBe("issue-123-fix-the-login-senal-rota");
    expect(i.project).toBe("web");
    expect(i.team).toBe("acme/web");
    expect(i.repo).toBe("acme/web");
    expect(i.statusType).toBe("unstarted");
    expect(i.labels).toEqual(["bug"]);
    expect(i.assignee).toBe("ana");
    expect(i.provider).toBe("github");
    expect(i.parentId).toBeNull();
    expect(githubNumber(i.id)).toBe(123);
  });

  test("branch names stay short and clean", () => {
    expect(githubBranch(7, "")).toBe("issue-7");
    expect(githubBranch(7, "A".repeat(80)).length).toBeLessThanOrEqual(50);
    expect(githubBranch(7, "word ".repeat(20))).not.toMatch(/-$/);
  });

  test("one search for the repos, one per owner, and everything when the list is empty", () => {
    const calls = searchCalls(["acme/web", "acme/api", "globex"], ["--assignee", "@me"]);
    expect(calls.length).toBe(2);
    expect(calls[0]).toEqual(expect.arrayContaining(["--repo", "acme/web", "--repo", "acme/api"]));
    expect(calls[1]).toEqual(expect.arrayContaining(["--owner", "globex"]));
    expect(searchCalls([], []).length).toBe(1);
  });

  test("lists assigned open issues and drops duplicates", async () => {
    const seen: string[][] = [];
    const runner = async (cmd: string[]) => (seen.push(cmd), { ok: true, code: 0, stdout: JSON.stringify([raw]), stderr: "" });
    const acc = { kind: "github" as const, watch: ["acme/web", "acme"], agent: "claude", pr: "x", roots: [], repos: {} };
    const list = await githubIssues("gh", acc, runner);
    expect(list.length).toBe(1);
    expect(seen[0]).toEqual(expect.arrayContaining(["--assignee", "@me", "--state", "open"]));
  });

  test("the launch prompt asks for Fixes #N in the PR body", () => {
    const acc = { agent: "claude", pr: "Open a PR.", roots: [], repos: {} };
    const p = buildPrompt(toGithubIssue("gh", raw), acc);
    expect(p).toContain("Work on GitHub issue acme/web#123");
    expect(p).toContain("Fixes #123");
    expect(buildPrompt(issue({}), acc)).not.toContain("Fixes #");
  });
});

describe("integration requests", () => {
  test("prefilled new-issue URL on the releases repo", () => {
    const url = new URL(integrationRequestUrl("Jira"));
    expect(url.origin + url.pathname).toBe("https://github.com/educlopez/orbis-releases/issues/new");
    expect(url.searchParams.get("title")).toBe("Integration request: Jira");
    expect(url.searchParams.get("body")).toContain("Tool: Jira");
    expect(OTHER_TOOLS).toContain("Other");
  });
});

describe("agent reports, PR diffs and PR images", async () => {
  const { claudeReport, codexReport } = await import("../../src/report.ts");
  const { splitDiff, imageUrls } = await import("../../src/gh.ts");
  const { findRepos } = await import("../../src/tui/data.ts");

  test("Claude: last main-thread assistant text, skipping tool-only entries and subagents", () => {
    const lines = [
      JSON.stringify({ type: "assistant", timestamp: "t1", message: { content: [{ type: "text", text: "first" }] } }),
      JSON.stringify({ type: "assistant", timestamp: "t2", message: { content: [{ type: "text", text: "**done**" }, { type: "text", text: "PR open" }] } }),
      JSON.stringify({ type: "assistant", timestamp: "t3", message: { content: [{ type: "tool_use", name: "Bash" }] } }),
      JSON.stringify({ type: "assistant", isSidechain: true, timestamp: "t4", message: { content: [{ type: "text", text: "subagent" }] } }),
      JSON.stringify({ type: "user", message: { content: "ok" } }),
    ];
    expect(claudeReport(lines)).toEqual({ text: "**done**\n\nPR open", at: "t2" });
    expect(claudeReport([])).toBeNull();
  });

  test("Codex: task_complete wins, assistant message is the fallback", () => {
    const msg = JSON.stringify({ timestamp: "a", type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "partial" }] } });
    const done = JSON.stringify({ timestamp: "b", type: "event_msg", payload: { type: "task_complete", last_agent_message: "final" } });
    expect(codexReport([msg, done])).toEqual({ text: "final", at: "b" });
    expect(codexReport([msg])).toEqual({ text: "partial", at: "a" });
  });

  test("splitDiff gives one patch per file with its path", () => {
    const d = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-x\n+y\ndiff --git a/b.md b/b.md\nnew file mode 100644\n--- /dev/null\n+++ b/b.md\n@@ -0,0 +1 @@\n+hi\n";
    const files = splitDiff(d);
    expect(files.map((f) => f.path)).toEqual(["a.ts", "b.md"]);
    expect(files[1]!.patch.startsWith("diff --git a/b.md")).toBe(true);
  });

  test("imageUrls finds markdown, <img> and bare attachments, skips videos", () => {
    const body = [
      "![before](https://x.io/a.png)",
      '<img width="300" src="https://github.com/user-attachments/assets/abc-1">',
      "https://github.com/user-attachments/assets/def-2",
      "![clip](https://x.io/b.mp4)",
      "![before](https://x.io/a.png)",
    ].join("\n");
    expect(imageUrls(body)).toEqual(["https://x.io/a.png", "https://github.com/user-attachments/assets/abc-1", "https://github.com/user-attachments/assets/def-2"]);
  });

  test("findRepos accepts a folder that is itself a repo", () => {
    const dir = mkdtempSync(join(tmpdir(), "orbis-root-"));
    mkdirSync(join(dir, ".git"));
    expect(findRepos([dir])).toEqual([dir]);
  });
});

describe("GitHub repos: pick from gh, find clones by remote, clone when missing", async () => {
  const { githubSlug, listGhRepos, clonesByRemote, cloneParents, cloneTarget, newPicker, pickerKey, pickerRows } = await import("../../src/github/repos.ts");
  const ok = (stdout: string) => ({ ok: true, code: 0, stdout, stderr: "" });
  const key = (name: string, sequence = ""): import("../../src/tui/theme.ts").Key => ({ name, sequence, ctrl: false, meta: false, shift: false });

  test("githubSlug reads https and ssh remotes, and nothing else", () => {
    expect(githubSlug("https://github.com/Acme/Web.git")).toBe("acme/web");
    expect(githubSlug("https://github.com/acme/web")).toBe("acme/web");
    expect(githubSlug("git@github.com:acme/web.git")).toBe("acme/web");
    expect(githubSlug("ssh://git@github.com/acme/web.git")).toBe("acme/web");
    expect(githubSlug("https://user@github.com/acme/web.git")).toBe("acme/web");
    expect(githubSlug("https://gitlab.com/acme/web.git")).toBeNull();
    expect(githubSlug("")).toBeNull();
  });

  test("listGhRepos merges the user's and each org's repos, drops archived, newest push first", async () => {
    const seen: string[][] = [];
    const runner = async (cmd: string[]) => {
      seen.push(cmd);
      if (cmd[2] === "user/orgs") return ok("acme");
      if (cmd[3] === "acme") return ok(JSON.stringify([{ nameWithOwner: "acme/web", pushedAt: "2026-03-01", isArchived: false }, { nameWithOwner: "acme/old", pushedAt: "2026-04-01", isArchived: true }]));
      return ok(JSON.stringify([{ nameWithOwner: "me/dots", pushedAt: "2026-01-01", isArchived: false }, { nameWithOwner: "acme/web", pushedAt: "2026-03-01", isArchived: false }]));
    };
    const repos = await listGhRepos(runner);
    expect(repos.map((r) => r.nameWithOwner)).toEqual(["acme/web", "me/dots"]);
    expect(seen.some((c) => c.includes("--json") && c.includes("nameWithOwner,pushedAt,isArchived"))).toBe(true);
  });

  test("clonesByRemote finds a clone whatever its folder is called", async () => {
    const runner = async (cmd: string[]) =>
      cmd[2] === "/code/website" ? ok("git@github.com:acme/web.git") : cmd[2] === "/code/x" ? ok("https://gitlab.com/a/b") : { ok: false, code: 2, stdout: "", stderr: "no origin" };
    const map = await clonesByRemote(["/code/website", "/code/x", "/code/none"], runner);
    expect(map.get("acme/web")).toBe("/code/website");
    expect(map.size).toBe(1);
    expect(cloneParents(["/a/b/web", "/a/b/api", "/c/d"])).toEqual(["/a/b", "/c"]);
  });

  test("cloneTarget picks a free folder under the root", () => {
    const root = mkdtempSync(join(tmpdir(), "orbis-clone-"));
    expect(cloneTarget(root, "acme/web")).toBe(join(root, "web"));
    mkdirSync(join(root, "web"));
    expect(cloneTarget(root, "acme/web")).toBe(join(root, "web-acme"));
  });

  test("picker: type to filter, space toggles, row 0 is every issue, enter returns the watch list", () => {
    let p = { ...newPicker(["globex"]), repos: [{ nameWithOwner: "acme/web", pushedAt: "2" }, { nameWithOwner: "acme/api", pushedAt: "1" }] };
    // Watch entries gh does not list (an owner) stay as rows so they keep working.
    expect(pickerRows(p)).toEqual(["globex", "acme/web", "acme/api"]);
    for (const ch of "api") p = pickerKey(p, key(ch, ch)) as typeof p;
    expect(pickerRows(p)).toEqual(["acme/api"]);
    expect(p.index).toBe(1);
    p = pickerKey(p, key("space", " ")) as typeof p;
    expect(p.selected).toEqual(["globex", "acme/api"]);
    expect(p.filter).toBe("api");
    expect(pickerKey(p, key("return"))).toEqual({ done: ["globex", "acme/api"] });
    p = pickerKey(p, key("up")) as typeof p;
    p = pickerKey(p, key("space", " ")) as typeof p;
    expect(pickerKey(p, key("return"))).toEqual({ done: [] });
  });
});
