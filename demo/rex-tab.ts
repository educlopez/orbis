#!/usr/bin/env bun
/**
 * Draws what an orbis launch looks like inside Rex, with demo text, for the
 * landing screenshots: the agent on the left (60%) and a shell on the right,
 * both in the issue's worktree. With "pr", the PR split orbis opens below the
 * agent (`gh pr view N --comments`) is drawn too.
 *
 * Not part of orbis: a still picture for recordings. Usage: bun demo/rex-tab.ts [launch|pr]
 */
const mode = process.argv[2] === "pr" ? "pr" : "launch";
const W = process.stdout.columns || 140;
const H = process.stdout.rows || 36;

const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)).join(";");
const fg = (h: string) => `\x1b[38;2;${hex(h)}m`;
const bg = (h: string) => `\x1b[48;2;${hex(h)}m`;
const BOLD = "\x1b[1m";
const RESET = "\x1b[0m";
const C = {
  bg: "#0b0d12", panel: "#11141b", line: "#232836", dim: "#6b7280", muted: "#9ca3af", text: "#e5e7eb",
  bright: "#f9fafb", accent: "#a5b4fc", accentBg: "#312e81", green: "#86efac", yellow: "#fde68a", red: "#fca5a5", blue: "#93c5fd",
};

/** A styled run of text; a line is a list of runs. */
type Run = [string, string?, boolean?];
type Line = Run[];
const t = (text: string, color = C.text, bold = false): Run => [text, color, bold];

const issue = mode === "pr"
  ? { id: "WEB-91", title: "Empty state for the billing page", branch: "web-91-empty-state-for-the-billing-page", repo: "web" }
  : { id: "ENG-212", title: "Retry failed webhooks with backoff", branch: "eng-212-retry-failed-webhooks-with-backoff", repo: "platform" };
const worktree = `~/code/acme/${issue.repo}.worktrees/${issue.branch}`;

const agentLaunch: Line[] = [
  [t("> ", C.accent), t(`Work on Linear issue ${issue.id}: ${issue.title}`, C.bright, true)],
  [t(`  https://linear.app/acme/issue/${issue.id}`, C.dim)],
  [t(`  You are in a dedicated git worktree on branch ${issue.branch}.`, C.dim)],
  [],
  [t("• ", C.green), t("Read ", C.text, true), t("src/webhooks/deliver.ts", C.muted), t("  184 lines", C.dim)],
  [t("• ", C.green), t("Read ", C.text, true), t("src/webhooks/queue.ts", C.muted), t("  96 lines", C.dim)],
  [],
  [t("  Deliveries that fail are dropped after one try. Plan:", C.text)],
  [t("  1. Retry on a schedule: 1m, 5m, 30m, 2h", C.text)],
  [t("  2. Keep attempts and next_attempt_at on each delivery", C.text)],
  [t("  3. Mark it failed after the last attempt", C.text)],
  [],
  [t("• ", C.green), t("Write ", C.text, true), t("src/webhooks/retry.ts", C.muted), t("  +58", C.green)],
  [t("• ", C.green), t("Edit ", C.text, true), t("src/webhooks/deliver.ts", C.muted), t("  +14 -6", C.dim)],
  [t("• ", C.green), t("Bash ", C.text, true), t("bun test webhooks", C.muted)],
  [t("    24 pass, 0 fail", C.dim)],
  [],
  [t("• ", C.yellow), t("Adding backoff to the delivery worker", C.yellow), t("  (esc to interrupt)", C.dim)],
];

const agentPr: Line[] = [
  [t("• ", C.green), t("Edit ", C.text, true), t("app/billing/page.tsx", C.muted), t("  +42 -3", C.dim)],
  [t("• ", C.green), t("Bash ", C.text, true), t("pnpm test billing", C.muted), t("  12 pass, 0 fail", C.dim)],
  [t("• ", C.green), t("Bash ", C.text, true), t("gh pr create --fill", C.muted)],
  [t("    https://github.com/acme/web/pull/418", C.blue)],
  [],
  [t("  Opened PR #418 with before and after screenshots. Waiting for review.", C.text)],
];

const prView: Line[] = [
  [t("Empty state for the billing page ", C.bright, true), t("acme/web#418", C.dim)],
  [t("Open", C.green, true), t(` • sam-rivera wants to merge 3 commits into main from ${issue.branch} • about 40 minutes ago`, C.dim)],
  [t("+142 -8", C.muted), t(" • ", C.dim), t("Checks passing", C.green), t(" • ", C.dim), t("Approved", C.green)],
  [t("Reviewers: ", C.dim), t("tom-okafor (Approved)", C.text)],
  [t("Labels: ", C.dim), t("design", C.text)],
  [],
  [t("  What", C.bright, true)],
  [t("  New workspaces saw an empty table on Billing. It now explains the free", C.text)],
  [t("  plan and links to the plans page.", C.text)],
  [t("  Before / after", C.bright, true)],
  [t("  billing-empty-before.png  billing-empty-after.png", C.blue)],
  [],
  [t("──────── Comments ────────", C.dim)],
  [t("tom-okafor", C.bright, true), t(" (Approved) • 12 minutes ago", C.dim)],
  [t("  Copy reads well. Ship it.", C.text)],
  [],
  [t("View this pull request on GitHub: https://github.com/acme/web/pull/418", C.dim)],
];

const shell: Line[] = mode === "pr"
  ? [
      [t(worktree, C.accent)],
      [t("$ ", C.muted), t("git log --oneline -3")],
      [t("a41c9e2 ", C.yellow), t("Add the billing empty state")],
      [t("7be03d1 ", C.yellow), t("Link the plans page from billing")],
      [t("19f5a6c ", C.yellow), t("Screenshots for the PR")],
      [t("$ ", C.muted), t("git status --short")],
      [t("$ ", C.muted), t("gh pr checks 418")],
      [t("lint      ", C.text), t("pass", C.green), t("  32s", C.dim)],
      [t("test      ", C.text), t("pass", C.green), t("  1m48s", C.dim)],
      [t("preview   ", C.text), t("pass", C.green), t("  2m05s", C.dim)],
      [t("$ ", C.muted), t("▏", C.accent)],
    ]
  : [
      [t(worktree, C.accent)],
      [t("$ ", C.muted), t("git branch --show-current")],
      [t(issue.branch)],
      [t("$ ", C.muted), t("git status --short")],
      [t(" M ", C.yellow), t("src/webhooks/deliver.ts")],
      [t("?? ", C.green), t("src/webhooks/retry.ts")],
      [t("$ ", C.muted), t("bun test webhooks")],
      [t(" 24 pass", C.green), t("  0 fail", C.dim)],
      [t(" Ran 24 tests across 3 files. [412ms]", C.dim)],
      [t("$ ", C.muted), t("▏", C.accent)],
    ];

// ---- layout: a grid of cells, then printed once.
type Cell = { ch: string; fg: string; bg: string; bold: boolean };
const grid: Cell[][] = Array.from({ length: H }, () => Array.from({ length: W }, () => ({ ch: " ", fg: C.text, bg: C.bg, bold: false })));
const put = (row: number, col: number, text: string, color = C.text, back?: string, bold = false) => {
  [...text].forEach((ch, i) => {
    const cell = grid[row]?.[col + i];
    if (cell) Object.assign(cell, { ch, fg: color, bold, ...(back ? { bg: back } : {}) });
  });
};
const fill = (row: number, from: number, to: number, back: string) => {
  for (let c = from; c < to; c++) if (grid[row]?.[c]) grid[row]![c]!.bg = back;
};

// Tab strip: Rex session for the project, one tab per issue.
fill(0, 0, W, C.panel);
put(0, 1, `${issue.repo}`, C.accent, C.panel, true);
let x = issue.repo.length + 4;
const tabs = mode === "pr"
  ? [`${issue.id} ${issue.title}`, "WEB-94 Keyboard shortcuts in the command bar"]
  : [`${issue.id} ${issue.title}`, "ENG-208 Paginate the audit log export", "ENG-199 Cache the pricing lookup"];
tabs.forEach((label, i) => {
  const text = ` ${label} `;
  put(0, x, text, i === 0 ? C.bright : C.dim, i === 0 ? C.accentBg : C.panel, i === 0);
  x += text.length + 1;
});

function pane(top: number, left: number, width: number, height: number, title: string, lines: Line[], focused: boolean) {
  const border = focused ? C.accent : C.line;
  put(top, left, `╭${"─".repeat(width - 2)}╮`, border);
  put(top, left + 2, ` ${title} `, focused ? C.bright : C.muted);
  for (let r = 1; r < height - 1; r++) {
    put(top + r, left, "│", border);
    put(top + r, left + width - 1, "│", border);
  }
  put(top + height - 1, left, `╰${"─".repeat(width - 2)}╯`, border);
  lines.slice(0, height - 2).forEach((line, r) => {
    let c = left + 2;
    for (const [text, color, bold] of line) {
      const room = left + width - 2 - c;
      if (room <= 0) break;
      const cut = text.length > room ? text.slice(0, Math.max(0, room - 1)) + "…" : text;
      put(top + 1 + r, c, cut, color ?? C.text, undefined, !!bold);
      c += cut.length;
    }
  });
}

const bodyTop = 1;
const bodyH = H - 2;
const leftW = Math.floor(W * 0.6);
const agentTitle = `claude · ${issue.id}`;
if (mode === "pr") {
  const agentH = 9;
  pane(bodyTop, 0, leftW, agentH, agentTitle, agentPr, false);
  pane(bodyTop + agentH, 0, leftW, bodyH - agentH, "gh pr view 418 --comments", prView, true);
} else {
  pane(bodyTop, 0, leftW, bodyH, agentTitle, agentLaunch, true);
}
pane(bodyTop, leftW, W - leftW, bodyH, "shell", shell, false);

// Status line.
fill(H - 1, 0, W, C.panel);
put(H - 1, 1, `${worktree}`, C.dim, C.panel);
const right = mode === "pr" ? "PR #418 · checks pass · approved" : "launched by orbis · claude";
put(H - 1, W - right.length - 2, right, mode === "pr" ? C.green : C.muted, C.panel);

let out = "\x1b[?25l\x1b[H\x1b[2J";
grid.forEach((row, r) => {
  let prev = "";
  for (const cell of row) {
    const style = `${RESET}${fg(cell.fg)}${bg(cell.bg)}${cell.bold ? BOLD : ""}`;
    if (style !== prev) {
      out += style;
      prev = style;
    }
    out += cell.ch;
  }
  out += RESET + (r < H - 1 ? "\n" : "");
});
process.stdout.write(out);
await Bun.sleep(60_000);
process.stdout.write("\x1b[?25h");
