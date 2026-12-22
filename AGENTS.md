# orbis: notes for agents

## See a TUI change working

Never start orbis in your own shell: it waits for a keyboard and hangs. Run it in demo mode in a background Rex tab, drive it with keys, and read its screen:

```sh
rex window new --focus=false --cwd "$PWD" --env ORBIS_DEMO=1 --json -- bun src/cli.ts   # note block_ids[0] and window_id
rex send -b BLOCK 2            # keys as text: 2 = Issues view, A = Shift+a
rex send-key -b BLOCK escape   # named keys: enter, escape, ctrl+c
rex capture -b BLOCK           # print the screen
rex window close -s SESSION WINDOW   # SESSION from `rex whoami --json`
```

Close the tab when done. The background tab is narrow, so long modal lines are cut with "...".

## Release

1. Bump the version in `package.json` and in `src/linear/mcp.ts`.
2. Open the PR and merge it.
3. Before tagging, check `gh pr list` for open PRs that should ship in this release. A PR merged after the tag misses it.
4. On main: `git tag vX.Y.Z && git push origin vX.Y.Z`.
5. `.github/workflows/release.yml` publishes to `educlopez/orbis-releases` and updates the cask in `educlopez/homebrew-tap`. A run that sits queued with no macOS runner is cancelled after about 15 minutes; rerun it with `gh run rerun ID`. The `HOMEBREW_TAP_TOKEN` secret needs Contents read and write on both `orbis-releases` and `homebrew-tap`.
6. Check the release is not a prerelease and the cask version matches.
