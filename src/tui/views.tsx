import { RGBA, SyntaxStyle, type CliRenderer, type ScrollBoxRenderable } from "@opentui/core";
import { useRenderer } from "@opentui/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { fetchImage, type FilePatch } from "../gh.ts";
import type { Report } from "../report.ts";
import { AGENTS } from "../agents.ts";
import { isGithub, PR_PRESETS, type Config } from "../config.ts";
import type { Check } from "../doctor.ts";
import type { Batch } from "../inbox.ts";
import { openDrafts } from "../inbox.ts";
import type { Job, Orphan } from "../jobs.ts";
import type { Issue } from "../linear/issues.ts";
import type { Update } from "../linear/updates.ts";
import { keyOf, type Launch, type OrbisEvent } from "../state.ts";
import { pickerRows, type Picker } from "../github/repos.ts";
import { fmtDuration, fmtTokens, type Usage } from "../usage.ts";
import type { IssueRow } from "./App.tsx";
import type { Team } from "./data.ts";
import { C, pad, plainText, priorityMark, shortDate, termMarkdown, timeOf } from "./theme.ts";

/** A column cell: text cut to the width minus one, then a space before the next column. */
const cell = (s: string, n: number) => (n <= 0 ? "" : pad(s, n - 1) + " ");

/** One markdown theme per renderer, built on first use and kept for its lifetime. */
const mdStyles = new WeakMap<CliRenderer, SyntaxStyle>();
function mdStyle(renderer: CliRenderer): SyntaxStyle {
  let s = mdStyles.get(renderer);
  if (!s) {
    const fg = (hex: string, extra: { bold?: boolean; italic?: boolean; underline?: boolean; dim?: boolean } = {}) => ({ fg: RGBA.fromHex(hex), ...extra });
    s = SyntaxStyle.fromStyles(
      {
        default: fg(C.muted),
        "markup.heading": fg(C.bright, { bold: true }),
        "markup.strong": fg(C.text, { bold: true }),
        "markup.italic": fg(C.muted, { italic: true }),
        "markup.strikethrough": fg(C.dim, { dim: true }),
        "markup.raw": fg(C.orange),
        "markup.raw.block": fg(C.orange),
        "markup.quote": fg(C.dim, { italic: true }),
        "markup.list": fg(C.accent),
        "markup.link.label": fg(C.blue, { underline: true }),
        "markup.link.url": fg(C.dim),
        keyword: fg(C.accent),
        string: fg(C.green),
        comment: fg(C.dim, { italic: true }),
        number: fg(C.orange),
        function: fg(C.blue),
        type: fg(C.yellow),
      },
      renderer.nativeScene!,
    );
    mdStyles.set(renderer, s);
  }
  return s;
}

/** An issue or draft description, rendered as markdown. */
function Md({ text }: { text: string }) {
  const renderer = useRenderer();
  return <markdown content={termMarkdown(text)} syntaxStyle={mdStyle(renderer)} conceal fg={C.muted} />;
}

/** Image bytes by URL, kept for the session: null once a fetch failed. */
const images = new Map<string, Uint8Array | null>();

/** First before/after image of a PR, drawn with the terminal's image protocol or blocks. */
function PrImage({ url, height }: { url: string; height: number }) {
  const [bytes, setBytes] = useState(images.get(url));
  useEffect(() => {
    if (images.has(url)) return setBytes(images.get(url));
    let live = true;
    void fetchImage(url).then((b) => {
      images.set(url, b);
      if (live) setBytes(b);
    });
    return () => {
      live = false;
    };
  }, [url]);
  if (bytes === undefined) return <text fg={C.dim}>Loading the PR image…</text>;
  if (bytes === null) return <text fg={C.dim}>The PR image could not be loaded.</text>;
  return <image source={bytes} fit="fit" height={height} width="100%" />;
}

const ext = (path: string) => path.match(/\.(\w+)$/)?.[1]?.toLowerCase();
const FILETYPE: Record<string, string> = {
  ts: "typescript", tsx: "tsx", js: "javascript", jsx: "javascript", mjs: "javascript", json: "json", md: "markdown",
  py: "python", go: "go", rs: "rust", css: "css", html: "html", sh: "bash", yml: "yaml", yaml: "yaml", toml: "toml", swift: "swift",
};

/** A PR's diff, one block per file, scrolled by the modal's offset. */
function DiffModal({ title, files, scroll }: { title: string; files: FilePatch[] | null; scroll: number }) {
  const renderer = useRenderer();
  const box = useRef<ScrollBoxRenderable>(null);
  useEffect(() => {
    box.current?.scrollTo(scroll);
  }, [scroll]);
  return (
    <>
      <box flexDirection="column" flexShrink={0}>
        <Title>{title}</Title>
        <text fg={C.dim} wrapMode="none" truncate>
          {files ? `${files.length} file${files.length === 1 ? "" : "s"} · j k scroll · space page · esc close` : "Loading the diff…"}
        </text>
        <box height={1} />
      </box>
      <scrollbox ref={box} flexGrow={1}>
        {(files ?? []).map((f) => (
          <box key={f.path} flexDirection="column" flexShrink={0} marginBottom={1}>
            <text fg={C.accent} wrapMode="none" truncate>
              <strong>{f.path}</strong>
            </text>
            <diff
              diff={f.patch}
              view="unified"
              filetype={FILETYPE[ext(f.path) ?? ""]}
              syntaxStyle={mdStyle(renderer)}
              showLineNumbers
              wrapMode="none"
              fg={C.text}
              addedBg="#0f2a1a"
              removedBg="#2d1416"
              addedSignColor={C.green}
              removedSignColor={C.red}
              lineNumberFg={C.dim}
            />
          </box>
        ))}
      </scrollbox>
    </>
  );
}

/** The orbis wordmark, for empty states. */
export function Wordmark({ font = "tiny", color = C.line }: { font?: "tiny" | "block"; color?: string }) {
  return <ascii-font text="orbis" font={font} color={color} />;
}

export type AgentStates = Record<string, string | null>;

/** One status chip for an issue or session. */
export function statusChip(launch: Launch | undefined, agent: string | null | undefined) {
  if (!launch || launch.phase === "cleaned") return { text: "", fg: C.dim };
  if (launch.phase === "blocked") return { text: "● cleanup blocked", fg: C.red };
  if (launch.phase === "wrapping") return { text: "● wrapping up", fg: C.green };
  if (launch.phase === "merged") return { text: "● merged", fg: C.green };
  if (launch.phase === "closed") return { text: "● PR closed", fg: C.dim };
  if (launch.lost) return { text: "● tab lost", fg: C.orange };
  if (launch.paused) return { text: "● paused", fg: C.orange };
  if (agent === "blocked") return { text: "● needs you", fg: C.red };
  if (launch.phase === "pr") {
    const n = `● PR #${launch.pr?.number}`;
    if (launch.pr?.checks === "fail") return { text: `${n} failing`, fg: C.red };
    if (launch.pr?.review === "CHANGES_REQUESTED") return { text: `${n} changes`, fg: C.orange };
    if (launch.pr?.checks === "pending") return { text: `${n} checks`, fg: C.yellow };
    if (launch.pr?.review === "APPROVED") return { text: `${n} approved`, fg: C.green };
    return { text: n, fg: C.blue };
  }
  if (agent === "done" || agent === "idle") return { text: "● idle", fg: C.green };
  return { text: "● working", fg: C.yellow };
}

/** Column widths that fit the list's width: optional columns drop out when narrow. */
export function columns(width: number, idWidth = 11) {
  const c = { lead: 4, prio: 4, id: idWidth, project: 0, labels: 0, status: 15, date: 0, title: 0 };
  if (width >= 80) c.date = 7;
  if (width >= 96) c.project = 22;
  if (width >= 120) c.labels = 12;
  c.title = Math.max(12, width - c.lead - c.prio - c.id - c.project - c.labels - c.status - c.date);
  return c;
}

const GROUPS: Record<string, { label: string; mark: string; fg: string }> = {
  started: { label: "In Progress", mark: "◐", fg: C.yellow },
  unstarted: { label: "Todo", mark: "○", fg: C.muted },
  backlog: { label: "Backlog", mark: "◌", fg: C.dim },
  triage: { label: "Triage", mark: "◇", fg: C.orange },
};

export function IssueList(props: {
  rows: IssueRow[];
  counts: Record<string, number>;
  offset: number;
  cursor: number;
  marked: Set<string>;
  launches: Record<string, Launch>;
  agentStates: AgentStates;
  width: number;
  showAccount: boolean;
}) {
  // GitHub ids (repo#123) run longer than Linear's.
  const col = columns(props.width, Math.min(22, Math.max(11, ...props.rows.map((r) => r.issue.id.length + 1))));
  let lastGroup = "";
  const out: ReactNode[] = [];
  props.rows.forEach((row, n) => {
    const i = row.issue;
    const idx = props.offset + n;
    if (row.depth === 0 && i.statusType !== lastGroup) {
      lastGroup = i.statusType;
      const g = GROUPS[i.statusType] ?? { label: i.status, mark: "○", fg: C.muted };
      out.push(
        <text wrapMode="none" truncate key={`g-${i.statusType}-${idx}`}>
          <span fg={g.fg}>{`${g.mark} `}</span>
          <strong fg={C.text}>{g.label}</strong>
          <span fg={C.dim}>{`  ${props.counts[i.statusType] ?? ""}`}</span>
        </text>,
      );
    }
    const k = keyOf(i.account, i.id);
    const chip = statusChip(props.launches[k], props.agentStates[k]);
    const selected = idx === props.cursor;
    const prio = priorityMark(i.priority);
    const where = row.depth
      ? (i.assignee ? `${i.status} · ${i.assignee}` : i.status)
      : props.showAccount ? `${i.project ?? i.team} · ${i.account}` : (i.project ?? i.team);
    const exp = row.expansion;
    const tree =
      row.depth === 1 ? "└ "
      : exp === "loading" ? "… "
      : exp ? "▾ "
      : row.subs ? "▸ "
      : "";
    const count = exp && exp !== "loading" ? `${exp.open.length}/${exp.open.length + exp.done} ` : row.subs && !exp ? `${row.subs} ` : "";
    const titleText = `${tree}${count}${i.title}`;
    const titleW = col.title - (row.depth ? 2 : 0);
    out.push(
      <box key={`${k}-${row.depth}`} backgroundColor={selected ? C.selBg : undefined}>
        <text wrapMode="none" truncate>
          <span fg={C.accent}>{selected ? "▌ " : "  "}</span>
          <span fg={C.yellow}>{props.marked.has(k) ? "◆ " : "  "}</span>
          {row.depth ? <span>{"  "}</span> : null}
          <span fg={prio.fg}>{cell(prio.text, col.prio)}</span>
          <span fg={C.dim}>{cell(i.id, col.id)}</span>
          {selected ? (
            <strong fg={C.bright}>{cell(titleText, titleW)}</strong>
          ) : (
            <span fg={row.depth ? C.muted : C.text}>{cell(titleText, titleW)}</span>
          )}
          <span fg={C.muted}>{cell(where, col.project)}</span>
          <span fg={C.dim}>{cell(i.labels.join(", "), col.labels)}</span>
          <span fg={chip.fg}>{cell(chip.text, col.status)}</span>
          <span fg={C.dim}>{cell(shortDate(i.updatedAt), col.date)}</span>
        </text>
      </box>,
    );
  });
  return <>{out}</>;
}

export function SessionList(props: {
  launches: Launch[];
  offset: number;
  cursor: number;
  agentStates: AgentStates;
  usage: Record<string, Usage | null>;
  width: number;
}) {
  const col = columns(props.width);
  return (
    <>
      {props.launches.map((l, n) => {
        const idx = props.offset + n;
        const chip = statusChip(l, props.agentStates[l.key]);
        const selected = idx === props.cursor;
        const u = props.usage[l.key];
        return (
          <box key={l.key} backgroundColor={selected ? C.selBg : undefined}>
            <text wrapMode="none" truncate>
              <span fg={C.accent}>{selected ? "▌ " : "  "}</span>
              <span fg={C.dim}>{cell(AGENTS[l.agent]?.label ?? l.agent, col.prio + 8)}</span>
              <span fg={C.dim}>{cell(l.issueId, col.id)}</span>
              {selected ? <strong fg={C.bright}>{cell(l.title, col.title - 8)}</strong> : <span fg={C.text}>{cell(l.title, col.title - 8)}</span>}
              <span fg={C.muted}>{cell(l.sessionLabel, col.project)}</span>
              <span fg={C.dim}>{cell(u ? fmtTokens(u.tokens) : "", col.labels)}</span>
              <span fg={chip.fg}>{cell(chip.text, col.status)}</span>
              <span fg={C.dim}>{cell(shortDate(l.startedAt), col.date)}</span>
            </text>
          </box>
        );
      })}
    </>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <text wrapMode="char">
      <span fg={C.dim}>{label.padEnd(10)}</span>
      {children}
    </text>
  );
}

/** Right-hand pane: the selected issue, and its session when there is one. */
export function DetailPane(props: {
  issue?: Issue;
  launch?: Launch;
  agent: string | null | undefined;
  usage?: Usage | null;
  report?: Report | null;
  height: number;
  width: number;
}) {
  const { issue, launch, report } = props;
  if (!issue && !launch) {
    return (
      <box flexDirection="column">
        <Wordmark />
        <box height={1} />
        <text fg={C.dim} wrapMode="word">
          Nothing selected.
        </text>
      </box>
    );
  }
  const title = issue?.title ?? launch!.title;
  const prio = issue ? priorityMark(issue.priority) : null;
  const chip = statusChip(launch, props.agent);
  const desc = issue?.description?.trim() ?? "";
  return (
    <box flexDirection="column" height={props.height} overflow="hidden">
      <text fg={C.bright} wrapMode="word">
        <strong>{title}</strong>
      </text>
      <box height={1} />
      {issue && (
        <>
          <Field label="Issue">
            <span fg={C.text}>{`${issue.id} · ${issue.status}`}</span>
          </Field>
          <Field label="Priority">
            <span fg={prio!.fg}>{prio!.label}</span>
          </Field>
          <Field label="Project">
            <span fg={C.text}>{`${issue.project ?? "none"} · ${issue.team}`}</span>
          </Field>
          {issue.labels.length > 0 && (
            <Field label="Labels">
              <span fg={C.text}>{issue.labels.join(", ")}</span>
            </Field>
          )}
          <Field label="Account">
            <span fg={C.text}>{issue.account}</span>
          </Field>
        </>
      )}
      {launch && launch.phase !== "cleaned" && (
        <>
          <box height={1} />
          <text fg={C.accent} wrapMode="none" truncate>
            <strong>Session</strong>
            <span fg={chip.fg}>{`  ${chip.text}`}</span>
          </text>
          <Field label="Agent">
            <span fg={C.text}>{`${AGENTS[launch.agent]?.label ?? launch.agent} in ${launch.sessionLabel}`}</span>
          </Field>
          {props.usage && (
            <Field label="Usage">
              <span fg={C.text}>{`${fmtTokens(props.usage.tokens)} tokens · ${fmtDuration(props.usage.activeMs)} active`}</span>
            </Field>
          )}
          <Field label="Branch">
            <span fg={C.text}>{launch.branch}</span>
          </Field>
          {launch.pr && (
            <Field label="PR">
              <span fg={C.blue}>{`#${launch.pr.number} ${launch.pr.state.toLowerCase()} · ${launch.pr.url}`}</span>
            </Field>
          )}
          {launch.pr?.state === "OPEN" && (
            <Field label="Review">
              <span fg={launch.pr.checks === "fail" ? C.red : launch.pr.checks === "pending" ? C.yellow : C.text}>
                {`checks ${launch.pr.checks ?? "?"}`}
              </span>
              <span fg={C.text}>{` · ${REVIEW[launch.pr.review ?? ""] ?? "no review needed"}`}</span>
              <span fg={launch.pr.media ? C.text : C.dim}>{` · ${launch.pr.media ? "has before/after media" : "no media in the PR body"}`}</span>
            </Field>
          )}
          {launch.devPort && (
            <Field label="Dev">
              <span fg={C.text}>{`http://localhost:${launch.devPort}`}</span>
            </Field>
          )}
          {(launch.goal || launch.env) && (
            <Field label="Mode">
              <span fg={C.text}>{[launch.goal ? "goal" : "", ...Object.entries(launch.env ?? {}).map(([k, v]) => `${k}=${v.replace(process.env.HOME ?? "", "~")}`)].filter(Boolean).join(" · ")}</span>
            </Field>
          )}
          {launch.lost && (
            <text fg={C.orange} wrapMode="word">
              The tab is gone (closed, or Rex restarted). enter reopens it with the same conversation; H hands it to another agent.
            </text>
          )}
          {launch.note && (
            <text fg={C.red} wrapMode="word">
              {launch.note}
            </text>
          )}
          {report && (
            <>
              <box height={1} />
              <text fg={C.accent} wrapMode="none" truncate>
                <strong>Last report</strong>
                {report.at && <span fg={C.dim}>{`  ${timeOf(report.at)}`}</span>}
              </text>
              <box maxHeight={14} overflow="hidden">
                <Md text={report.text} />
              </box>
            </>
          )}
          {launch.pr?.state === "OPEN" && launch.pr.mediaUrls?.[0] && (
            <>
              <box height={1} />
              <PrImage url={launch.pr.mediaUrls[0]} height={10} />
            </>
          )}
        </>
      )}
      {desc && (
        <>
          <box height={1} />
          <Md text={desc} />
        </>
      )}
    </box>
  );
}

const REVIEW: Record<string, string> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes requested",
  REVIEW_REQUIRED: "waiting for approval",
};

const isToday = (iso: string) => new Date(iso).toDateString() === new Date().toDateString();

const EVENT: Record<OrbisEvent["kind"], { label: string; fg: string }> = {
  launch: { label: "launched", fg: C.yellow },
  pr_opened: { label: "PR opened", fg: C.blue },
  merged: { label: "merged", fg: C.green },
  closed: { label: "PR closed", fg: C.dim },
  cleaned: { label: "cleaned up", fg: C.muted },
  cleanup_blocked: { label: "cleanup blocked", fg: C.red },
  issue_created: { label: "issue created", fg: C.accent },
  resumed: { label: "tab reopened", fg: C.yellow },
  handoff: { label: "handed off", fg: C.orange },
  wrap_up: { label: "wrap-up sent", fg: C.green },
};

function EventRow({ e, title, time }: { e: OrbisEvent; title: string; time: string }) {
  const k = EVENT[e.kind] ?? { label: e.kind, fg: C.dim };
  return (
    <text wrapMode="none" truncate>
      <span fg={C.dim}>{cell(time, 8)}</span>
      <span fg={k.fg}>{cell(k.label, 17)}</span>
      <span fg={C.muted}>{cell(e.key.split(":")[1] ?? e.key, 12)}</span>
      <span fg={C.text}>{title}</span>
    </text>
  );
}

export function TodayView({ events, launches, height }: { events: OrbisEvent[]; launches: Record<string, Launch>; height: number }) {
  const today = events.filter((e) => isToday(e.at));
  const count = (k: OrbisEvent["kind"]) => today.filter((e) => e.kind === k).length;
  const titleOf = (key: string) => launches[key]?.title ?? "";
  return (
    <box flexDirection="column">
      <box flexDirection="row" gap={2}>
        <Stat label="launched" value={String(count("launch"))} fg={C.yellow} />
        <Stat label="PRs opened" value={String(count("pr_opened"))} fg={C.blue} />
        <Stat label="merged" value={String(count("merged"))} fg={C.green} />
        <Stat label="cleaned up" value={String(count("cleaned"))} fg={C.muted} />
      </box>
      <box height={1} />
      {!today.length && <text fg={C.dim}>Nothing yet today. Pick an issue in 1 Issues and press enter.</text>}
      {today
        .slice(-Math.max(1, height - 5))
        .reverse()
        .map((e, i) => (
          <EventRow key={i} e={e} title={titleOf(e.key)} time={timeOf(e.at)} />
        ))}
    </box>
  );
}

export function LogView({ events, launches }: { events: OrbisEvent[]; launches: Record<string, Launch> }) {
  if (!events.length) return <text fg={C.dim}>Nothing logged yet.</text>;
  return (
    <>
      {events.map((e, i) => (
        <EventRow key={i} e={e} title={launches[e.key]?.title ?? e.detail ?? ""} time={shortDate(e.at)} />
      ))}
    </>
  );
}

function Stat({ label, value, fg }: { label: string; value: string; fg: string }) {
  return (
    <box border borderStyle="rounded" borderColor={C.line} paddingLeft={1} paddingRight={1} flexDirection="column" minWidth={14}>
      <text fg={fg}>
        <strong>{value}</strong>
      </text>
      <text fg={C.dim}>{label}</text>
    </box>
  );
}

export const RANGES = [
  { label: "Today", days: 1 },
  { label: "3 days", days: 3 },
  { label: "30 days", days: 30 },
] as const;

export function StatsView(props: {
  events: OrbisEvent[];
  launches: Record<string, Launch>;
  usage: Record<string, Usage | null>;
  range: number;
  byProject: boolean;
  width: number;
  height: number;
}) {
  const r = RANGES[props.range]!;
  const since = new Date();
  since.setHours(0, 0, 0, 0);
  since.setDate(since.getDate() - (r.days - 1));
  const inRange = (iso: string) => new Date(iso) >= since;
  const ev = props.events.filter((e) => inRange(e.at));
  const launches = Object.values(props.launches).filter(
    (l) => inRange(l.startedAt) || ev.some((e) => e.key === l.key),
  );
  const tokens = launches.reduce((s, l) => s + (props.usage[l.key]?.tokens ?? 0), 0);
  const active = launches.reduce((s, l) => s + (props.usage[l.key]?.activeMs ?? 0), 0);
  const merged = ev.filter((e) => e.kind === "merged").length;
  const done = new Set(ev.filter((e) => e.kind === "merged" || e.kind === "cleaned").map((e) => e.key)).size;

  const rows = new Map<string, { name: string; sub: string; tokens: number }>();
  for (const l of launches) {
    const id = props.byProject ? (l.project ?? l.sessionLabel) : l.key;
    const row = rows.get(id) ?? {
      name: props.byProject ? (l.project ?? l.sessionLabel) : `${l.issueId} ${l.title}`,
      sub: props.byProject ? "" : (l.project ?? l.sessionLabel),
      tokens: 0,
    };
    row.tokens += props.usage[l.key]?.tokens ?? 0;
    rows.set(id, row);
  }
  const list = [...rows.values()].sort((a, b) => b.tokens - a.tokens);
  const max = Math.max(1, ...list.map((x) => x.tokens));
  const nameW = Math.min(52, Math.floor(props.width * 0.45));
  const barW = Math.max(6, props.width - nameW - 18 - 10);

  return (
    <box flexDirection="column">
      <text wrapMode="none" truncate>
        {RANGES.map((x, i) => (
          <span key={x.label} fg={i === props.range ? C.accent : C.dim}>
            {i === props.range ? <strong>{x.label}</strong> : x.label}
            {"   "}
          </span>
        ))}
        <span fg={C.dim}>{`│  by ${props.byProject ? "project" : "issue"}`}</span>
      </text>
      <box height={1} />
      <box flexDirection="row" gap={2}>
        <Stat label="tokens" value={fmtTokens(tokens)} fg={C.accent} />
        <Stat label="agent time" value={fmtDuration(active)} fg={C.yellow} />
        <Stat label="issues done" value={String(done)} fg={C.green} />
        <Stat label="PRs merged" value={String(merged)} fg={C.blue} />
      </box>
      <box height={1} />
      {!list.length && <text fg={C.dim}>No sessions in this range.</text>}
      {list.slice(0, Math.max(1, props.height - 9)).map((x) => (
        <text key={x.name} wrapMode="none" truncate>
          <span fg={C.text}>{cell(x.name, nameW)}</span>
          <span fg={C.dim}>{cell(x.sub, 18)}</span>
          <span fg={C.muted}>{cell(x.tokens ? fmtTokens(x.tokens) : "-", 9)}</span>
          <span fg={C.accent}>{"▇".repeat(Math.max(x.tokens ? 1 : 0, Math.round((x.tokens / max) * barW)))}</span>
        </text>
      ))}
      <box height={1} />
      <text fg={C.dim} wrapMode="none" truncate>
        Tokens and agent time come from Claude Code, Codex and Grok transcripts; other agents count as -.
      </text>
    </box>
  );
}

export function SettingsView(props: { cfg: Config; cursor: number; connected: Record<string, boolean | undefined> }) {
  const names = Object.keys(props.cfg.accounts);
  return (
    <box flexDirection="column">
      <text fg={C.muted} wrapMode="none" truncate>
        Workspaces: Linear or GitHub Issues. Each one has its own agent, repo folders and PR instruction. d runs the doctor.
      </text>
      <box height={1} />
      {names.map((name, i) => {
        const a = props.cfg.accounts[name]!;
        const sel = i === props.cursor;
        const conn = props.connected[name];
        const prLabel = PR_PRESETS.find((p) => p.text === a.pr)?.label ?? a.pr;
        return (
          <box
            key={name}
            flexDirection="column"
            border
            borderStyle="rounded"
            borderColor={sel ? C.accent : C.line}
            paddingLeft={1}
            paddingRight={1}
            marginBottom={0}
          >
            <text wrapMode="none" truncate>
              <strong fg={sel ? C.bright : C.text}>{name}</strong>
              <span fg={C.dim}>
                {isGithub(a)
                  ? `  GitHub Issues${a.watch?.length ? ` · ${a.watch.join(", ")}` : " · everything assigned to you"}   `
                  : `  ${a.workspace ?? ""}${a.user ? ` · ${a.user}` : ""}   `}
              </span>
              <span fg={conn === false ? C.red : conn ? C.green : C.dim}>
                {conn === false ? "● not connected" : conn ? "● connected" : "● checking"}
              </span>
            </text>
            <text wrapMode="none" truncate>
              <span fg={C.dim}>{"agent  ".padEnd(9)}</span>
              <span fg={C.text}>{AGENTS[a.agent]?.label ?? a.agent}</span>
            </text>
            <text wrapMode="none" truncate>
              <span fg={C.dim}>{"repos  ".padEnd(9)}</span>
              <span fg={C.text}>{a.roots.join(", ")}</span>
              <span fg={C.dim}>{`  ·  ${Object.keys(a.repos).length} projects mapped`}</span>
            </text>
            <text wrapMode="none" truncate>
              <span fg={C.dim}>{"on PR  ".padEnd(9)}</span>
              <span fg={C.text}>{prLabel}</span>
            </text>
            {sel && (
              <>
                <text wrapMode="none" truncate>
                  <span fg={C.dim}>{"login  ".padEnd(9)}</span>
                  <span fg={a.env && Object.keys(a.env).length ? C.text : C.dim}>
                    {a.env && Object.keys(a.env).length ? Object.entries(a.env).map(([k, v]) => `${k}=${v}`).join("  ") : "agent's default login"}
                  </span>
                </text>
                <text wrapMode="none" truncate>
                  <span fg={C.dim}>{"before ".padEnd(9)}</span>
                  <span fg={a.preamble ? C.text : C.dim}>{a.preamble ?? "nothing added to the launch prompt"}</span>
                </text>
                <text wrapMode="none" truncate>
                  <span fg={C.dim}>{"merged ".padEnd(9)}</span>
                  <span fg={a.on_merge ? C.text : C.dim}>{a.on_merge ?? "clean up right away"}</span>
                </text>
              </>
            )}
          </box>
        );
      })}
      {!names.length && <text fg={C.dim}>No workspaces yet. Press a to connect one.</text>}
      <box height={1} />
      <text wrapMode="none" truncate>
        <span fg={C.dim}>{"Notifications  "}</span>
        <span fg={props.cfg.notify === false ? C.dim : C.green}>{props.cfg.notify === false ? "off" : "on"}</span>
        <span fg={C.dim}>{"  when an agent needs you, a PR opens or work merges (N to switch)"}</span>
      </text>
      <text wrapMode="none" truncate>
        <span fg={C.dim}>{"Updates        "}</span>
        <span fg={props.cfg.auto_update === false ? C.dim : C.green}>{props.cfg.auto_update === false ? "check only" : "automatic"}</span>
        <span fg={C.dim}>{"  auto_update in the config file (e); orbis update in a shell"}</span>
      </text>
    </box>
  );
}

export type InboxRow =
  | { kind: "update"; u: Update }
  | { kind: "batch"; b: Batch }
  | { kind: "draft"; b: Batch; index: number };

const ago = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  return m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};

function Section({ label, count, fg }: { label: string; count: number | string; fg: string }) {
  return (
    <text wrapMode="none" truncate>
      <strong fg={fg}>{label}</strong>
      <span fg={C.dim}>{`  ${count}`}</span>
    </text>
  );
}

/** 8 Inbox: unread Linear updates, then drafts that intake agents proposed. */
export function InboxView(props: {
  rows: InboxRow[];
  offset: number;
  cursor: number;
  width: number;
  updates: number;
  checking: boolean;
  showAccount: boolean;
}) {
  const out: ReactNode[] = [];
  let section = "";
  props.rows.forEach((row, n) => {
    const idx = props.offset + n;
    const sel = idx === props.cursor;
    const sec = row.kind === "update" ? "u" : "d";
    if (sec !== section) {
      section = sec;
      out.push(
        sec === "u"
          ? <Section key={`s-${idx}`} label="Updates" count={props.updates} fg={C.text} />
          : <Section key={`s-${idx}`} label="Drafts" count="from sources you pasted (a)" fg={C.text} />,
      );
    }
    const lead = <span fg={C.accent}>{sel ? "▌ " : "  "}</span>;
    if (row.kind === "update") {
      const u = row.u;
      out.push(
        <box key={`u-${u.account}-${u.id}`} backgroundColor={sel ? C.selBg : undefined}>
          <text wrapMode="none" truncate>
            {lead}
            <span fg={C.dim}>{cell(ago(u.createdAt), 5)}</span>
            <span fg={C.dim}>{cell(u.issueId ?? "", 11)}</span>
            {sel ? <strong fg={C.bright}>{cell(u.title, 44)}</strong> : <span fg={C.text}>{cell(u.title, 44)}</span>}
            <span fg={C.muted}>{cell(u.subtitle, Math.max(10, props.width - 64 - (props.showAccount ? 10 : 0)))}</span>
            {props.showAccount ? <span fg={C.dim}>{u.account}</span> : null}
          </text>
        </box>,
      );
      return;
    }
    if (row.kind === "batch") {
      const b = row.b;
      const open = openDrafts(b);
      out.push(
        <box key={`b-${b.id}`} backgroundColor={sel ? C.selBg : undefined}>
          <text wrapMode="none" truncate>
            {lead}
            <span fg={C.dim}>{cell(ago(b.startedAt), 5)}</span>
            <span fg={b.pending ? C.yellow : open ? C.accent : C.green}>
              {cell(b.pending ? "reading…" : open ? `${open} to review` : "done", 14)}
            </span>
            <span fg={sel ? C.bright : C.text}>{cell(b.summary ?? b.source, Math.max(10, props.width - 34))}</span>
            <span fg={C.dim}>{b.account}</span>
          </text>
        </box>,
      );
      return;
    }
    const d = row.b.drafts[row.index]!;
    out.push(
      <box key={`d-${row.b.id}-${row.index}`} backgroundColor={sel ? C.selBg : undefined}>
        <text wrapMode="none" truncate>
          {lead}
          <span fg={C.dim}>{"   └ "}</span>
          <span fg={d.created ? C.green : d.dropped ? C.dim : C.muted}>{cell(d.created ?? (d.dropped ? "dropped" : "draft"), 11)}</span>
          {sel ? <strong fg={C.bright}>{cell(d.title, props.width - 40)}</strong> : <span fg={d.dropped ? C.dim : C.text}>{cell(d.title, props.width - 40)}</span>}
          <span fg={C.dim}>{d.team ?? ""}</span>
        </text>
      </box>,
    );
  });
  if (!props.rows.length) {
    out.push(
      <text key="empty" fg={C.dim} wrapMode="word">
        {props.checking
          ? "Checking Linear for updates…"
          : "No unread updates in Linear. Press a to paste a Slack thread, a Granola meeting, a video or notes: an agent reads it and proposes issues here."}
      </text>,
    );
  }
  return <>{out}</>;
}

/** Text shown in the details pane for the selected inbox row. */
export function InboxDetail({ row, height }: { row?: InboxRow; height: number }) {
  if (!row) return <text fg={C.dim}>Nothing selected.</text>;
  if (row.kind === "update") {
    return (
      <box flexDirection="column" height={height} overflow="hidden">
        <text fg={C.bright} wrapMode="word"><strong>{row.u.title}</strong></text>
        <box height={1} />
        <text fg={C.text} wrapMode="word">{row.u.subtitle}</text>
        <box height={1} />
        <text fg={C.dim} wrapMode="char">{row.u.url}</text>
        <box height={1} />
        <text fg={C.dim} wrapMode="word">{"enter open in Linear · m mark read · L launch the issue"}</text>
      </box>
    );
  }
  if (row.kind === "batch") {
    return (
      <box flexDirection="column" height={height} overflow="hidden">
        <text fg={C.bright} wrapMode="word"><strong>{row.b.summary ?? "Reading the source…"}</strong></text>
        <box height={1} />
        <text fg={C.muted} wrapMode="char">{row.b.source}</text>
        <box height={1} />
        <text fg={C.dim} wrapMode="word">
          {row.b.pending ? "The agent is still reading it in the orbis-inbox session. enter goes to its tab." : `${row.b.drafts.length} drafts.`}
        </text>
      </box>
    );
  }
  const d = row.b.drafts[row.index]!;
  return (
    <box flexDirection="column" height={height} overflow="hidden">
      <text fg={C.bright} wrapMode="word"><strong>{d.title}</strong></text>
      <box height={1} />
      <Field label="Team"><span fg={C.text}>{d.team ?? "pick when creating"}</span></Field>
      {d.project && <Field label="Project"><span fg={C.text}>{d.project}</span></Field>}
      {d.created && <Field label="Created"><span fg={C.green}>{d.created}</span></Field>}
      <box height={1} />
      {d.description?.trim() && <Md text={d.description} />}
      <box height={1} />
      <text fg={C.dim} wrapMode="word">{"enter create in Linear · d drop"}</text>
    </box>
  );
}

export type JobsRow = { kind: "orphan"; o: Orphan } | { kind: "job"; j: Job };

/** 9 Jobs: worktrees no session owns, then scheduled jobs. */
export function JobsView(props: { rows: JobsRow[]; offset: number; cursor: number; width: number; scanning: boolean; orphans: number; jobs: number }) {
  const out: ReactNode[] = [];
  let section = "";
  props.rows.forEach((row, n) => {
    const idx = props.offset + n;
    const sel = idx === props.cursor;
    if (row.kind !== section) {
      section = row.kind;
      out.push(
        row.kind === "orphan"
          ? <Section key={`s-${idx}`} label="Worktrees left behind" count={props.orphans} fg={C.text} />
          : <Section key={`s-${idx}`} label="Scheduled jobs" count={`${props.jobs} · Codex automations and launchd; read only`} fg={C.text} />,
      );
    }
    const lead = <span fg={C.accent}>{sel ? "▌ " : "  "}</span>;
    if (row.kind === "orphan") {
      const o = row.o;
      const state =
        o.empty ? "empty folder" : o.dirty ? `${o.dirty} uncommitted` : o.ahead === null ? "never pushed" : o.ahead ? `${o.ahead} unpushed` : "clean";
      const pr = o.empty ? "" : o.pr ? `PR #${o.pr.number} ${o.pr.state.toLowerCase()}` : "no PR";
      out.push(
        <box key={o.dir} backgroundColor={sel ? C.selBg : undefined}>
          <text wrapMode="none" truncate>
            {lead}
            <span fg={sel ? C.bright : C.text}>{cell(o.dir.replace(process.env.HOME ?? "", "~"), Math.max(20, props.width - 50))}</span>
            <span fg={state === "clean" || state === "empty folder" ? C.green : C.orange}>{cell(state, 16)}</span>
            <span fg={o.pr?.state === "MERGED" ? C.green : C.muted}>{cell(pr, 18)}</span>
            <span fg={C.dim}>{shortDate(o.lastCommit)}</span>
          </text>
        </box>,
      );
      return;
    }
    const j = row.j;
    const health =
      j.source === "codex" ? j.status
      : j.running ? "running"
      : j.status !== "loaded" ? "not loaded"
      : j.lastExit === 0 || j.lastExit === null ? "ok"
      : `exit ${j.lastExit}`;
    const fg = health === "active" || health === "ok" || health === "running" ? C.green : health === "paused" ? C.dim : C.red;
    out.push(
      <box key={`${j.source}-${j.name}`} backgroundColor={sel ? C.selBg : undefined}>
        <text wrapMode="none" truncate>
          {lead}
          <span fg={C.dim}>{cell(j.source, 8)}</span>
          <span fg={sel ? C.bright : C.text}>{cell(j.name, 40)}</span>
          <span fg={C.muted}>{cell(j.schedule, 28)}</span>
          <span fg={fg}>{health}</span>
        </text>
      </box>,
    );
  });
  if (!props.rows.length) {
    out.push(<text key="e" fg={C.dim}>{props.scanning ? "Looking for worktrees and scheduled jobs…" : "No worktrees left behind and no scheduled jobs found."}</text>);
  }
  return <>{out}</>;
}

export type Modal =
  | { kind: "repo"; issue: Issue; background: boolean; repos: string[]; index: number; goal?: boolean; agent?: string }
  | { kind: "clone"; issue: Issue; background: boolean; goal?: boolean; agent?: string; target: string; repos: string[]; cloning?: boolean }
  | { kind: "launch-agent"; count: number; index: number; workspaceAgent?: string }
  | { kind: "watch"; account: string; picker: Picker }
  | { kind: "new-title"; account: string; value: string }
  | { kind: "confirm-remove"; account: string }
  | { kind: "edit-roots"; account: string; value: string }
  | { kind: "edit-pr"; account: string; index: number; custom: string; editing: boolean }
  | { kind: "pick-agent"; account: string; index: number }
  | { kind: "new-team"; account: string; title: string; teams: Team[]; index: number; start: boolean; description?: string; draft?: { batch: Batch; index: number } }
  | { kind: "source"; account: string; value: string }
  | { kind: "local-title"; account: string; value: string; goal: boolean }
  | { kind: "local-repo"; account: string; title: string; repos: string[]; index: number; goal: boolean }
  | { kind: "handoff"; launch: Launch; index: number }
  | { kind: "confirm-orphan"; orphan: Orphan }
  | { kind: "edit-text"; account: string; field: "env" | "preamble" | "on_merge"; value: string }
  | { kind: "search"; value: string; index: number }
  | { kind: "preview"; issue: Issue }
  | { kind: "diff"; title: string; files: FilePatch[] | null; scroll: number }
  | { kind: "doctor"; checks: Check[] | null }
  | { kind: "help" };

const HELP: Array<[string, string]> = [
  ["1-9", "switch view"],
  ["↑↓ j k", "move"],
  ["tab", "filter by account"],
  ["← →", "filter by project"],
  ["/", "filter this view: id, title, description, labels, project, parent"],
  ["ctrl+k", "search every issue in every workspace, and Linear or GitHub server-side"],
  ["s", "cycle the status filter: all, started, todo, backlog, triage"],
  ["enter", "launch issue · Sessions: jump to its tab, or reopen a lost one"],
  ["b", "launch in the background"],
  ["G", "launch with a goal: a done condition the agent must prove"],
  ["A", "launch with another agent; the account stays the workspace's"],
  ["L", "local task with no Linear issue (worktree, tab, agent)"],
  ["H", "Sessions: hand the work to another agent"],
  ["D", "Sessions: start the dev server on a free port and open it"],
  ["x", "mark several, then enter or b"],
  ["space", "show or hide sub-issues"],
  ["F", "only sub-issues"],
  ["S", "open a shell split in the issue's tab"],
  ["z", "pause the agent (Esc) · z again resumes it"],
  ["i", "show or hide details"],
  ["o / O", "open issue / pull request in the browser"],
  ["v", "Sessions: view the pull request's diff"],
  ["c / C", "clean up a session (C skips the safety checks)"],
  ["n", "new issue"],
  ["Inbox", "a paste a source · enter open or create · m mark read · d drop · L launch"],
  ["Jobs", "d remove a worktree left behind (same checks as wt-rm)"],
  ["r", "refresh"],
  ["Stats: t g", "time range · group by issue or project"],
  ["Settings", "a add · d doctor · R reconnect · x remove · g agent · f folders · w GitHub repos · p PR · l login · b before · m merged · N notifications"],
  ["q", "quit"],
];

function Title({ children }: { children: string }) {
  return (
    <text fg={C.bright} wrapMode="none" truncate>
      <strong>{children}</strong>
    </text>
  );
}

function Sub({ children }: { children: string }) {
  return (
    <text fg={C.dim} wrapMode="none" truncate>
      {children}
    </text>
  );
}

function Choice({ sel, label, extra }: { sel: boolean; label: string; extra?: string }) {
  return (
    <box backgroundColor={sel ? C.selBg : undefined}>
      <text wrapMode="none" truncate>
        <span fg={C.accent}>{sel ? "› " : "  "}</span>
        <span fg={sel ? C.bright : C.text}>{extra ? label.padEnd(18) : label}</span>
        {extra ? <span fg={C.dim}>{extra}</span> : null}
      </text>
    </box>
  );
}

function Input({ value, wrap }: { value: string; wrap?: boolean }) {
  return (
    <box border borderStyle="single" borderColor={C.accent} paddingLeft={1} paddingRight={1}>
      <text fg={C.bright} wrapMode={wrap ? "char" : "none"} truncate={!wrap}>{`${value}▏`}</text>
    </box>
  );
}

const FIELD_HELP: Record<"env" | "preamble" | "on_merge", [string, string]> = {
  env: [
    "Agent login for this workspace",
    "NAME=path pairs, separated by spaces, e.g. CLAUDE_CONFIG_DIR=~/.claude-personal CODEX_HOME=~/.codex-personal. Paths only, never tokens: Rex saves them with the tab. Empty uses the agent's default login.",
  ],
  preamble: ["Added before every launch prompt", "e.g. Read the project's notes in engram and the Second Brain before you start."],
  on_merge: [
    "Sent to the agent when its PR merges",
    "orbis waits until the agent goes idle (30 min at most), then cleans up. e.g. Close the session: save a summary and note what you learned. Empty cleans up right away.",
  ],
};

/**
 * Filterable multi-select of GitHub repos: type to filter, space toggles,
 * enter confirms. Row 0 is "every issue assigned to me" (an empty selection).
 */
export function RepoPicker({ picker, height, width }: { picker: Picker; height: number; width: number }) {
  const rows = pickerRows(picker);
  const all = ["", ...rows];
  const size = Math.max(3, height);
  const start = Math.max(0, Math.min(picker.index - Math.floor(size / 2), all.length - size));
  const home = process.env.HOME ?? "";
  // Columns cut by hand: a row the renderer truncates loses its middle.
  const nameW = Math.max(16, Math.min(40, Math.floor((width - 6) * 0.55)));
  const noteW = Math.max(0, width - 6 - nameW - 1);
  const tail = (s: string, n: number) => (s.length <= n ? s : n <= 1 ? "" : "…" + s.slice(s.length - n + 1));
  const isOn = (r: string) => picker.selected.some((s) => s.toLowerCase() === r.toLowerCase());
  return (
    <box flexDirection="column">
      <Input value={picker.filter} />
      {picker.error && (
        <text fg={C.red} wrapMode="word">
          {picker.error}
        </text>
      )}
      {!picker.repos && !picker.error && <text fg={C.dim}>Asking gh for your repos…</text>}
      {all.slice(start, start + size).map((r, n) => {
        const i = start + n;
        const sel = i === picker.index;
        const on = i === 0 ? picker.selected.length === 0 : isOn(r);
        const clone = i > 0 && picker.clones ? picker.clones.get(r.toLowerCase()) : undefined;
        const note =
          i === 0 ? "no repo list"
          : !r.includes("/") ? "owner: every repo"
          : !picker.clones ? ""
          : clone ? clone.replace(home, "~")
          : "not cloned";
        return (
          <box key={r || "*"} backgroundColor={sel ? C.selBg : undefined}>
            <text wrapMode="none" truncate>
              <span fg={C.accent}>{sel ? "› " : "  "}</span>
              <span fg={on ? C.green : C.dim}>{on ? "[x] " : "[ ] "}</span>
              <span fg={sel ? C.bright : C.text}>{pad(i === 0 ? "Every issue assigned to me" : r, nameW)}</span>
              <span fg={clone || i === 0 || !r.includes("/") ? C.dim : C.orange}>{` ${tail(note, noteW)}`}</span>
            </text>
          </box>
        );
      })}
      {picker.repos && !rows.length && picker.filter && <text fg={C.dim}>No repo matches.</text>}
    </box>
  );
}

export type SearchProps = { results: Issue[]; loading: boolean; launches: Record<string, Launch>; height: number; width: number };

const STATUS_FG: Record<string, string> = { started: C.yellow, unstarted: C.muted, backlog: C.dim, triage: C.orange, completed: C.green, canceled: C.dim };
const CHECK_FG: Record<string, string> = { ok: C.green, warn: C.orange, fail: C.red };

function SearchPalette({ modal, search }: { modal: Extract<Modal, { kind: "search" }>; search: SearchProps }) {
  const rows = Math.max(3, search.height - 6);
  const start = Math.max(0, Math.min(modal.index - Math.floor(rows / 2), search.results.length - rows));
  const shown = search.results.slice(start, start + rows);
  const remote = search.results.filter((i) => i.remote).length;
  // Columns that fit: the title takes what is left; parent, project and account drop out when narrow.
  const w = search.width - 2;
  const col = { id: 12, status: 13, parent: w >= 100 ? 12 : 0, project: w >= 90 ? 18 : 0, account: w >= 78 ? 12 : 0, mark: 8, title: 0 };
  col.title = Math.max(16, w - col.id - col.status - col.parent - col.project - col.account - col.mark);
  return (
    <>
      <Title>Search issues</Title>
      <text fg={C.dim} wrapMode="word">
        {`Every workspace, every status, sub-issues and parents${search.loading ? " · asking the servers…" : remote ? ` · ${remote} more from the servers (not assigned to you or not loaded)` : ""}`}
      </text>
      <box height={1} />
      <Input value={modal.value} />
      <box height={1} />
      {!modal.value.trim() && <text fg={C.dim}>Type an id (PHA-86), words from the title or description, a label, a project or a parent.</text>}
      {modal.value.trim() !== "" && !search.results.length && (
        <text fg={C.dim}>{search.loading ? "Searching…" : "Nothing matches."}</text>
      )}
      {shown.map((i, n) => {
        const sel = start + n === modal.index;
        const launched = search.launches[keyOf(i.account, i.id)];
        return (
          <box key={`${i.account}:${i.id}`} backgroundColor={sel ? C.selBg : undefined}>
            <text wrapMode="none" truncate>
              <span fg={C.accent}>{sel ? "› " : "  "}</span>
              <span fg={C.dim}>{cell(i.id, col.id)}</span>
              <span fg={sel ? C.bright : C.text}>{cell(!col.parent && i.parentId ? `${i.title} · in ${i.parentId}` : i.title, col.title)}</span>
              <span fg={STATUS_FG[i.statusType] ?? C.muted}>{cell(i.status, col.status)}</span>
              <span fg={C.dim}>{cell(i.parentId ? `in ${i.parentId}` : "", col.parent)}</span>
              <span fg={C.muted}>{cell(i.project ?? i.team, col.project)}</span>
              <span fg={C.dim}>{cell(i.account, col.account)}</span>
              <span fg={i.remote ? C.blue : C.green}>{i.remote ? "server" : launched && launched.phase !== "cleaned" ? "session" : ""}</span>
            </text>
          </box>
        );
      })}
      <box height={1} />
      <Sub>enter show it and launch from there · ↑↓ move · esc close</Sub>
    </>
  );
}

export function ModalView({ modal, accounts, installed, search }: { modal: Modal; accounts: string[]; installed: string[]; search: SearchProps }) {
  return (
    <box
      position="absolute"
      top={3}
      left={4}
      right={4}
      bottom={modal.kind === "diff" ? 2 : undefined}
      border
      borderStyle="rounded"
      borderColor={C.accent}
      backgroundColor={C.panel}
      paddingLeft={2}
      paddingRight={2}
      paddingTop={1}
      paddingBottom={1}
      flexDirection="column"
      zIndex={10}
    >
      {modal.kind === "search" && <SearchPalette modal={modal} search={search} />}
      {modal.kind === "diff" && <DiffModal title={modal.title} files={modal.files} scroll={modal.scroll} />}
      {modal.kind === "preview" && (
        <>
          <Title>{`${modal.issue.id} ${modal.issue.title}`}</Title>
          <text fg={C.dim} wrapMode="word">
            {`${modal.issue.status} · ${modal.issue.project ?? modal.issue.team} · ${modal.issue.account}${modal.issue.assignee ? ` · assigned to ${modal.issue.assignee}` : " · unassigned"}${modal.issue.parentId ? ` · sub-issue of ${modal.issue.parentId}` : ""}`}
          </text>
          <box height={1} />
          {modal.issue.description?.trim() ? (
            <box maxHeight={16} overflow="hidden">
              <Md text={modal.issue.description} />
            </box>
          ) : (
            <text fg={C.dim}>(no description)</text>
          )}
          <box height={1} />
          <text fg={C.dim} wrapMode="word">
            Not in your lists: it is not assigned to you, or it is done. enter launch · b background · o open in the browser · esc close
          </text>
        </>
      )}
      {modal.kind === "doctor" && (
        <>
          <Title>Doctor</Title>
          <text fg={C.dim} wrapMode="word">Same checks as orbis doctor in a shell. r run again · any other key closes</text>
          <box height={1} />
          {!modal.checks && <text fg={C.dim}>Running checks…</text>}
          {modal.checks?.map((c) => (
            <box key={c.name} flexDirection="column">
              <text wrapMode="none" truncate>
                <span fg={CHECK_FG[c.status]}>{cell(c.status, 6)}</span>
                <span fg={C.bright}>{cell(c.name, 20)}</span>
                <span fg={C.text}>{c.detail}</span>
              </text>
              {c.fix && c.status !== "ok" && (
                <box paddingLeft={26}>
                  <text fg={C.dim} wrapMode="word">{`fix: ${c.fix}`}</text>
                </box>
              )}
            </box>
          ))}
        </>
      )}
      {modal.kind === "help" && (
        <>
          <Title>Keys</Title>
          <box height={1} />
          {HELP.map(([k, v]) => (
            <text wrapMode="none" truncate key={k}>
              <span fg={C.bright}>{cell(k, 14)}</span>
              <span fg={C.muted}>{v}</span>
            </text>
          ))}
        </>
      )}
      {modal.kind === "repo" && (
        <>
          <Title>{`Which repo is "${modal.issue.project ?? modal.issue.team}"?`}</Title>
          <Sub>orbis remembers it for next time. enter pick · esc cancel</Sub>
          <box height={1} />
          {modal.repos.slice(Math.max(0, modal.index - 8), Math.max(0, modal.index - 8) + 16).map((r) => (
            <Choice key={r} sel={r === modal.repos[modal.index]} label={r.replace(process.env.HOME ?? "", "~")} />
          ))}
        </>
      )}
      {modal.kind === "clone" && (
        <>
          <Title>{`${modal.issue.repo} has no local clone`}</Title>
          <box height={1} />
          {modal.cloning ? (
            <text fg={C.muted} wrapMode="word">{`Cloning into ${modal.target.replace(process.env.HOME ?? "", "~")}…`}</text>
          ) : (
            <>
              <text fg={C.text} wrapMode="word">
                {`Clone ${modal.issue.repo} into ${modal.target.replace(process.env.HOME ?? "", "~")}? orbis runs gh repo clone, then launches the issue and remembers the clone.`}
              </text>
              <box height={1} />
              <Sub>{`y clone${modal.repos.length ? " · n pick a local repo instead" : ""} · esc cancel`}</Sub>
            </>
          )}
        </>
      )}
      {modal.kind === "watch" && (
        <>
          <Title>{`Repos ${modal.account} watches`}</Title>
          <Sub>type to filter · space toggle · enter save · esc cancel</Sub>
          <box height={1} />
          <RepoPicker picker={modal.picker} height={Math.max(5, search.height - 8)} width={search.width - 4} />
        </>
      )}
      {modal.kind === "new-title" && (
        <>
          <Title>New issue</Title>
          <Sub>{`Workspace: ${modal.account}${accounts.length > 1 ? " (tab to switch)" : ""} · enter next · esc cancel`}</Sub>
          <box height={1} />
          <box border borderStyle="single" borderColor={C.accent} paddingLeft={1} paddingRight={1}>
            <text fg={C.bright} wrapMode="none" truncate>{`${modal.value}▏`}</text>
          </box>
        </>
      )}
      {modal.kind === "new-team" && (
        <>
          <Title>{`Team for "${modal.title}"`}</Title>
          <Sub>{`enter create · s start working on it now: ${modal.start ? "yes" : "no"} · esc cancel`}</Sub>
          <box height={1} />
          {modal.teams.map((t, i) => (
            <Choice key={t.id} sel={i === modal.index} label={`${t.key ?? ""} ${t.name}`} />
          ))}
        </>
      )}
      {modal.kind === "confirm-remove" && (
        <>
          <Title>{`Remove ${modal.account}?`}</Title>
          <box height={1} />
          <text fg={C.muted} wrapMode="word">
            orbis forgets this workspace and deletes its login from the Keychain. Worktrees and sessions already
            running stay as they are. Nothing changes in Linear.
          </text>
          <box height={1} />
          <Sub>y remove · any other key cancels</Sub>
        </>
      )}
      {modal.kind === "edit-roots" && (
        <>
          <Title>{`Repo folders for ${modal.account}`}</Title>
          <Sub>Separate several with commas · enter save · esc cancel</Sub>
          <box height={1} />
          <box border borderStyle="single" borderColor={C.accent} paddingLeft={1} paddingRight={1}>
            <text fg={C.bright} wrapMode="none" truncate>{`${modal.value}▏`}</text>
          </box>
        </>
      )}
      {modal.kind === "pick-agent" && (
        <>
          <Title>{`Agent for ${modal.account}`}</Title>
          <Sub>enter pick · esc cancel</Sub>
          <box height={1} />
          {Object.keys(AGENTS).map((a, i) => (
            <Choice key={a} sel={i === modal.index} label={AGENTS[a]!.label} extra={installed.includes(a) ? "installed" : "not found"} />
          ))}
        </>
      )}
      {modal.kind === "source" && (
        <>
          <Title>Paste a source</Title>
          <Sub>{`A Slack link, a Granola meeting, a Loom or Drive video, or notes. Workspace: ${modal.account}${accounts.length > 1 ? " (tab to switch)" : ""}`}</Sub>
          <Sub>An agent reads it in the orbis-inbox session and proposes issues; nothing is created until you approve each one. enter start · esc cancel</Sub>
          <box height={1} />
          <Input value={modal.value} wrap />
        </>
      )}
      {modal.kind === "local-title" && (
        <>
          <Title>Local task (no Linear issue)</Title>
          <Sub>{`What should the agent do? Uses ${modal.account}'s agent and PR settings${accounts.length > 1 ? " (tab to switch)" : ""}. ctrl+g goal mode: ${modal.goal ? "on" : "off"} · enter next · esc cancel`}</Sub>
          <box height={1} />
          <Input value={modal.value} wrap />
        </>
      )}
      {modal.kind === "local-repo" && (
        <>
          <Title>{`Which repo for "${modal.title}"?`}</Title>
          <Sub>enter launch · esc cancel</Sub>
          <box height={1} />
          {modal.repos.slice(Math.max(0, modal.index - 8), Math.max(0, modal.index - 8) + 16).map((r) => (
            <Choice key={r} sel={r === modal.repos[modal.index]} label={r.replace(process.env.HOME ?? "", "~")} />
          ))}
        </>
      )}
      {modal.kind === "launch-agent" && (
        <>
          <Title>{modal.count > 1 ? `Launch ${modal.count} issues with` : "Launch with"}</Title>
          <Sub>Only for this launch; the account stays the workspace's. enter launch · b background · esc cancel</Sub>
          <box height={1} />
          {Object.keys(AGENTS).map((a, i) => (
            <Choice
              key={a}
              sel={i === modal.index}
              label={AGENTS[a]!.label}
              extra={a === modal.workspaceAgent ? "workspace default" : installed.includes(a) ? "installed" : "not found"}
            />
          ))}
        </>
      )}
      {modal.kind === "handoff" && (
        <>
          <Title>{`Hand ${modal.launch.issueId} to another agent`}</Title>
          <Sub>The new agent gets the issue, the branch's commits and changes, and where the old conversation is. enter pick · esc cancel</Sub>
          <box height={1} />
          {Object.keys(AGENTS).map((a, i) => (
            <Choice
              key={a}
              sel={i === modal.index}
              label={AGENTS[a]!.label}
              extra={a === modal.launch.agent ? "current: reopens its conversation" : installed.includes(a) ? "installed" : "not found"}
            />
          ))}
        </>
      )}
      {modal.kind === "confirm-orphan" && (
        <>
          <Title>{`Remove ${modal.orphan.dir.replace(process.env.HOME ?? "", "~")}?`}</Title>
          <box height={1} />
          <text fg={C.muted} wrapMode="word">
            {modal.orphan.empty
              ? "An empty folder a removed worktree left behind. orbis deletes it only while it holds no files."
              : `Removes the worktree and its local branch ${modal.orphan.branch}, only if it has no uncommitted changes and nothing unpushed (the wt-rm rules). The remote branch and any PR stay.`}
          </text>
          <box height={1} />
          <Sub>y remove · any other key cancels</Sub>
        </>
      )}
      {modal.kind === "edit-text" && (
        <>
          <Title>{`${FIELD_HELP[modal.field][0]} (${modal.account})`}</Title>
          <text fg={C.dim} wrapMode="word">{FIELD_HELP[modal.field][1]}</text>
          <Sub>enter save · esc cancel</Sub>
          <box height={1} />
          <Input value={modal.value} wrap />
        </>
      )}
      {modal.kind === "edit-pr" && (
        <>
          <Title>{`When the work is ready (${modal.account})`}</Title>
          <Sub>{modal.editing ? "enter save · esc back" : "enter pick · esc cancel"}</Sub>
          <box height={1} />
          {[...PR_PRESETS.map((p) => p.label), "Write my own instruction"].map((label, i) => (
            <Choice key={label} sel={i === modal.index} label={label} />
          ))}
          {modal.editing && (
            <>
              <box height={1} />
              <box border borderStyle="single" borderColor={C.accent} paddingLeft={1} paddingRight={1}>
                <text fg={C.bright} wrapMode="word">{`${modal.custom}▏`}</text>
              </box>
            </>
          )}
        </>
      )}
    </box>
  );
}
