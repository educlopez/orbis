#!/usr/bin/env bun
import { installedAgents } from "./agents.ts";
import { CONFIG_PATH, isGithub, loadConfig, PR_PRESETS, repoFor, saveConfig, suggestRoots } from "./config.ts";
import { ghAuthOk, githubIssues } from "./github/issues.ts";
import { cleanupLaunch, launchIssue, syncLaunch } from "./launch.ts";
import { closeLinear, connectAccount, myIssues } from "./linear/issues.ts";
import { accountNameFor, callTool, connectNewAccount, type WhoAmI } from "./linear/mcp.ts";
import { hasCredentials } from "./linear/oauth.ts";
import { expandHome } from "./sh.ts";
import { keyOf, loadState, saveState } from "./state.ts";
import pkg from "../package.json" with { type: "json" };

const [cmd, ...rest] = process.argv.slice(2);
const flag = (name: string) => rest.includes(`--${name}`);
const opt = (name: string) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : undefined;
};

async function main() {
  if (cmd === "--version" || cmd === "-v" || cmd === "version") return console.log(pkg.version);
  // Before the config loads: doctor has to work when the config is broken.
  if (cmd === "doctor") {
    const { runDoctor, formatDoctor, doctorFailed } = await import("./doctor.ts");
    const checks = await runDoctor();
    console.log(flag("json") ? JSON.stringify({ ok: !doctorFailed(checks), checks }, null, 2) : formatDoctor(checks));
    if (doctorFailed(checks)) process.exitCode = 1;
    return;
  }
  if (cmd === "update") {
    const u = await import("./update.ts");
    const method = u.installMethod();
    console.log(`orbis v${u.VERSION}, checking the latest release…`);
    const latest = await u.latestRelease({ force: true });
    if (!latest) throw new Error("could not read the latest release from GitHub (offline, or rate limited: try again later)");
    if (u.compareVersions(latest, u.VERSION) <= 0) return console.log(`v${u.VERSION} is the latest`);
    if (method === "source") return console.log(`v${latest} is out. You run orbis from source: git pull in the checkout, then bun install`);
    if (method !== "brew" || flag("check")) return console.log(`v${latest} is out. Update: ${method === "brew" ? u.UPGRADE_COMMAND.join(" ") : u.INSTALL_COMMAND}`);
    console.log(`Updating to v${latest}: ${u.UPGRADE_COMMAND.join(" ")}`);
    const proc = Bun.spawn(u.UPGRADE_COMMAND, { stdout: "inherit", stderr: "inherit", stdin: "inherit" });
    if ((await proc.exited) !== 0) throw new Error("brew upgrade failed");
    console.log(`Updated to v${latest}`);
    return;
  }
  const cfg = await loadConfig();
  switch (cmd) {
    case undefined:
    case "ui": {
      const { startTui } = await import("./tui/main.tsx");
      await startTui();
      return;
    }
    case "auth": {
      // orbis auth          connect a new workspace (the TUI does the same from Settings)
      // orbis auth <name>   log in again to one that is configured
      const account = rest[0];
      if (account && !cfg.accounts[account]) throw new Error(`no account ${account}; run orbis auth to add one`);
      if (account && isGithub(cfg.accounts[account])) {
        console.log((await ghAuthOk()) ? `${account}: gh is logged in` : `${account}: gh is not logged in; run gh auth login`);
        return;
      }
      if (account) {
        const c = await connectAccount(account);
        const me = await callTool<WhoAmI>(c, "whoami");
        console.log(`${account}: ${me.user.name} @ ${me.workspace.name}`);
        return;
      }
      console.log("Opening Linear in your browser…");
      const { name, me } = await connectNewAccount({
        nameFor: (m) => Object.entries(cfg.accounts).find(([, a]) => a.url === m.workspace.url)?.[0] ?? accountNameFor(m),
        onAuthUrl: (url) => console.log(`If it does not open, visit:\n${url}`),
      });
      cfg.accounts[name] ??= { agent: installedAgents()[0] ?? "claude", pr: PR_PRESETS[0].text, roots: suggestRoots(), repos: {} };
      Object.assign(cfg.accounts[name]!, { workspace: me.workspace.name, url: me.workspace.url, user: me.user.name });
      await saveConfig(cfg);
      console.log(`${name}: ${me.user.name} @ ${me.workspace.name} (edit it in orbis, 7 Settings)`);
      return;
    }
    case "accounts": {
      const gh = Object.values(cfg.accounts).some(isGithub) ? await ghAuthOk() : false;
      for (const [name, a] of Object.entries(cfg.accounts)) {
        const conn = isGithub(a) ? gh : await hasCredentials(name);
        const where = isGithub(a) ? `GitHub Issues${a.watch?.length ? ` (${a.watch.join(", ")})` : ""}` : (a.workspace ?? "");
        console.log(`${name.padEnd(14)} ${conn ? "connected    " : "not connected"} ${where} · ${a.agent}`);
      }
      return;
    }
    case "ls": {
      const accounts = rest[0] && !rest[0].startsWith("--") ? [rest[0]] : Object.keys(cfg.accounts);
      const state = opt("state") ?? "started";
      for (const a of accounts) {
        const acc = cfg.accounts[a];
        const list = isGithub(acc) ? await githubIssues(a, acc!) : await myIssues(a, state);
        for (const i of list) {
          console.log(`${a.padEnd(9)} ${i.id.padEnd(10)} ${i.status.padEnd(12)} ${(i.project ?? i.team).padEnd(24)} ${i.title}`);
        }
      }
      return;
    }
    case "launch": {
      const [account, id] = rest;
      if (!account || !id || !cfg.accounts[account]) throw new Error("usage: orbis launch <account> <ISSUE-ID> [--repo DIR] [--bg]");
      const acc = cfg.accounts[account]!;
      const { issueDetail } = await import("./linear/issues.ts");
      const issue = isGithub(acc)
        ? (await githubIssues(account, acc)).find((i) => i.id === id)
        : await issueDetail(account, id);
      if (!issue) throw new Error(`${id} is not an open issue assigned to you in ${account} (ids look like repo#123)`);
      let repo = repoFor(acc, issue.project, issue.team);
      const given = opt("repo");
      if (given) {
        repo = expandHome(given);
        acc.repos[issue.project ?? issue.team] = given;
        await saveConfig(cfg);
      }
      if (!repo) throw new Error(`no repo mapped for "${issue.project ?? issue.team}"; pass --repo DIR once`);
      const state = await loadState();
      const l = await launchIssue({ state, issue, acc, repo, background: flag("bg") });
      await saveState(state);
      console.log(`${l.key} → ${l.sessionLabel} / ${l.windowId}\n  worktree ${l.worktree}`);
      return;
    }
    case "sync": {
      const state = await loadState();
      for (const l of Object.values(state.launches)) {
        if (await syncLaunch(l, cfg.accounts[l.account])) console.log(`${l.key}: ${l.phase}${l.note ? ` (${l.note})` : ""}`);
      }
      await saveState(state);
      return;
    }
    case "cleanup": {
      const [account, id] = rest;
      const state = await loadState();
      const l = account && id ? state.launches[keyOf(account, id)] : undefined;
      if (!l) throw new Error("usage: orbis cleanup <account> <ISSUE-ID> [--force]");
      await cleanupLaunch(l, flag("force"));
      await saveState(state);
      console.log(`${l.key}: ${l.phase}${l.note ? ` (${l.note})` : ""}`);
      return;
    }
    case "config":
      console.log(CONFIG_PATH);
      return;
    default:
      console.log("usage: orbis [ui|auth [name]|accounts|ls|launch|sync|cleanup|doctor [--json]|update [--check]|config|--version]");
  }
}

try {
  await main();
} finally {
  if (cmd !== undefined && cmd !== "ui") await closeLinear();
}
