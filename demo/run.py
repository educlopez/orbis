#!/usr/bin/env python3
"""Run one vhs tape at a time with a hard time limit (vhs starts ttyd and a headless Chrome)."""
import os, signal, subprocess, sys

LIMIT = 180
for tape in sys.argv[1:]:
    print(f"vhs {tape}", flush=True)
    p = subprocess.Popen(["/opt/homebrew/bin/vhs", tape], start_new_session=True,
                         cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    try:
        code = p.wait(timeout=LIMIT)
    except subprocess.TimeoutExpired:
        os.killpg(p.pid, signal.SIGKILL)
        p.wait()
        sys.exit(f"{tape}: killed after {LIMIT}s")
    if code:
        sys.exit(f"{tape}: vhs exited {code}")
