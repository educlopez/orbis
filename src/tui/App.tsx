import { useKeyboard, usePaste, useRenderer, useTerminalDimensions } from "@opentui/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AGENTS, installedAgents } from "../agents.ts";
import { CONFIG_PATH, PR_PRESETS, repoFor, saveConfig, type Config } from "../config.ts";
import { cleanupLaunch, launchIssue, syncLaunch } from "../launch.ts";
import { connectAccount, forgetClient, issueChildren, whoami, type Issue } from "../linear/issues.ts";
import { notify } from "../notify.ts";
import { deleteCredentials, hasCredentials } from "../linear/oauth.ts";
import * as rex from "../rex.ts";
import { run } from "../sh.ts";
import { keyOf, loadState, logEvent, readEvents, saveState, type Launch, type OrbisEvent, type State } from "../state.ts";
import { launchUsage, type Usage } from "../usage.ts";
import { createIssue, findRepos, listTeams, loadIssues } from "./data.ts";
import { Hint, Onboarding } from "./Onboarding.tsx";
import { C, editText, fitHints, SPINNER, tabLabel, type Key } from "./theme.ts";
import {
  DetailPane,
  IssueList,
  LogView,
  ModalView,
  RANGES,
  SessionList,
  SettingsView,
  StatsView,
  TodayView,
  type AgentStates,
  type Modal,
} from "./views.tsx";

const VIEWS = ["Issues", "Backlog", "Sessions", "Today", "Log", "Stats", "Settings"] as const;
type View = (typeof VIEWS)[number];

/** Poll PRs and agent status this often. */
const SYNC_MS = 20_000;
/** Show the details pane by default from this width up. */
const WIDE = 130;

type Expansion = "loading" | { open: Issue[]; done: number };
export type IssueRow = { issue: Issue; depth: 0 | 1; subs?: number; expansion?: Expansion };

type Flash = { text: string; kind: "info" | "ok" | "error" };

export function App({ initialCfg }: { initialCfg: Config }) {
  const renderer = useRenderer();
  const { width, height } = useTerminalDimensions();
  const [cfg, setCfg] = useState(initialCfg);
  const accounts = Object.keys(cfg.accounts);
  const installed = useMemo(() => installedAgents(), []);

  const [wizard, setWizard] = useState<null | "first-run" | "add">(accounts.length ? null : "first-run");
  const [view, setView] = useState<View>("Issues");
  const [accountFilter, setAccountFilter] = useState<string | null>(null);
  const [projectFilter, setProjectFilter] = useState<string | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [backlog, setBacklog] = useState<Issue[]>([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [cursor, setCursor] = useState(0);
  const [marked, setMarked] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [filtering, setFiltering] = useState(false);
  const [flash, setFlash] = useState<Flash | null>(null);
  const [modal, setModal] = useState<Modal | null>(null);
  const [state, setState] = useState<State>({ launches: {} });
  const [agentStates, setAgentStates] = useState<AgentStates>({});
  const [usage, setUsage] = useState<Record<string, Usage | null>>({});
  const [events, setEvents] = useState<OrbisEvent[]>([]);
  const [connected, setConnected] = useState<Record<string, boolean | undefined>>({});
  const [details, setDetails] = useState<boolean | null>(null);
  const [range, setRange] = useState(0);
  const [byProject, setByProject] = useState(false);
  const [tick, setTick] = useState(0);
  const [expanded, setExpanded] = useState<Record<string, Expansion>>({});
  const [subsOnly, setSubsOnly] = useState(false);
  const busy = useRef(false);
  const cfgRef = useRef(cfg);
  cfgRef.current = cfg;
  const lastAgent = useRef<AgentStates | null>(null);

  const say = (text: string, kind: Flash["kind"] = "info") => setFlash({ text, kind });
  const showDetails = details ?? width >= WIDE;

  useEffect(() => {
    if (!loading) return;
    const t = setInterval(() => setTick((n) => n + 1), 90);
    return () => clearInterval(t);
  }, [loading]);

  const persist = useCallback(async (s: State) => {
    await saveState(s);
    setState({ ...s, launches: { ...s.launches } });
    setEvents(await readEvents());
  }, []);

  const checkConnections = useCallback(async (c: Config) => {
    const out: Record<string, boolean> = {};
    for (const a of Object.keys(c.accounts)) out[a] = await hasCredentials(a).catch(() => false);
    setConnected(out);
    // Accounts from older configs lack the workspace name: fill it in once.
    const missing = Object.keys(c.accounts).filter((a) => out[a] && !c.accounts[a]!.workspace);
    if (!missing.length) return;
    const next: Config = { ...c, accounts: { ...c.accounts } };
    for (const a of missing) {
      const me = await whoami(a).catch(() => null);
      if (me) next.accounts[a] = { ...next.accounts[a]!, workspace: me.workspace.name, url: me.workspace.url, user: me.user.name };
    }
    await saveConfig(next);
    setCfg(next);
  }, []);

  const refreshIssues = useCallback(async (c: Config) => {
    if (!Object.keys(c.accounts).length) return;
    setLoading(true);
    const r = await loadIssues(c);
    setIssues(r.active);
    setBacklog(r.backlog);
    setLoading(false);
    setLoaded(true);
    if (r.disconnected.length) {
      setConnected((x) => ({ ...x, ...Object.fromEntries(r.disconnected.map((a) => [a, false])) }));
      say(`Not connected: ${r.disconnected.join(", ")}. Go to 7 Settings and press R.`, "error");
    } else if (r.errors.length) say(r.errors.join(" · "), "error");
  }, []);

  const refreshUsage = useCallback(async (launches: Launch[]) => {
    const out: Record<string, Usage | null> = {};
    for (const l of launches) out[l.key] = await launchUsage(l).catch(() => null);
    setUsage((u) => ({ ...u, ...out }));
  }, []);

  const syncAll = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const s = await loadState();
      let changed = false;
      const statuses: AgentStates = {};
      const live: Launch[] = [];
      const alerts: Array<[string, string]> = [];
      for (const l of Object.values(s.launches)) {
        if (l.phase === "cleaned") continue;
        const before = l.phase;
        if (await syncLaunch(l).catch(() => false)) changed = true;
        const after = l.phase as Launch["phase"];
        if (before !== after) {
          if (after === "pr") alerts.push([`PR #${l.pr?.number} opened`, `${l.issueId} ${l.title}`]);
          if (after === "cleaned" && l.pr?.state === "MERGED") alerts.push([`${l.issueId} merged`, "Worktree, branch and tab cleaned up"]);
          if (after === "blocked") alerts.push([`${l.issueId} merged, cleanup blocked`, l.note ?? ""]);
        }
        if (after === "cleaned") continue;
        live.push(l);
        statuses[l.key] = await rex.agentStatus(l.sessionId, l.agentBlock).catch(() => null);
        const prev = lastAgent.current?.[l.key];
        if (lastAgent.current && statuses[l.key] === "blocked" && prev !== "blocked") {
          alerts.push([`${l.issueId} needs you`, l.title]);
        }
      }
      lastAgent.current = statuses;
      setAgentStates(statuses);
      if (cfgRef.current.notify !== false) for (const [t, b] of alerts) void notify(t, b);
      if (changed) await persist(s);
      else setState(s);
      void refreshUsage(live);
    } finally {
      busy.current = false;
    }
  }, [persist, refreshUsage]);

  useEffect(() => {
    if (wizard === "first-run") return;
    void (async () => {
      setState(await loadState());
      setEvents(await readEvents());
      void checkConnections(cfg);
      await Promise.all([refreshIssues(cfg), syncAll()]);
    })();
    const t = setInterval(() => void syncAll(), SYNC_MS);
    return () => clearInterval(t);
    // Start once orbis has at least one account; cfg changes trigger their own refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wizard === "first-run"]);

  useEffect(() => {
    if (view === "Stats") void refreshUsage(Object.values(state.launches));
  }, [view]);

  const source = view === "Backlog" ? backlog : issues;
  const projects = useMemo(
    () =>
      [...new Set(source.filter((i) => !accountFilter || i.account === accountFilter).map((i) => i.project ?? i.team))].sort(),
    [source, accountFilter],
  );

  const list = useMemo(() => {
    const q = filter.toLowerCase();
    return source.filter(
      (i) =>
        (!accountFilter || i.account === accountFilter) &&
        (!projectFilter || (i.project ?? i.team) === projectFilter) &&
        (!q || `${i.id} ${i.title} ${i.project ?? ""} ${i.team} ${i.labels.join(" ")}`.toLowerCase().includes(q)),
    );
  }, [source, accountFilter, projectFilter, filter]);

  /** List rows: top-level issues, and under an expanded one its open sub-issues. */
  const issueRows = useMemo<IssueRow[]>(() => {
    if (subsOnly) return list.filter((i) => i.parentId).map((issue) => ({ issue, depth: 0 }));
    const inList = new Set(list.map((i) => keyOf(i.account, i.id)));
    const mine = new Map<string, number>();
    for (const i of list) {
      if (i.parentId && inList.has(keyOf(i.account, i.parentId))) {
        const pk = keyOf(i.account, i.parentId);
        mine.set(pk, (mine.get(pk) ?? 0) + 1);
      }
    }
    const out: IssueRow[] = [];
    for (const i of list) {
      if (i.parentId && inList.has(keyOf(i.account, i.parentId))) continue;
      const k = keyOf(i.account, i.id);
      const exp = expanded[k];
      out.push({ issue: i, depth: 0, subs: mine.get(k), expansion: exp });
      if (exp && exp !== "loading") for (const c of exp.open) out.push({ issue: c, depth: 1 });
    }
    return out;
  }, [list, expanded, subsOnly]);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const r of issueRows) if (r.depth === 0) c[r.issue.statusType] = (c[r.issue.statusType] ?? 0) + 1;
    return c;
  }, [issueRows]);

  const sessions = useMemo(
    () =>
      Object.values(state.launches)
        .filter((l) => l.phase !== "cleaned" && (!accountFilter || l.account === accountFilter))
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt)),
    [state, accountFilter],
  );

  const rows = view === "Sessions" ? sessions.length : view === "Settings" ? accounts.length : issueRows.length;
  useEffect(() => {
    if (cursor >= rows) setCursor(Math.max(0, rows - 1));
  }, [rows, cursor]);

  const isList = view === "Issues" || view === "Backlog";
  const current: Issue | undefined = isList ? issueRows[cursor]?.issue : undefined;
  const currentLaunch: Launch | undefined =
    view === "Sessions" ? sessions[cursor] : current ? state.launches[keyOf(current.account, current.id)] : undefined;
  const currentIssue: Issue | undefined =
    current ?? (currentLaunch ? issues.find((i) => i.account === currentLaunch.account && i.id === currentLaunch.issueId) : undefined);
  const currentAccount = view === "Settings" ? accounts[cursor] : undefined;

  const doLaunch = useCallback(
    async (issue: Issue, background: boolean, repoOverride?: string) => {
      const acc = cfg.accounts[issue.account];
      if (!acc) return;
      const repo = repoOverride ?? repoFor(acc, issue.project, issue.team);
      if (!repo) {
        const repos = findRepos(acc.roots);
        if (!repos.length) return say(`No git repos under ${acc.roots.join(", ")}. Change the folders in 7 Settings (f).`, "error");
        setModal({ kind: "repo", issue, background, repos, index: 0 });
        return;
      }
      say(`Launching ${issue.id}…`);
      try {
        const s = await loadState();
        const l = await launchIssue({ state: s, issue, acc, repo, background });
        await persist(s);
        say(`Launched ${issue.id} in ${l.sessionLabel}${background ? " (background)" : ""}`, "ok");
        setIssues((xs) =>
          xs.map((x) => (x.id === issue.id && x.account === issue.account ? { ...x, statusType: "started", status: "In Progress" } : x)),
        );
      } catch (err) {
        say(`Launch ${issue.id} failed: ${(err as Error).message}`, "error");
      }
    },
    [cfg, persist],
  );

  const launchSelected = useCallback(
    async (background: boolean) => {
      const targets = marked.size
        ? issueRows.map((r) => r.issue).filter((i) => marked.has(keyOf(i.account, i.id)))
        : current ? [current] : [];
      setMarked(new Set());
      for (const t of targets) await doLaunch(t, targets.length > 1 ? true : background);
    },
    [marked, issueRows, current, doLaunch],
  );

  const updateCfg = async (next: Config) => {
    await saveConfig(next);
    setCfg(next);
  };

  const quit = () => {
    renderer.destroy();
    process.exit(0);
  };

  async function reconnect(account: string) {
    say(`Opening Linear to reconnect ${account}…`);
    try {
      await connectAccount(account);
      setConnected((x) => ({ ...x, [account]: true }));
      say(`${account} connected`, "ok");
      await refreshIssues(cfg);
    } catch (err) {
      say(`Reconnect ${account} failed: ${(err as Error).message}`, "error");
    }
  }

  async function removeAccount(account: string) {
    const { [account]: _gone, ...rest } = cfg.accounts;
    await forgetClient(account);
    await deleteCredentials(account).catch(() => {});
    const next: Config = { ...cfg, accounts: rest };
    await updateCfg(next);
    setIssues((xs) => xs.filter((i) => i.account !== account));
    setBacklog((xs) => xs.filter((i) => i.account !== account));
    if (accountFilter === account) setAccountFilter(null);
    say(`Removed ${account}`, "ok");
  }

  useKeyboard((key: Key) => {
    if (wizard) return;
    if (modal) return handleModalKey(key);
    if (filtering) {
      if (key.name === "escape") {
        setFiltering(false);
        setFilter("");
      } else if (key.name === "return") setFiltering(false);
      // Functional updates: keys typed fast arrive before React re-renders.
      else setFilter((f) => editText(f, key) ?? f);
      setCursor(0);
      return;
    }
    const n = Number(key.name);
    if (key.number && n >= 1 && n <= VIEWS.length) {
      setView(VIEWS[n - 1]!);
      setCursor(0);
      return;
    }
    if (view === "Settings" && handleSettingsKey(key)) return;
    if (view === "Stats") {
      if (key.name === "t") return setRange((r) => (r + 1) % RANGES.length);
      if (key.name === "g") return setByProject((b) => !b);
    }
    switch (key.name) {
      case "q":
        return quit();
      case "c":
        if (key.ctrl) return quit();
        if (key.shift && currentLaunch) return void forceCleanup(currentLaunch);
        if (currentLaunch) return void tryCleanup(currentLaunch);
        return;
      case "down":
      case "j":
        return setCursor((c) => Math.min(c + 1, Math.max(0, rows - 1)));
      case "up":
      case "k":
        return setCursor((c) => Math.max(0, c - 1));
      case "pagedown":
        return setCursor((c) => Math.min(c + 10, Math.max(0, rows - 1)));
      case "pageup":
        return setCursor((c) => Math.max(0, c - 10));
      case "tab": {
        const opts = [null, ...accounts];
        const i = opts.indexOf(accountFilter);
        setAccountFilter(opts[(i + (key.shift ? opts.length - 1 : 1)) % opts.length] ?? null);
        setProjectFilter(null);
        setCursor(0);
        return;
      }
      case "left":
      case "right": {
        const opts = [null, ...projects];
        const i = Math.max(0, opts.indexOf(projectFilter));
        setProjectFilter(opts[(i + (key.name === "right" ? 1 : opts.length - 1)) % opts.length] ?? null);
        setCursor(0);
        return;
      }
      case "/":
        setFiltering(true);
        return;
      case "i":
        return setDetails(!showDetails);
      case "space":
        if (current) void toggleExpand(current);
        return;
      case "f":
        if (key.shift && isList) {
          setSubsOnly((v) => !v);
          setCursor(0);
        }
        return;
      case "s":
        if (key.shift && currentLaunch) return void openShellSplit(currentLaunch);
        return;
      case "z":
        if (currentLaunch) return void togglePause(currentLaunch);
        return;
      case "x":
        if (current) {
          const k = keyOf(current.account, current.id);
          setMarked((m) => {
            const next = new Set(m);
            next.has(k) ? next.delete(k) : next.add(k);
            return next;
          });
          setCursor((c) => Math.min(c + 1, Math.max(0, rows - 1)));
        }
        return;
      case "return":
        if (view === "Sessions" && currentLaunch) return void rex.focusWindow(currentLaunch.sessionId, currentLaunch.windowId);
        if (isList) return void launchSelected(false);
        return;
      case "b":
        if (isList) return void launchSelected(true);
        return;
      case "o":
        if (key.shift) {
          const url = currentLaunch?.pr?.url;
          return url ? void run(["open", url]) : say("No PR yet");
        }
        if (currentIssue) return void run(["open", currentIssue.url]);
        if (currentLaunch) return void run(["open", currentLaunch.url]);
        return;
      case "n":
        if (!accounts.length) return;
        setModal({ kind: "new-title", account: accountFilter ?? accounts[0]!, value: "" });
        return;
      case "r":
        say("Refreshing…");
        void Promise.all([refreshIssues(cfg), syncAll()]).then(() => say("Refreshed", "ok"));
        return;
      case "?":
        setModal({ kind: "help" });
        return;
    }
  });

  /** Settings keys; returns true when it handled the key. */
  function handleSettingsKey(key: Key): boolean {
    const acc = currentAccount ? cfg.accounts[currentAccount] : undefined;
    switch (key.name) {
      case "a":
        setWizard("add");
        return true;
      case "n":
        if (key.shift) {
          const next: Config = { ...cfg, notify: cfg.notify === false };
          void updateCfg(next).then(() => say(`Notifications ${next.notify ? "on" : "off"}`, "ok"));
          return true;
        }
        return false;
      case "e":
        void run(["open", "-t", CONFIG_PATH]);
        return true;
      case "r":
        if (key.shift && currentAccount) {
          void reconnect(currentAccount);
          return true;
        }
        return false;
      case "x":
        if (currentAccount) setModal({ kind: "confirm-remove", account: currentAccount });
        return true;
      case "f":
        if (currentAccount && acc) setModal({ kind: "edit-roots", account: currentAccount, value: acc.roots.join(", ") });
        return true;
      case "g":
        if (currentAccount && acc)
          setModal({ kind: "pick-agent", account: currentAccount, index: Math.max(0, Object.keys(AGENTS).indexOf(acc.agent)) });
        return true;
      case "p":
        if (currentAccount && acc) {
          const preset = PR_PRESETS.findIndex((p) => p.text === acc.pr);
          setModal({
            kind: "edit-pr",
            account: currentAccount,
            index: preset >= 0 ? preset : PR_PRESETS.length,
            custom: preset >= 0 ? "" : acc.pr,
            editing: false,
          });
        }
        return true;
    }
    return false;
  }

  async function toggleExpand(issue: Issue) {
    const k = keyOf(issue.account, issue.id);
    if (expanded[k]) {
      setExpanded(({ [k]: _drop, ...rest }) => rest);
      return;
    }
    setExpanded((e) => ({ ...e, [k]: "loading" }));
    try {
      const kids = await issueChildren(issue.account, issue.id);
      const open = kids.filter((c) => c.statusType !== "completed" && c.statusType !== "canceled");
      if (!kids.length) {
        setExpanded(({ [k]: _drop, ...rest }) => rest);
        return say(`${issue.id} has no sub-issues`);
      }
      setExpanded((e) => ({ ...e, [k]: { open, done: kids.length - open.length } }));
    } catch (err) {
      setExpanded(({ [k]: _drop, ...rest }) => rest);
      say(`Could not load sub-issues: ${(err as Error).message}`, "error");
    }
  }

  async function openShellSplit(l: Launch) {
    if (!(await rex.windowExists(l.sessionId, l.windowId))) return say(`${l.issueId}: its tab is gone`, "error");
    await rex.splitShell(l.sessionId, l.agentBlock, l.worktree).catch((err) => say(`Split failed: ${(err as Error).message}`, "error"));
    await rex.focusWindow(l.sessionId, l.windowId);
    say(`Opened a shell in ${l.issueId}'s tab`, "ok");
  }

  async function togglePause(l: Launch) {
    const s = await loadState();
    const live = s.launches[l.key];
    if (!live) return;
    try {
      if (live.paused) {
        await rex.sendLine(live.sessionId, live.agentBlock, "Continue where you left off.");
        live.paused = false;
        say(`Resumed ${live.issueId}`, "ok");
      } else {
        // Esc interrupts the current turn in Claude Code and Codex; the session stays open.
        await rex.sendKey(live.sessionId, live.agentBlock, "escape");
        live.paused = true;
        say(`Paused ${live.issueId}. z resumes it.`, "ok");
      }
      await persist(s);
    } catch (err) {
      say(`${live.issueId}: ${(err as Error).message}`, "error");
    }
  }

  async function tryCleanup(l: Launch) {
    const s = await loadState();
    const live = s.launches[l.key];
    if (!live) return;
    await cleanupLaunch(live);
    await persist(s);
    if (live.phase === "cleaned") say(`Cleaned up ${live.issueId}`, "ok");
    else say(`${live.issueId}: ${live.note} (C to force)`, "error");
  }

  async function forceCleanup(l: Launch) {
    const s = await loadState();
    const live = s.launches[l.key];
    if (!live) return;
    await cleanupLaunch(live, true);
    await persist(s);
    say(`Force-cleaned ${live.issueId}`, "ok");
  }

  function setAccountField(account: string, patch: Partial<Config["accounts"][string]>) {
    const next: Config = { ...cfg, accounts: { ...cfg.accounts, [account]: { ...cfg.accounts[account]!, ...patch } } };
    void updateCfg(next).then(() => say(`Saved ${account}`, "ok"));
  }

  /** Edit the text field of the open modal, if it has one. */
  function typeIntoModal(key: Key) {
    setModal((m) => {
      if (!m) return m;
      if (m.kind === "edit-roots" || m.kind === "new-title") return { ...m, value: editText(m.value, key) ?? m.value };
      if (m.kind === "edit-pr" && m.editing) return { ...m, custom: editText(m.custom, key) ?? m.custom };
      return m;
    });
  }

  usePaste((event) => {
    if (wizard) return;
    const text = new TextDecoder().decode(event.bytes).replace(/[\r\n]+/g, " ");
    const key: Key = { name: "", sequence: text, ctrl: false, meta: false, shift: false };
    if (filtering) setFilter((f) => editText(f, key) ?? f);
    else if (modal) typeIntoModal(key);
  });

  function handleModalKey(key: Key) {
    if (!modal) return;
    if (modal.kind === "edit-pr" && modal.editing && key.name === "escape") return setModal({ ...modal, editing: false });
    if (key.name === "escape") return setModal(null);
    const down = key.name === "down" || (key.name === "j" && !("value" in modal));
    const up = key.name === "up" || (key.name === "k" && !("value" in modal));
    switch (modal.kind) {
      case "help":
        return setModal(null);
      case "confirm-remove":
        setModal(null);
        if (key.name === "y") void removeAccount(modal.account);
        return;
      case "repo":
        if (down) return setModal({ ...modal, index: Math.min(modal.index + 1, modal.repos.length - 1) });
        if (up) return setModal({ ...modal, index: Math.max(0, modal.index - 1) });
        if (key.name === "return") {
          const repo = modal.repos[modal.index]!;
          const acc = cfg.accounts[modal.issue.account]!;
          const repos = { ...acc.repos, [modal.issue.project ?? modal.issue.team]: repo.replace(process.env.HOME ?? "", "~") };
          const next: Config = { ...cfg, accounts: { ...cfg.accounts, [modal.issue.account]: { ...acc, repos } } };
          void updateCfg(next);
          const { issue, background } = modal;
          setModal(null);
          void doLaunch(issue, background, repo);
        }
        return;
      case "pick-agent": {
        const names = Object.keys(AGENTS);
        if (down) return setModal({ ...modal, index: Math.min(modal.index + 1, names.length - 1) });
        if (up) return setModal({ ...modal, index: Math.max(0, modal.index - 1) });
        if (key.name === "return") {
          setAccountField(modal.account, { agent: names[modal.index]! });
          setModal(null);
        }
        return;
      }
      case "edit-roots": {
        if (key.name === "return") {
          const roots = modal.value.split(",").map((s) => s.trim()).filter(Boolean);
          if (!roots.length) return;
          setAccountField(modal.account, { roots });
          return setModal(null);
        }
        typeIntoModal(key);
        return;
      }
      case "edit-pr": {
        if (modal.editing) {
          if (key.name === "return" && modal.custom.trim()) {
            setAccountField(modal.account, { pr: modal.custom.trim() });
            return setModal(null);
          }
          typeIntoModal(key);
          return;
        }
        if (down) return setModal({ ...modal, index: Math.min(modal.index + 1, PR_PRESETS.length) });
        if (up) return setModal({ ...modal, index: Math.max(0, modal.index - 1) });
        if (key.name === "return") {
          if (modal.index === PR_PRESETS.length) return setModal({ ...modal, editing: true });
          setAccountField(modal.account, { pr: PR_PRESETS[modal.index]!.text });
          setModal(null);
        }
        return;
      }
      case "new-title": {
        if (key.name === "tab") {
          const i = accounts.indexOf(modal.account);
          return setModal({ ...modal, account: accounts[(i + 1) % accounts.length]! });
        }
        if (key.name === "return") {
          if (!modal.value.trim()) return;
          const { account, value } = modal;
          say("Loading teams…");
          void listTeams(account)
            .then((teams) => setModal({ kind: "new-team", account, title: value.trim(), teams, index: 0, start: false }))
            .catch((err) => say(`Could not load teams: ${(err as Error).message}`, "error"));
          return;
        }
        typeIntoModal(key);
        return;
      }
      case "new-team":
        if (down) return setModal({ ...modal, index: Math.min(modal.index + 1, modal.teams.length - 1) });
        if (up) return setModal({ ...modal, index: Math.max(0, modal.index - 1) });
        if (key.name === "s") return setModal({ ...modal, start: !modal.start });
        if (key.name === "return") {
          const team = modal.teams[modal.index]!;
          const { account, title, start } = modal;
          setModal(null);
          say(`Creating issue in ${team.name}…`);
          void createIssue(account, team.id, title)
            .then(async (id) => {
              await logEvent("issue_created", keyOf(account, id), title);
              setEvents(await readEvents());
              say(`Created ${id}`, "ok");
              await refreshIssues(cfg);
              if (start) {
                const all = await loadIssues(cfg);
                const issue = all.active.find((i) => i.account === account && i.id === id);
                if (issue) await doLaunch(issue, false);
              }
            })
            .catch((err) => say(`Create failed: ${(err as Error).message}`, "error"));
        }
        return;
    }
  }

  if (wizard) {
    return (
      <Onboarding
        cfg={cfg}
        firstRun={wizard === "first-run"}
        width={width}
        height={height}
        onCancel={() => (wizard === "first-run" ? quit() : setWizard(null))}
        onDone={(next, account) => {
          setCfg(next);
          setWizard(null);
          setConnected((x) => ({ ...x, [account]: true }));
          say(`${account} connected`, "ok");
          void refreshIssues(next);
        }}
      />
    );
  }

  const working = Object.values(agentStates).filter((s) => s === "working").length;
  const needsYou = Object.values(agentStates).filter((s) => s === "blocked").length;
  const withPr = sessions.filter((l) => l.phase === "pr").length;

  const status = [
    ...(needsYou ? [{ text: `● ${needsYou} needs you`, fg: C.red }] : []),
    ...(withPr ? [{ text: `● ${withPr} PR`, fg: C.blue }] : []),
    { text: `● ${working} working`, fg: working ? C.yellow : C.dim },
  ];
  const statusLen = status.reduce((n, x) => n + x.text.length + 2, 0) + 2;
  const tabsLen = (size: number) => 7 + VIEWS.reduce((n, v, i) => n + 4 + (v === view ? v.length + 1 : tabLabel(v, size).length), 0);
  const tabSize = [99, 3, 0].find((sz) => tabsLen(sz) + statusLen <= width - 2) ?? 0;

  const paneW = showDetails && (isList || view === "Sessions") ? Math.min(64, Math.max(36, Math.floor(width * 0.34))) : 0;
  const listW = width - 2 - (paneW ? paneW + 1 : 0);
  const bodyH = Math.max(5, height - 7);
  const groupRows = isList ? Object.keys(counts).length : 0;
  const visible = Math.max(3, bodyH - groupRows);
  const top = Math.max(0, Math.min(cursor - Math.floor(visible / 2), rows - visible));

  const hints: Array<[string, string]> =
    view === "Settings"
      ? [["a", "add workspace"], ["R", "reconnect"], ["x", "remove"], ["g", "agent"], ["f", "folders"], ["p", "PR"], ["N", "notifications"], ["e", "edit file"]]
      : view === "Sessions"
        ? [["enter", "go to tab"], ["S", "split"], ["z", "pause"], ["O", "PR"], ["c", "clean up"], ["i", "details"], ["?", "help"]]
        : view === "Stats"
          ? [["t", "range"], ["g", "issue / project"], ["?", "help"]]
          : view === "Today" || view === "Log"
            ? [["?", "help"], ["q", "quit"]]
            : [["enter", "launch"], ["b", "background"], ["x", "mark"], ["space", "sub-issues"], ["/", "filter"], ["tab", "account"], ["← →", "project"], ["F", "subs only"], ["i", "details"], ["n", "new"], ["?", "help"]];

  return (
    <box flexDirection="column" width={width} height={height} backgroundColor={C.bg}>
      <box flexDirection="row" justifyContent="space-between" paddingLeft={1} paddingRight={1} backgroundColor={C.panel}>
        <text wrapMode="none">
          <strong fg={C.accent}>{"orbis  "}</strong>
          {VIEWS.map((v, i) =>
            v === view ? (
              <span key={v} bg={C.accentBg} fg={C.bright}>
                <strong>{` ${i + 1} ${v} `}</strong>
              </span>
            ) : (
              <span key={v} fg={C.dim}>{` ${i + 1}${tabLabel(v, tabSize)} `}</span>
            ),
          )}
        </text>
        <text wrapMode="none">
          {loading && <span fg={C.accent}>{`${SPINNER[tick % SPINNER.length]} `}</span>}
          {status.map((x) => (
            <span key={x.text} fg={x.fg}>{`${x.text}  `}</span>
          ))}
        </text>
      </box>

      <box paddingLeft={1} paddingRight={1}>
        <text wrapMode="none" truncate>
          {[null, ...accounts].map((a) => (
            <span key={a ?? "all"} fg={a === accountFilter ? C.bright : C.dim}>
              {a === accountFilter ? <strong>{a ?? "All"}</strong> : (a ?? "All")}
              <span fg={connected[a ?? ""] === false ? C.red : C.dim}>{a && connected[a] === false ? " !" : ""}</span>
              {"   "}
            </span>
          ))}
          {isList && (
            <span fg={projectFilter ? C.bright : C.dim}>{`│  ‹ ${projectFilter ?? "all projects"} ›   `}</span>
          )}
          {isList && subsOnly && <span fg={C.yellow}>{"sub-issues only   "}</span>}
          {filtering || filter ? <span fg={C.yellow}>{`/${filter}${filtering ? "▏" : ""}`}</span> : null}
        </text>
      </box>

      <box flexDirection="row" flexGrow={1} paddingLeft={1} paddingRight={1} marginTop={1}>
        <box flexDirection="column" width={listW} height={bodyH}>
          {isList && !issueRows.length && (
            <text fg={C.dim} wrapMode="word">
              {loading && !loaded
                ? "Loading issues from Linear…"
                : filter || projectFilter || subsOnly
                  ? "No issues match the filter."
                  : view === "Backlog"
                    ? "Backlog is empty."
                    : "No open issues assigned to you. Press n to create one."}
            </text>
          )}
          {isList && issueRows.length > 0 && (
            <IssueList
              rows={issueRows.slice(top, top + visible)}
              counts={counts}
              offset={top}
              cursor={cursor}
              marked={marked}
              launches={state.launches}
              agentStates={agentStates}
              width={listW}
              showAccount={accounts.length > 1 && !accountFilter && listW < 120}
            />
          )}
          {view === "Sessions" && !sessions.length && (
            <text fg={C.dim} wrapMode="word">
              No active sessions. Pick an issue in 1 Issues and press enter.
            </text>
          )}
          {view === "Sessions" && sessions.length > 0 && (
            <SessionList
              launches={sessions.slice(top, top + visible)}
              offset={top}
              cursor={cursor}
              agentStates={agentStates}
              usage={usage}
              width={listW}
            />
          )}
          {view === "Today" && <TodayView events={events} launches={state.launches} height={bodyH} />}
          {view === "Log" && <LogView events={events.slice(-bodyH).reverse()} launches={state.launches} />}
          {view === "Stats" && (
            <StatsView events={events} launches={state.launches} usage={usage} range={range} byProject={byProject} width={listW} height={bodyH} />
          )}
          {view === "Settings" && <SettingsView cfg={cfg} cursor={cursor} connected={connected} />}
        </box>
        {paneW > 0 && (
          <box width={paneW} marginLeft={1} border={["left"]} borderColor={C.line} paddingLeft={2} height={bodyH}>
            <DetailPane
              issue={currentIssue}
              launch={currentLaunch}
              agent={currentLaunch ? agentStates[currentLaunch.key] : undefined}
              usage={currentLaunch ? usage[currentLaunch.key] : undefined}
              height={bodyH}
              width={paneW - 3}
            />
          </box>
        )}
      </box>

      {modal && <ModalView modal={modal} accounts={accounts} installed={installed} />}

      <box flexDirection="column" paddingLeft={1} paddingRight={1} backgroundColor={C.panel}>
        <Hint keys={fitHints(hints, width - 2)} />
        <text wrapMode="none" truncate fg={flash?.kind === "error" ? C.red : flash?.kind === "ok" ? C.green : C.muted}>
          {flash?.text ?? (isList || view === "Sessions" || view === "Settings" ? `${rows} ${view === "Sessions" ? "sessions" : view === "Settings" ? "workspaces" : "issues"}${marked.size ? ` · ${marked.size} marked` : ""}` : " ")}
        </text>
      </box>
    </box>
  );
}
