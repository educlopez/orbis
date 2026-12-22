# orbis

A terminal command center for coding agents in [Rex](https://www.superlogical.com/rex), driven by your Linear issues or GitHub Issues.

![orbis launching an issue, following the agent and its pull request, and cleaning up after the merge](docs/demo.gif)

> **Alpha.** orbis is used daily by its author on macOS, and the parts listed under [Status](#status) have not been tried with real accounts yet. Config and state formats may still change between versions.

Pick an issue and orbis:

1. creates a git worktree and branch for it,
2. opens a Rex tab named after the issue, inside a session named after the project, with your agent on the left and a shell on the right,
3. starts the agent with the issue as its first prompt and moves the issue to In Progress,
4. shows the pull request in a zoomed split pane when it opens, with its checks, review and whether it has before/after media; the details pane draws the first image and the agent's last report,
5. once the PR merges, optionally sends the agent a wrap-up instruction, then removes the worktree, the branch and the tab.

Around that loop:

- **Inbox** (`8`): unread Linear notifications from every workspace, and drafts. Paste a Slack thread, a Granola meeting, a Loom or Drive video, or notes: an agent reads it with its own connectors and proposes issues; you create or drop each one.
- **Lost tabs**: when a tab disappears (closed, or Rex restarted), the session says so and `enter` reopens it with the agent's own resume command in the same worktree. `H` hands the work to another agent with the branch's state and the path to the old conversation.
- **One login per workspace**: each workspace can start its agent with its own `CLAUDE_CONFIG_DIR` or `CODEX_HOME`, so personal and client work use different accounts.
- **Goal mode** (`G`), **local tasks** with no Linear issue (`L`), and a **dev server** per issue on a free port (`D`).
- **Jobs** (`9`): worktrees and empty folders no session owns, and your scheduled jobs (Codex automations and launchd), read only.
- **Search** (`ctrl+k`): every issue in every workspace and status, sub-issues and parents included, plus a server-side search for issues not assigned to you.
- **Updates** like Claude Code: on start orbis checks for a new release and, when installed with Homebrew, upgrades itself in the background.
- **Doctor** (`orbis doctor`, or `d` in Settings): checks logins, Rex, git, gh, agents, repo paths, leftover worktrees, notifications, the version and macOS, each with a one-line fix.

## Requirements

- macOS (orbis keeps Linear logins in the Keychain and opens links with `open`)
- [Bun](https://bun.sh), only to run from source
- [Rex](https://www.superlogical.com/rex) (by Superlogical), with its server running
- `git` and the GitHub CLI `gh`, logged in
- At least one agent CLI on your PATH: Claude Code (`claude`), Codex (`codex`), Grok (`grok`), Cursor Agent (`cursor-agent`) or opencode (`opencode`)

## Install

With Homebrew (macOS, Apple silicon or Intel):

```sh
brew install --cask educlopez/tap/orbis
```

The binary is not signed. After each install or upgrade, macOS asks once whether orbis may read its Linear logins from the Keychain: choose "Always Allow".

From source, with [Bun](https://bun.sh):

```sh
git clone https://github.com/educlopez/orbis && cd orbis
bun install
bun link          # puts the orbis command on your PATH
```

## First run

Run `orbis` inside Rex. The first time, it walks you through:

1. **Connect**: pick where your issues live.
   - **Linear**: your browser opens Linear's login, where you pick a workspace and approve orbis. No API key needed, and it works in workspaces where personal API keys are turned off.
   - **GitHub Issues**: orbis uses the `gh` CLI and its login. Pick the repos to watch from the ones `gh` lists for you and your orgs (type to filter, `space` toggles, `enter` confirms), or keep "every issue assigned to me". Each row says where the repo's local clone is.
   - **I use something else** (Jira, Asana, Notion, Trello, ClickUp, Shortcut, Plane, GitLab, Height, other): opens a prefilled integration request in [this repo's issues](https://github.com/educlopez/orbis/issues) for you to submit or vote on. orbis sends nothing by itself. Meanwhile, local tasks (`L`) run an agent on any repo with no tracker.
2. **Repos**: the folders where your repos live. For GitHub, orbis proposes the folders where it found clones of the repos you picked. When a Linear issue's project has no repo yet, orbis asks once which one it is and remembers.
3. **Agent**: which CLI works on the issues.
4. **Pull requests**: what the agent does when the work is ready: open a PR for you to review, open it and merge when the checks pass, only commit, or your own instruction.

Add more workspaces any time in **7 Settings** with `a`: Linear, GitHub Issues, or a request for another tool. Each one has its own agent, folders and PR instruction.

## Providers

| | Linear | GitHub Issues |
| --- | --- | --- |
| Login | OAuth in the browser, kept in the Keychain | `gh auth login` |
| Issues listed | assigned to you: started, todo, triage, backlog | open and assigned to you in the watched repos or owners |
| Issue id | `ACME-123` | `repo#123` |
| Branch | Linear's branch name | `issue-123-short-title` |
| On launch | moves the issue to In Progress | nothing changes on GitHub |
| On merge | Linear's GitHub integration closes it, when set up | the agent writes `Fixes #123` in the PR body, so GitHub closes it |

A GitHub issue finds its repo by the clone's `origin` remote (https or ssh), whatever its folder is called, up to four levels under the workspace's folders. With no clone, orbis offers to run `gh repo clone owner/repo` into the first folder, then launches. Either way it remembers the path under `repos`.

Sessions, PRs, the wrap-up and cleanup work the same for both. GitHub issues show without sub-issues, and new issues (`n`) and Inbox drafts are created in Linear only.

## Keys

| Key | Action |
| --- | --- |
| `1`–`9` | Issues, Backlog, Sessions, Today, Log, Stats, Settings, Inbox, Jobs |
| `enter` | Launch the issue · in Sessions, jump to its tab, or reopen it when the tab is lost |
| `b` | Launch in the background |
| `G` | Launch with a goal: the agent writes a verifiable done condition and works until it holds |
| `A` | Launch with another agent (Claude Code, Codex…); the account stays the workspace's |
| `L` | Local task: worktree, tab and agent for work with no Linear issue (branch `task/<slug>`) |
| `H` | In Sessions: hand the work to another agent |
| `D` | In Sessions: start the dev server in the issue's shell pane on a free port and open it |
| `x` | Mark several issues, then `enter` or `b` |
| `space` | Show or hide an issue's sub-issues |
| `F` | Only sub-issues |
| `S` | Open a shell split in the issue's tab |
| `z` | Pause the agent (sends Esc) · `z` again resumes it |
| `ctrl+k` | Search every issue: id, title, description, labels, project and parent, accents and case ignored. `enter` shows it in its view (expanding its parent) |
| `tab` / `← →` / `/` | Filter by workspace / project / text (the text filter also matches the description and the parent) |
| `s` | Cycle the status filter: all, started, todo, backlog, triage |
| `i` | Show or hide the details pane |
| `o` / `O` | Open the issue / the PR in the browser |
| `v` | Sessions: view the PR's diff, one block per file (`j` `k` scroll, `space` page) |
| `c` / `C` | Clean up a session (`C` skips the safety checks) |
| `n` | New issue |
| `r` | Refresh |
| `?` | All keys |

In Stats: `t` switches between today, 3 days and 30 days; `g` groups by issue or project. Tokens and agent time come from Claude Code, Codex and Grok transcripts.

In Inbox: `a` paste a source, `enter` open the update or create the draft in Linear, `m` mark an update read, `d` drop a draft, `L` launch the issue an update is about.

In Jobs: `d` removes a worktree left behind, only when it has nothing uncommitted or unpushed (the `wt-rm` rules), or an empty folder.

In Settings: `a` add workspace, `d` doctor, `R` log in again, `x` remove, `g` agent, `f` repo folders, `w` GitHub repos to watch (the same picker as setup), `p` PR instruction, `l` agent login (env), `b` text added before every launch prompt, `m` instruction sent when a PR merges, `N` notifications on or off, `e` open the config file.

## Per-workspace settings

```toml
[accounts.personal]
agent = "claude"
pr = "Open a pull request, wait for the checks, and fix any that fail."
roots = ["~/Developer/Personal"]
# Paths only: Rex saves the env with the tab. Log in once with this dir: CLAUDE_CONFIG_DIR=~/.claude-personal claude
env = { CLAUDE_CONFIG_DIR = "~/.claude-personal" }
preamble = "Read the project notes before you start."
on_merge = "The PR merged. Write a short summary of what changed and what you learned, then stop."
goal = "Write the tests that prove this issue is done, then make them pass."
```

`on_merge`: orbis sends it when the PR merges, waits until the agent goes idle (at most 30 minutes), then cleans up.

A GitHub Issues workspace:

```toml
[accounts.github]
kind = "github"
watch = ["acme/web", "acme/api", "globex"]   # owner/repo or owner; empty = every issue assigned to you
agent = "claude"
roots = ["~/code"]
```

Top-level keys:

```toml
notify = true        # macOS notifications
auto_update = true   # Homebrew installs upgrade themselves in the background; false only shows a banner
```

## Updates

On start, orbis asks GitHub for the latest release of `educlopez/orbis-releases` (no login, 3-second timeout, cached for 6 hours in the state folder) and never waits for the answer. When a newer version is out:

- installed with Homebrew: it runs `brew upgrade --cask orbis` in the background and shows "Updated to vX, restart orbis to use it",
- otherwise, or with `auto_update = false`: a banner with the command to run.

It never checks when run from source (`bun src/cli.ts`, `bun link`), in demo mode (`ORBIS_DEMO=1`) or with `ORBIS_NO_UPDATE=1`. `orbis update` checks and upgrades right away.

## Notifications

orbis sends a macOS notification when an agent is waiting for you, when a PR opens or its checks fail, when a tab is lost, when work merges and is cleaned up, and for new Linear notifications. Switch them off in Settings with `N`.

## Where things live

- Config: `~/.config/orbis/config.toml`
- State and event log: `~/.local/state/orbis/`
- Linear logins: macOS Keychain, service `orbis-linear-oauth`, one item per workspace
- Update check cache: `~/.local/state/orbis/update.json`

Cleanup is safe by default: orbis only removes a worktree that has no uncommitted changes and whose commits are pushed. Otherwise the session shows `cleanup blocked` with the reason.

## Command line

```sh
orbis                      # the interface
orbis auth                 # connect another Linear workspace
orbis auth <name>          # log in again to one
orbis accounts             # list workspaces and whether they are connected
orbis ls [name]            # issues assigned to you
orbis launch <name> <ID>   # launch one issue without the interface
orbis sync                 # check PRs and clean up merged work once
orbis doctor [--json]      # check the setup; exits 1 when a check fails
orbis update [--check]     # check for a new release and upgrade (Homebrew), or only check
```

## Development

```sh
bun run typecheck
bun run test          # unit tests
bun run test:e2e      # against real git and Rex with a fake agent and a fake gh: launch, pause, split,
                      # cleanup, account env, lost tab and resume, handoff, local task, wrap-up on merge,
                      # PR checks, dev server and worktrees left behind
```

`ORBIS_TEST_LOGIN=1` runs the setup wizard with a fake Linear or GitHub login, `ORBIS_NO_NOTIFY=1` turns notifications off, and `ORBIS_NO_UPDATE=1` skips the update check.

## Status

**Tested with real accounts:** connecting two Linear workspaces by OAuth, the issue list, launching Claude Code on a real issue, PR detection, the Inbox's Linear notifications, the Jobs view, and the interface at 80 and 160 columns.

**Covered only by the end-to-end suites** (real git and Rex, a fake agent and a fake `gh`): wrap-up on merge, handoff, lost-tab resume, local tasks, dev server, removing worktrees left behind.

**Not tried yet:**

- Pausing (`z`) a real Claude Code or Codex session, and resuming it
- The "needs you" notification when a real agent waits for input
- Adding a workspace or logging in again (`R`) from the interface
- An Inbox intake run on a real Slack thread, Granola meeting or video
- Handing work between two real agents (`H`)
- A second Claude Code login through `CLAUDE_CONFIG_DIR`
- `on_merge` on a real merged PR

## Roadmap

- Signed and notarized binary, so the Keychain stops asking after each upgrade
- Linux and Windows: Linear logins through the system's secret store, notifications and links without `osascript` and `open`, and dev-server ports without `lsof`
- Agent status: confirm which agents besides Claude Code report working and waiting to Rex, and add token stats for Cursor Agent and opencode

Bugs and ideas: [open an issue](https://github.com/educlopez/orbis/issues).

## License

MIT. See [LICENSE](LICENSE).

The release binary bundles its dependencies. Their licenses ship in `THIRD_PARTY_NOTICES` inside each release archive; `bun scripts/notices.ts` writes the same file from `node_modules`. OpenTUI's native library links FFmpeg under LGPL-2.1: its source and build steps are in `node_modules/@opentui/core-*/FFMPEG-SOURCE.md`, and orbis can be rebuilt from this repo with a modified OpenTUI.
