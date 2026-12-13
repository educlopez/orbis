import { DEMO } from "./demo.ts";
import { run } from "./sh.ts";

/** macOS notification. Text goes in as AppleScript strings, so quotes and backslashes are escaped. */
export async function notify(title: string, body: string): Promise<void> {
  if (process.env.ORBIS_NO_NOTIFY || DEMO) return;
  const q = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  await run(["osascript", "-e", `display notification ${q(body)} with title ${q(title)}`], { timeoutMs: 5000 });
}
