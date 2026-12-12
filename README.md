# orbis

A command center for coding agents, driven by your Linear issues. Pick an issue and orbis:

1. creates a git worktree and branch for it,
2. opens a Rex tab named after the issue, inside a session named after the project, with your agent on the left and a shell on the right,
3. starts the agent with the issue as its first prompt and moves the issue to In Progress,
4. shows the pull request in a zoomed split pane when it opens,
5. removes the worktree, the branch and the tab once the PR merges.

## Requirements

- macOS (orbis keeps Linear logins in the Keychain and opens links with `open`)
- [Bun](https://bun.sh)
- Rex (by Superlogical), with its server running
- `git` and the GitHub CLI `gh`, logged in
- At least one agent CLI on your PATH: Claude Code (`claude`), Codex (`codex`), Grok (`grok`), Cursor Agent (`cursor-agent`) or opencode (`opencode`)

## Install

```sh
git clone <this repo> orbis && cd orbis
bun install
bun link          # puts the orbis command on your PATH
```

## First run

Run `orbis` inside Rex. The first time, it walks you through:

1. **Connect**: your browser opens Linear's login, where you pick a workspace and approve orbis. No API key needed, and it works in workspaces where personal API keys are turned off.
2. **Repos**: the folders where your repos live. When an issue's project has no repo yet, orbis asks once which one it is and remembers.
3. **Agent**: which CLI works on the issues.
4. **Pull requests**: what the agent does when the work is ready: open a PR for you to review, open it and merge when the checks pass, only commit, or your own instruction.

Add more workspaces any time in **7 Settings** with `a`. Each one has its own agent, folders and PR instruction.

## Keys

| Key | Action |
| --- | --- |
| `1`–`7` | Issues, Backlog, Sessions, Today, Log, Stats, Settings |
| `enter` | Launch the issue · in Sessions, jump to its tab |
| `b` | Launch in the background |
| `x` | Mark several issues, then `enter` or `b` |
| `space` | Show or hide an issue's sub-issues |
| `F` | Only sub-issues |
| `S` | Open a shell split in the issue's tab |
| `z` | Pause the agent (sends Esc) · `z` again resumes it |
| `tab` / `← →` / `/` | Filter by workspace / project / text |
| `i` | Show or hide the details pane |
| `o` / `O` | Open the issue / the PR in the browser |
| `c` / `C` | Clean up a session (`C` skips the safety checks) |
| `n` | New issue |
| `r` | Refresh |
| `?` | All keys |

In Stats: `t` switches between today, 3 days and 30 days; `g` groups by issue or project. Tokens and agent time come from Claude Code and Codex transcripts.

In Settings: `a` add workspace, `R` log in again, `x` remove, `g` agent, `f` repo folders, `p` PR instruction, `N` notifications on or off, `e` open the config file.

## Notifications

orbis sends a macOS notification when an agent is waiting for you, when a PR opens, and when work merges and is cleaned up. Switch them off in Settings with `N`.

## Where things live

- Config: `~/.config/orbis/config.toml`
- State and event log: `~/.local/state/orbis/`
- Linear logins: macOS Keychain, service `orbis-linear-oauth`, one item per workspace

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
```

## Development

```sh
bun run typecheck
bun run test          # unit tests
bun run test:e2e      # launch, pause, split and cleanup against real git and Rex, with a fake agent
```

`ORBIS_TEST_LOGIN=1` runs the setup wizard with a fake Linear login, and `ORBIS_NO_NOTIFY=1` turns notifications off.
