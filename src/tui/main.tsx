import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { loadConfig } from "../config.ts";
import { App } from "./App.tsx";

export async function startTui() {
  const cfg = await loadConfig();
  const renderer = await createCliRenderer({ exitOnCtrlC: true });
  createRoot(renderer).render(<App initialCfg={cfg} />);
}
