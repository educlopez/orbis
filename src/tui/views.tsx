import type { ReactNode } from "react";
import { AGENTS } from "../agents.ts";
import { PR_PRESETS, type Config } from "../config.ts";
import type { Issue } from "../linear/issues.ts";
import { keyOf, type Launch, type OrbisEvent } from "../state.ts";
import { fmtDuration, fmtTokens, type Usage } from "../usage.ts";
import type { IssueRow } from "./App.tsx";
import type { Team } from "./data.ts";
import { C, pad, plainText, priorityMark, shortDate, timeOf } from "./theme.ts";

/** A column cell: text cut to the width minus one, then a space before the next column. */
const cell = (s: string, n: number) => (n <= 0 ? "" : pad(s, n - 1) + " ");

export type AgentStates = Record<string, string | null>;

/** One status chip for an issue or session. */
export function statusChip(launch: Launch | undefined, agent: string | null | undefined) {
  if (!launch || launch.phase === "cleaned") return { text: "", fg: C.dim };
  if (launch.phase === "blocked") return { text: "● cleanup blocked", fg: C.red };
  if (launch.phase === "merged") return { text: "● merged", fg: C.green };
  if (launch.phase === "closed") return { text: "● PR closed", fg: C.dim };
  if (launch.paused) return { text: "● paused", fg: C.orange };
  if (agent === "blocked") return { text: "● needs you", fg: C.red };
  if (launch.phase === "pr") return { text: `● PR #${launch.pr?.number}`, fg: C.blue };
  if (agent === "done" || agent === "idle") return { text: "● idle", fg: C.green };
  return { text: "● working", fg: C.yellow };
}

/** Column widths that fit the list's width: optional columns drop out when narrow. */
export function columns(width: number) {
  const c = { lead: 4, prio: 4, id: 11, project: 0, labels: 0, status: 15, date: 0, title: 0 };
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
  const col = columns(props.width);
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
  height: number;
  width: number;
}) {
  const { issue, launch } = props;
  if (!issue && !launch) {
    return (
      <text fg={C.dim} wrapMode="word">
        Nothing selected.
      </text>
    );
  }
  const title = issue?.title ?? launch!.title;
  const prio = issue ? priorityMark(issue.priority) : null;
  const chip = statusChip(launch, props.agent);
  const desc = issue ? plainText(issue.description) : "";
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
          {launch.note && (
            <text fg={C.red} wrapMode="word">
              {launch.note}
            </text>
          )}
        </>
      )}
      {desc && (
        <>
          <box height={1} />
          <text fg={C.muted} wrapMode="word">
            {desc}
          </text>
        </>
      )}
    </box>
  );
}

const isToday = (iso: string) => new Date(iso).toDateString() === new Date().toDateString();

const EVENT: Record<OrbisEvent["kind"], { label: string; fg: string }> = {
  launch: { label: "launched", fg: C.yellow },
  pr_opened: { label: "PR opened", fg: C.blue },
  merged: { label: "merged", fg: C.green },
  closed: { label: "PR closed", fg: C.dim },
  cleaned: { label: "cleaned up", fg: C.muted },
  cleanup_blocked: { label: "cleanup blocked", fg: C.red },
  issue_created: { label: "issue created", fg: C.accent },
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
        Tokens and agent time come from Claude Code and Codex transcripts; other agents count as -.
      </text>
    </box>
  );
}

export function SettingsView(props: { cfg: Config; cursor: number; connected: Record<string, boolean | undefined> }) {
  const names = Object.keys(props.cfg.accounts);
  return (
    <box flexDirection="column">
      <text fg={C.muted} wrapMode="none" truncate>
        Linear workspaces. Each one has its own agent, repo folders and PR instruction.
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
              <span fg={C.dim}>{`  ${a.workspace ?? ""}${a.user ? ` · ${a.user}` : ""}   `}</span>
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
    </box>
  );
}

export type Modal =
  | { kind: "repo"; issue: Issue; background: boolean; repos: string[]; index: number }
  | { kind: "new-title"; account: string; value: string }
  | { kind: "new-team"; account: string; title: string; teams: Team[]; index: number; start: boolean }
  | { kind: "confirm-remove"; account: string }
  | { kind: "edit-roots"; account: string; value: string }
  | { kind: "edit-pr"; account: string; index: number; custom: string; editing: boolean }
  | { kind: "pick-agent"; account: string; index: number }
  | { kind: "help" };

const HELP: Array<[string, string]> = [
  ["1-7", "switch view"],
  ["↑↓ j k", "move"],
  ["tab", "filter by account"],
  ["← →", "filter by project"],
  ["/", "filter by text"],
  ["enter", "launch issue · Sessions: jump to its tab"],
  ["b", "launch in the background"],
  ["x", "mark several, then enter or b"],
  ["space", "show or hide sub-issues"],
  ["F", "only sub-issues"],
  ["S", "open a shell split in the issue's tab"],
  ["z", "pause the agent (Esc) · z again resumes it"],
  ["i", "show or hide details"],
  ["o / O", "open issue / pull request in the browser"],
  ["c / C", "clean up a session (C skips the safety checks)"],
  ["n", "new issue"],
  ["r", "refresh"],
  ["Stats: t g", "time range · group by issue or project"],
  ["Settings", "a add · R reconnect · x remove · g agent · f folders · p PR · N notifications"],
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

export function ModalView({ modal, accounts, installed }: { modal: Modal; accounts: string[]; installed: string[] }) {
  return (
    <box
      position="absolute"
      top={3}
      left={4}
      right={4}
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
