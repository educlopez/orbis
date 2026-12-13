# One issue from enter to merged PR and cleanup. The demo plays the session's
# script in about 17 s: working, needs you, PR with checks, approved, merged, cleaned.
Output demo/out/launch-to-merge.mp4
Source demo/settings.tape
Set Framerate 24
Hide
Type "bun src/cli.ts" Enter
Sleep 3s
Show
Sleep 1.5s
Down@300ms 4
Sleep 1s
Enter
Sleep 2.5s
Type "3"
Sleep 17.5s
Type "4"
Sleep 3.5s
