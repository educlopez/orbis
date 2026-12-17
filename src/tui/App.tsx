import { useKeyboard, usePaste, useRenderer, useTerminalDimensions } from "@opentui/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AGENTS, installedAgents } from "../agents.ts";
import { basename } from "node:path";
import { CONFIG_PATH, isGithub, PR_PRESETS, repoFor, saveConfig, type Config } from "../config.ts";
import { runDoctor } from "../doctor.ts";
import { ghAuthOk } from "../github/issues.ts";
import { cloneRepo, cloneTarget, newPicker, pickerKey, type Picker } from "../github/repos.ts";
import { parentTitles, rankIssues, scoreIssue, haystack, STATUS_FILTERS, uniqueIssues, type StatusFilter } from "../search.ts";
import { startupUpdate, updateMessage } from "../update.ts";
import { startDevServer, waitForPort } from "../dev.ts";
import { listBatches, markDraft, openDrafts, startIntake, type Batch } from "../inbox.ts";
import { findOrphans, listJobs, removeEmptyTree, type Job, type Orphan } from "../jobs.ts";
import { cleanupLaunch, launchIssue, localTask, resumeLaunch, syncLaunch } from "../launch.ts";
import { DEMO } from "../demo.ts";
import { connectAccount, forgetClient, issueChildren, issueDetail, whoami, type Issue } from "../linear/issues.ts";
import { markRead, unreadUpdates, type Update } from "../linear/updates.ts";
import { canRemoveWorktree, mainWorktree, removeWorktree } from "../git.ts";
import { notify } from "../notify.ts";
import { deleteCredentials, hasCredentials } from "../linear/oauth.ts";
import * as rex from "../rex.ts";
import { expandHome, run } from "../sh.ts";
import { keyOf, loadState, logEvent, readEvents, saveState, type Launch, type OrbisEvent, type State } from "../state.ts";
import { launchUsage, type Usage } from "../usage.ts";
import { launchReport, type Report } from "../report.ts";
import { prDiff, splitDiff } from "../gh.ts";
import { createIssue, fillPicker, findClone, findRepos, listTeams, loadIssues, searchRemote } from "./data.ts";
import { Hint, Onboarding } from "./Onboarding.tsx";
import { C, editText, fitHints, SPINNER, tabLabel, type Key } from "./theme.ts";
import {
  DetailPane,
  InboxDetail,
  InboxView,
  IssueList,
  JobsView,
  LogView,
  ModalView,
  RANGES,
  SessionList,
  SettingsView,
  StatsView,
  TodayView,
  type AgentStates,
  type InboxRow,
  type JobsRow,
  type Modal,
} from "./views.tsx";

const VIEWS = ["Issues", "Backlog", "Sessions", "Today", "Log", "Stats", "Settings", "Inbox", "Jobs"] as const;
type View = (typeof VIEWS)[number];

/** Poll PRs and agent status this often. */
const SYNC_MS = DEMO ? 1_000 : 20_000;
/** Poll Linear notifications this often. */
const UPDATES_MS = 120_000;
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
  const [reports, setReports] = useState<Record<string, Report | null>>({});
  const [events, setEvents] = useState<OrbisEvent[]>([]);
  const [connected, setConnected] = useState<Record<string, boolean | undefined>>({});
  const [details, setDetails] = useState<boolean | null>(null);
  const [range, setRange] = useState(0);
  const [byProject, setByProject] = useState(false);
  const [tick, setTick] = useState(0);
  const [expanded, setExpanded] = useState<Record<string, Expansion>>({});
  const [subsOnly, setSubsOnly] = useState(false);
  const [updates, setUpdates] = useState<Update[]>([]);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [orphans, setOrphans] = useState<Orphan[]>([]);
  const [scanning, setScanning] = useState(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(null);
  const [remote, setRemote] = useState<{ query: string; issues: Issue[]; loading: boolean }>({ query: "", issues: [], loading: false });
  const [pendingFocus, setPendingFocus] = useState<string | null>(null);
  const [updateNote, setUpdateNote] = useState<string | null>(null);
  const seenUpdates = useRef<Set<string> | null>(null);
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
    const gh = Object.values(c.accounts).some(isGithub) ? await ghAuthOk() : false;
    for (const a of Object.keys(c.accounts)) out[a] = isGithub(c.accounts[a]) ? gh : await hasCredentials(a).catch(() => false);
    setConnected(out);
    // Accounts from older configs lack the workspace name: fill it in once.
    const missing = Object.keys(c.accounts).filter((a) => out[a] && !isGithub(c.accounts[a]) && !c.accounts[a]!.workspace);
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
    const rep: Record<string, Report | null> = {};
    for (const l of launches) {
      out[l.key] = await launchUsage(l).catch(() => null);
      rep[l.key] = await launchReport(l).catch(() => null);
    }
    setUsage((u) => ({ ...u, ...out }));
    setReports((r) => ({ ...r, ...rep }));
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
        const checksBefore = l.pr?.checks;
        const lostBefore = !!l.lost;
        if (await syncLaunch(l, cfgRef.current.accounts[l.account]).catch(() => false)) changed = true;
        const after = l.phase as Launch["phase"];
        if (l.pr?.checks === "fail" && checksBefore && checksBefore !== "fail") alerts.push([`PR #${l.pr.number} checks failing`, `${l.issueId} ${l.title}`]);
        if (l.lost && !lostBefore && after !== "cleaned") alerts.push([`${l.issueId}: tab lost`, "Open orbis, 3 Sessions, enter reopens it"]);
        if (before !== after) {
          if (after === "pr") alerts.push([`PR #${l.pr?.number} opened`, `${l.issueId} ${l.title}`]);
          if (after === "cleaned" && l.pr?.state === "MERGED") alerts.push([`${l.issueId} merged`, "Worktree, branch and tab cleaned up"]);
          if (after === "blocked") alerts.push([`${l.issueId} merged, cleanup blocked`, l.note ?? ""]);
        }
        if (after === "cleaned") continue;
        live.push(l);
        statuses[l.key] = l.lost ? null : await rex.agentStatus(l.sessionId, l.agentBlock).catch(() => null);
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
      setBatches(await listBatches().catch(() => []));
    } finally {
      busy.current = false;
    }
  }, [persist, refreshUsage]);

  const refreshUpdates = useCallback(async (c: Config) => {
    setCheckingUpdates(true);
    const all: Update[] = [];
    for (const a of Object.keys(c.accounts)) {
      if (!isGithub(c.accounts[a])) all.push(...(await unreadUpdates(a).catch(() => [])));
    }
    all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    setUpdates(all);
    setCheckingUpdates(false);
    const ids = new Set(all.map((u) => `${u.account}:${u.id}`));
    if (seenUpdates.current && cfgRef.current.notify !== false) {
      const fresh = all.filter((u) => !seenUpdates.current!.has(`${u.account}:${u.id}`));
      for (const u of fresh.slice(0, 3)) void notify(u.title, u.subtitle);
      if (fresh.length > 3) void notify(`${fresh.length - 3} more Linear updates`, "Open orbis, 8 Inbox");
    }
    seenUpdates.current = new Set([...(seenUpdates.current ?? []), ...ids]);
  }, []);

  const refreshJobs = useCallback(async (c: Config, launches: Record<string, Launch>) => {
    setScanning(true);
    const roots = Object.values(c.accounts).flatMap((a) => a.roots);
    const owned = new Set(Object.values(launches).filter((l) => l.phase !== "cleaned").map((l) => l.worktree));
    const [j, o] = await Promise.all([listJobs().catch(() => []), findOrphans(roots, owned).catch(() => [])]);
    setJobs(j);
    setOrphans(o);
    setScanning(false);
  }, []);

  useEffect(() => {
    if (wizard === "first-run") return;
    void refreshUpdates(cfgRef.current);
    const t = setInterval(() => void refreshUpdates(cfgRef.current), UPDATES_MS);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wizard === "first-run"]);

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

  // Like Claude Code: check for a new release on start, in the background, never blocking.
  useEffect(() => {
    void startupUpdate(cfgRef.current, (s) => setUpdateNote(updateMessage(s))).catch(() => {});
  }, []);

  useEffect(() => {
    if (view === "Stats") void refreshUsage(Object.values(state.launches));
    if (view === "Jobs") void refreshJobs(cfg, state.launches);
    if (view === "Inbox") void listBatches().then(setBatches);
  }, [view]);

  // A status chip looks at every loaded issue, so "backlog" works from 1 Issues too.
  const source = useMemo(
    () => (statusFilter ? [...issues, ...backlog].filter((i) => i.statusType === statusFilter) : view === "Backlog" ? backlog : issues),
    [statusFilter, view, issues, backlog],
  );
  /** Every issue orbis knows about: both lists and the sub-issues loaded by expanding. */
  const pool = useMemo(() => {
    const kids = Object.values(expanded).flatMap((e) => (e === "loading" ? [] : e.open));
    return uniqueIssues([...issues, ...backlog, ...kids]);
  }, [issues, backlog, expanded]);
  const parents = useMemo(() => parentTitles(pool), [pool]);
  const projects = useMemo(
    () =>
      [...new Set(source.filter((i) => !accountFilter || i.account === accountFilter).map((i) => i.project ?? i.team))].sort(),
    [source, accountFilter],
  );

  const list = useMemo(
    () =>
      source.filter(
        (i) =>
          (!accountFilter || i.account === accountFilter) &&
          (!projectFilter || (i.project ?? i.team) === projectFilter) &&
          (!filter.trim() || scoreIssue(filter, haystack(i, i.parentId ? parents.get(`${i.account}:${i.parentId}`) : undefined)) > 0),
      ),
    [source, accountFilter, projectFilter, filter, parents],
  );

  /** List rows: top-level issues, and under an expanded one its open sub-issues. */
  const issueRows = useMemo<IssueRow[]>(() => {
    if (subsOnly) return list.filter((i) => i.parentId).map((issue) => ({ issue, depth: 0 }));
    // While filtering by text, show every match on its own row: a sub-issue must not hide under its parent.
    if (filter.trim()) return list.map((issue) => ({ issue, depth: 0 }));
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
  }, [list, expanded, subsOnly, filter]);

  useEffect(() => {
    if (!pendingFocus) return;
    const at = issueRows.findIndex((r) => keyOf(r.issue.account, r.issue.id) === pendingFocus);
    if (at >= 0) {
      setCursor(at);
      setPendingFocus(null);
    }
  }, [issueRows, pendingFocus]);

  /** Search palette results: loaded issues ranked, then server-side matches orbis had not loaded. */
  const searchQuery = modal?.kind === "search" ? modal.value : "";
  const searchResults = useMemo(() => {
    if (!searchQuery.trim()) return [];
    const local = rankIssues(searchQuery, pool, parents);
    const known = new Set(pool.map((i) => keyOf(i.account, i.id)));
    const extra = remote.query === searchQuery ? remote.issues.filter((i) => !known.has(keyOf(i.account, i.id))) : [];
    const ranked = rankIssues(searchQuery, extra, parents);
    const rest = extra.filter((i) => !ranked.includes(i));
    return [...local, ...uniqueIssues([...ranked, ...rest]).map((i) => ({ ...i, remote: true }))];
  }, [searchQuery, pool, parents, remote]);

  // Server-side search, 300 ms after the last key.
  useEffect(() => {
    const q = searchQuery.trim();
    if (q.length < 2) return setRemote((r) => ({ ...r, loading: false }));
    setRemote((r) => ({ ...r, loading: true }));
    const t = setTimeout(() => {
      void searchRemote(cfgRef.current, q).then((found) =>
        setRemote({ query: searchQuery, issues: found, loading: false }),
      );
    }, 300);
    return () => clearTimeout(t);
  }, [searchQuery]);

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

  const inboxRows = useMemo<InboxRow[]>(() => {
    const out: InboxRow[] = updates.filter((u) => !accountFilter || u.account === accountFilter).map((u) => ({ kind: "update" as const, u }));
    const recent = Date.now() - 14 * 86_400_000;
    for (const b of batches) {
      if (accountFilter && b.account !== accountFilter) continue;
      const open = openDrafts(b);
      if (!b.pending && !open && Date.parse(b.startedAt) < recent) continue;
      out.push({ kind: "batch", b });
      if (open) b.drafts.forEach((_, index) => out.push({ kind: "draft", b, index }));
    }
    return out;
  }, [updates, batches, accountFilter]);

  const jobsRows = useMemo<JobsRow[]>(
    () => [...orphans.map((o) => ({ kind: "orphan" as const, o })), ...jobs.map((j) => ({ kind: "job" as const, j }))],
    [orphans, jobs],
  );

  const rows =
    view === "Sessions" ? sessions.length
    : view === "Settings" ? accounts.length
    : view === "Inbox" ? inboxRows.length
    : view === "Jobs" ? jobsRows.length
    : issueRows.length;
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
  const currentInbox = view === "Inbox" ? inboxRows[cursor] : undefined;
  const currentJob = view === "Jobs" ? jobsRows[cursor] : undefined;

  const doLaunch = useCallback(
    async (issue: Issue, background: boolean, repoOverride?: string, goal = false, agent?: string) => {
      const acc = cfg.accounts[issue.account];
      if (!acc) return;
      // A GitHub issue's own owner/repo mapping wins over a repo-name one from older configs.
      const own = issue.repo ? acc.repos[issue.repo] : undefined;
      const mapped = own ? expandHome(own) : undefined;
      let repo = repoOverride ?? mapped ?? repoFor(acc, issue.project, issue.team);
      if (!repo && issue.provider === "github" && issue.repo) {
        // A GitHub issue names its repo: find the clone by its origin remote, whatever its folder is called.
        const clone = await findClone(acc.roots, issue.repo);
        if (clone) {
          repo = clone;
          await rememberRepo(issue, clone);
        } else {
          const root = acc.roots[0];
          if (root) {
            const target = cloneTarget(expandHome(root), issue.repo);
            setModal({ kind: "clone", issue, background, goal, agent, target, repos: findRepos(acc.roots) });
            return;
          }
        }
      }
      if (!repo) {
        const repos = findRepos(acc.roots);
        if (!repos.length) return say(`No git repos under ${acc.roots.join(", ")}. Change the folders in 7 Settings (f).`, "error");
        const same = repos.findIndex((r) => basename(r) === issue.project);
        setModal({ kind: "repo", issue, background, repos, index: Math.max(0, same), goal, agent });
        return;
      }
      say(`Launching ${issue.id}${goal ? " with a goal" : ""}${agent ? ` with ${AGENTS[agent]?.label ?? agent}` : ""}…`);
      try {
        const s = await loadState();
        const l = await launchIssue({ state: s, issue, acc, repo, background, goal, agent });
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
    async (background: boolean, goal = false, agent?: string) => {
      const targets = marked.size
        ? issueRows.map((r) => r.issue).filter((i) => marked.has(keyOf(i.account, i.id)))
        : current ? [current] : [];
      setMarked(new Set());
      for (const t of targets) await doLaunch(t, targets.length > 1 ? true : background, undefined, goal, agent);
    },
    [marked, issueRows, current, doLaunch],
  );

  const updateCfg = async (next: Config) => {
    await saveConfig(next);
    setCfg(next);
  };

  /** Save the repo picked or found for an issue: GitHub by owner/repo, Linear by project (or team). */
  async function rememberRepo(issue: Issue, repo: string) {
    const acc = cfg.accounts[issue.account]!;
    const key = issue.provider === "github" && issue.repo ? issue.repo : (issue.project ?? issue.team);
    const repos = { ...acc.repos, [key]: repo.replace(process.env.HOME ?? "", "~") };
    await updateCfg({ ...cfg, accounts: { ...cfg.accounts, [issue.account]: { ...acc, repos } } });
  }

  const quit = () => {
    renderer.destroy();
    process.exit(0);
  };

  async function reconnect(account: string) {
    if (isGithub(cfg.accounts[account])) {
      const okGh = await ghAuthOk();
      setConnected((x) => ({ ...x, [account]: okGh }));
      return say(okGh ? `${account}: gh is logged in` : `${account}: gh is not logged in. Run gh auth login in a shell, then R again.`, okGh ? "ok" : "error");
    }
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
      if (key.ctrl && key.name === "k") {
        setFiltering(false);
        return openSearch();
      }
      if (key.name === "escape") {
        setFiltering(false);
        setFilter("");
      } else if (key.name === "return") setFiltering(false);
      // Functional updates: keys typed fast arrive before React re-renders.
      else setFilter((f) => editText(f, key) ?? f);
      setCursor(0);
      return;
    }
    if (key.ctrl && key.name === "k") return openSearch();
    const n = Number(key.name);
    if (key.number && n >= 1 && n <= VIEWS.length) {
      setView(VIEWS[n - 1]!);
      setCursor(0);
      return;
    }
    if (view === "Settings" && handleSettingsKey(key)) return;
    if (view === "Inbox" && handleInboxKey(key)) return;
    if (view === "Jobs" && key.name === "d" && currentJob?.kind === "orphan") return setModal({ kind: "confirm-orphan", orphan: currentJob.o });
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
        if (!key.shift && isList) {
          const at = STATUS_FILTERS.findIndex((f) => f.key === statusFilter);
          setStatusFilter(STATUS_FILTERS[(at + 1) % STATUS_FILTERS.length]!.key);
          setCursor(0);
        }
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
        if (view === "Sessions" && currentLaunch) {
          if (currentLaunch.lost) return void reopen(currentLaunch);
          return void rex.focusWindow(currentLaunch.sessionId, currentLaunch.windowId);
        }
        if (isList) return void launchSelected(false);
        return;
      case "g":
        if (key.shift && isList) return void launchSelected(false, true);
        return;
      case "a":
        if (key.shift && isList && (current || marked.size)) {
          const acc = current ? cfg.accounts[current.account] : undefined;
          const count = marked.size || 1;
          return setModal({ kind: "launch-agent", count, index: Math.max(0, Object.keys(AGENTS).indexOf(acc?.agent ?? "claude")), workspaceAgent: acc?.agent });
        }
        return;
      case "l":
        if (key.shift && accounts.length) {
          setModal({ kind: "local-title", account: accountFilter ?? accounts[0]!, value: "", goal: false });
        }
        return;
      case "h":
        if (key.shift && currentLaunch) {
          return setModal({ kind: "handoff", launch: currentLaunch, index: Math.max(0, Object.keys(AGENTS).indexOf(currentLaunch.agent)) });
        }
        return;
      case "d":
        if (key.shift && currentLaunch) return void devServer(currentLaunch);
        return;
      case "v": {
        const l = currentLaunch;
        if (!l?.pr) return say("No PR yet");
        const title = `PR #${l.pr.number} · ${l.issueId} ${l.title}`;
        setModal({ kind: "diff", title, files: null, scroll: 0 });
        void prDiff(l.repo, l.pr.number).then((d) => {
          if (d === null) {
            setModal(null);
            return say(`Could not read the diff of PR #${l.pr!.number}`, "error");
          }
          setModal((m) => (m?.kind === "diff" && m.title === title ? { ...m, files: splitDiff(d) } : m));
        });
        return;
      }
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
        void Promise.all([
          refreshIssues(cfg),
          syncAll(),
          refreshUpdates(cfg),
          ...(view === "Jobs" ? [refreshJobs(cfg, state.launches)] : []),
        ]).then(() => say("Refreshed", "ok"));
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
      case "d":
        openDoctor();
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
      case "w":
        if (currentAccount && acc) {
          if (!isGithub(acc)) {
            say("w picks GitHub repos: this workspace is Linear", "error");
            return true;
          }
          const account = currentAccount;
          setModal({ kind: "watch", account, picker: newPicker(acc.watch) });
          fillPicker(acc.roots, (fn) => setModal((m) => (m?.kind === "watch" && m.account === account ? { ...m, picker: fn(m.picker) } : m)));
        }
        return true;
      case "g":
        if (currentAccount && acc)
          setModal({ kind: "pick-agent", account: currentAccount, index: Math.max(0, Object.keys(AGENTS).indexOf(acc.agent)) });
        return true;
      case "l":
        if (currentAccount && acc) {
          const value = Object.entries(acc.env ?? {}).map(([k, v]) => `${k}=${v}`).join(" ");
          setModal({ kind: "edit-text", account: currentAccount, field: "env", value });
        }
        return true;
      case "b":
        if (currentAccount && acc) setModal({ kind: "edit-text", account: currentAccount, field: "preamble", value: acc.preamble ?? "" });
        return true;
      case "m":
        if (currentAccount && acc) setModal({ kind: "edit-text", account: currentAccount, field: "on_merge", value: acc.on_merge ?? "" });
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

  /** Inbox keys; returns true when it handled the key. */
  function handleInboxKey(key: Key): boolean {
    const row = currentInbox;
    switch (key.name) {
      case "a":
        if (!accounts.length) return true;
        setModal({ kind: "source", account: accountFilter ?? accounts[0]!, value: "" });
        return true;
      case "return":
        if (!row) return true;
        if (row.kind === "update") void run(["open", row.u.url]);
        else if (row.kind === "batch") {
          if (row.b.tab) void rex.focusWindow(row.b.tab.sessionId, row.b.tab.windowId);
          else say("The intake tab is in the orbis-inbox session");
        } else void createFromDraft(row.b, row.index);
        return true;
      case "m":
        if (row?.kind === "update") {
          const u = row.u;
          setUpdates((xs) => xs.filter((x) => !(x.account === u.account && x.id === u.id)));
          void markRead(u.account, u.id).catch((err) => say(`Mark read failed: ${(err as Error).message}`, "error"));
        }
        return true;
      case "d":
        if (row?.kind === "draft") {
          void markDraft(row.b, row.index, { dropped: true }).then(async () => setBatches(await listBatches()));
        }
        return true;
      case "l":
        if (key.shift && row?.kind === "update" && row.u.issueId) {
          const u = row.u;
          const known = issues.find((i) => i.account === u.account && i.id === u.issueId);
          if (known) void doLaunch(known, false);
          else void issueDetail(u.account, u.issueId!).then((i) => doLaunch(i, false)).catch((err) => say((err as Error).message, "error"));
          return true;
        }
        return false;
    }
    return false;
  }

  async function createFromDraft(batch: Batch, index: number) {
    const d = batch.drafts[index]!;
    if (d.created || d.dropped) return say(d.created ? `Already created as ${d.created}` : "Dropped");
    say("Loading teams…");
    try {
      const teams = await listTeams(batch.account);
      const want = (d.team ?? "").toLowerCase();
      const hit = teams.findIndex((t) => t.key?.toLowerCase() === want || t.name.toLowerCase() === want);
      setModal({
        kind: "new-team",
        account: batch.account,
        title: d.title,
        description: d.description,
        teams,
        index: Math.max(0, hit),
        start: false,
        draft: { batch, index },
      });
      say(" ");
    } catch (err) {
      say(`Could not load teams: ${(err as Error).message}`, "error");
    }
  }

  async function reopen(l: Launch, agent?: string) {
    const acc = cfg.accounts[l.account];
    if (!acc) return say(`No settings for ${l.account}`, "error");
    say(agent && agent !== l.agent ? `Handing ${l.issueId} to ${AGENTS[agent]?.label ?? agent}…` : `Reopening ${l.issueId}…`);
    try {
      const s = await loadState();
      const live = s.launches[l.key];
      if (!live) return;
      const issue = issues.find((i) => i.account === l.account && i.id === l.issueId);
      await resumeLaunch({ state: s, launch: live, acc, agent, issue });
      await persist(s);
      say(agent && agent !== l.agent ? `${l.issueId} handed to ${AGENTS[agent]?.label ?? agent}` : `Reopened ${l.issueId}`, "ok");
    } catch (err) {
      say(`${l.issueId}: ${(err as Error).message}`, "error");
    }
  }

  async function devServer(l: Launch) {
    if (l.lost || !(await rex.windowExists(l.sessionId, l.windowId))) return say(`${l.issueId}: its tab is gone, enter reopens it`, "error");
    try {
      const taken = new Set(Object.values(state.launches).map((x) => x.devPort).filter((p): p is number => !!p));
      const port = await startDevServer({ sessionId: l.sessionId, shellBlock: l.shellBlock, worktree: l.worktree, taken });
      const s = await loadState();
      if (s.launches[l.key]) s.launches[l.key]!.devPort = port;
      await persist(s);
      say(`Starting the dev server for ${l.issueId} on port ${port}…`);
      if (await waitForPort(port)) {
        void run(["open", `http://localhost:${port}`]);
        say(`${l.issueId} running on http://localhost:${port}`, "ok");
      } else say(`Nothing on port ${port} after 2 min: check the shell pane in ${l.issueId}'s tab`, "error");
    } catch (err) {
      say(`Dev server: ${(err as Error).message}`, "error");
    }
  }

  async function removeOrphan(o: Orphan) {
    if (o.empty) {
      try {
        removeEmptyTree(o.dir);
        setOrphans((xs) => xs.filter((x) => x.dir !== o.dir));
        return say(`Removed ${o.dir.replace(process.env.HOME ?? "", "~")}`, "ok");
      } catch (err) {
        return say(`Kept it: ${(err as Error).message}`, "error");
      }
    }
    const check = await canRemoveWorktree(o.dir);
    if (!check.ok) return say(`Kept ${o.dir.replace(process.env.HOME ?? "", "~")}: ${check.reason.split("\n")[0]}`, "error");
    try {
      await removeWorktree(await mainWorktree(o.dir), o.dir, o.branch);
      setOrphans((xs) => xs.filter((x) => x.dir !== o.dir));
      say(`Removed ${o.dir.replace(process.env.HOME ?? "", "~")}`, "ok");
    } catch (err) {
      say(`Remove failed: ${(err as Error).message}`, "error");
    }
  }

  async function startLocal(account: string, title: string, repo: string, goal: boolean) {
    const acc = cfg.accounts[account];
    if (!acc) return;
    const issue = localTask(account, title, "", repo);
    say(`Launching local task in ${repo.replace(process.env.HOME ?? "", "~")}…`);
    try {
      const s = await loadState();
      await launchIssue({ state: s, issue, acc, repo, local: true, goal });
      await persist(s);
      say(`Launched ${issue.id} (${issue.branch})`, "ok");
    } catch (err) {
      say(`Local task failed: ${(err as Error).message}`, "error");
    }
  }

  function openSearch() {
    setModal({ kind: "search", value: "", index: 0 });
  }

  function openDoctor() {
    setModal({ kind: "doctor", checks: null });
    void runDoctor()
      .then((checks) => setModal((m) => (m?.kind === "doctor" ? { ...m, checks } : m)))
      .catch((err) => say(`Doctor: ${(err as Error).message}`, "error"));
  }

  /**
   * Show a search result where it lives: its view with every filter cleared,
   * its parent expanded when it is a sub-issue, and the cursor on it. An issue
   * orbis had not loaded opens in a preview instead.
   */
  async function openIssue(issue: Issue) {
    const parent = issue.parentId ? pool.find((x) => x.account === issue.account && x.id === issue.parentId) : undefined;
    const home = (x: Issue) => (issues.some((y) => y.account === x.account && y.id === x.id) ? "Issues" : backlog.some((y) => y.account === x.account && y.id === x.id) ? "Backlog" : null);
    const where = home(issue) ?? (parent ? home(parent) : null);
    if (!where) return setModal({ kind: "preview", issue });
    setModal(null);
    setView(where);
    setAccountFilter(null);
    setProjectFilter(null);
    setStatusFilter(null);
    setFilter("");
    setFiltering(false);
    setSubsOnly(false);
    setPendingFocus(keyOf(issue.account, issue.id));
    // A sub-issue whose parent is in the same list only shows under the expanded parent.
    const list = where === "Issues" ? issues : backlog;
    if (parent && list.some((y) => y.account === parent.account && y.id === parent.id) && !expanded[keyOf(parent.account, parent.id)]) {
      await toggleExpand(parent);
    }
    say(`${issue.id}${parent ? ` (sub-issue of ${parent.id})` : ""}: enter launch · b background · G goal`, "ok");
  }

  async function toggleExpand(issue: Issue) {
    if (issue.provider === "github") return say("GitHub issues show without sub-issues in orbis");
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
      if (m.kind === "edit-roots" || m.kind === "new-title" || m.kind === "source" || m.kind === "local-title" || m.kind === "edit-text") {
        return { ...m, value: editText(m.value, key) ?? m.value };
      }
      if (m.kind === "edit-pr" && m.editing) return { ...m, custom: editText(m.custom, key) ?? m.custom };
      return m;
    });
  }

  usePaste((event) => {
    if (wizard) return;
    const text = new TextDecoder().decode(event.bytes).replace(/[\r\n]+/g, " ");
    const key: Key = { name: "", sequence: text, ctrl: false, meta: false, shift: false };
    if (filtering) setFilter((f) => editText(f, key) ?? f);
    else if (modal?.kind === "watch") setModal((m) => (m?.kind === "watch" ? { ...m, picker: pickerKey(m.picker, key) as Picker } : m));
    else if (modal?.kind === "search") setModal((m) => (m?.kind === "search" ? { ...m, value: editText(m.value, key) ?? m.value, index: 0 } : m));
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
      case "diff": {
        const page = Math.max(1, bodyH - 8);
        const step = down ? 3 : up ? -3 : key.name === "space" || key.name === "pagedown" ? page : key.name === "pageup" ? -page : 0;
        if (key.name === "q") return setModal(null);
        if (step) setModal({ ...modal, scroll: Math.max(0, modal.scroll + step) });
        return;
      }
      case "search": {
        const n = searchResults.length;
        if (key.name === "down" || (key.ctrl && key.name === "n")) return setModal({ ...modal, index: Math.min(modal.index + 1, Math.max(0, n - 1)) });
        if (key.name === "up" || (key.ctrl && key.name === "p")) return setModal({ ...modal, index: Math.max(0, modal.index - 1) });
        if (key.name === "return") {
          const hit = searchResults[modal.index];
          if (hit) void openIssue(hit);
          return;
        }
        // Functional update: keys typed fast arrive before React re-renders.
        setModal((m) => (m?.kind === "search" ? { ...m, value: editText(m.value, key) ?? m.value, index: 0 } : m));
        return;
      }
      case "preview":
        if (key.name === "return" || key.name === "b") {
          setModal(null);
          return void doLaunch(modal.issue, key.name === "b");
        }
        if (key.name === "o") return void run(["open", modal.issue.url]);
        return;
      case "doctor":
        if (key.name === "r") return openDoctor();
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
          void rememberRepo(modal.issue, repo);
          const { issue, background, goal, agent } = modal;
          setModal(null);
          void doLaunch(issue, background, repo, goal, agent);
        }
        return;
      case "clone": {
        if (modal.cloning) return;
        const { issue, background, goal, agent, target, repos } = modal;
        if (key.name === "n" && repos.length) {
          const same = repos.findIndex((r) => basename(r) === issue.project);
          return setModal({ kind: "repo", issue, background, repos, index: Math.max(0, same), goal, agent });
        }
        if (key.name !== "y") return;
        setModal({ ...modal, cloning: true });
        void (async () => {
          try {
            await cloneRepo(issue.repo!, target);
            await rememberRepo(issue, target);
            setModal(null);
            say(`Cloned ${issue.repo}`, "ok");
            await doLaunch(issue, background, target, goal, agent);
          } catch (err) {
            setModal(null);
            say(`Clone ${issue.repo} failed: ${(err as Error).message}`, "error");
          }
        })();
        return;
      }
      case "watch": {
        const next = pickerKey(modal.picker, key);
        if ("done" in next) {
          setAccountField(modal.account, { watch: next.done });
          setModal(null);
          void refreshIssues({ ...cfg, accounts: { ...cfg.accounts, [modal.account]: { ...cfg.accounts[modal.account]!, watch: next.done } } });
          return;
        }
        setModal((m) => (m?.kind === "watch" ? { ...m, picker: pickerKey(m.picker, key) as Picker } : m));
        return;
      }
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
          if (isGithub(cfg.accounts[account])) return say("orbis creates issues in Linear only. For GitHub: gh issue create, or tab to a Linear workspace", "error");
          say("Loading teams…");
          void listTeams(account)
            .then((teams) => setModal({ kind: "new-team", account, title: value.trim(), teams, index: 0, start: false }))
            .catch((err) => say(`Could not load teams: ${(err as Error).message}`, "error"));
          return;
        }
        typeIntoModal(key);
        return;
      }
      case "source": {
        if (key.name === "tab") {
          const i = accounts.indexOf(modal.account);
          return setModal({ ...modal, account: accounts[(i + 1) % accounts.length]! });
        }
        if (key.name === "return") {
          const source = modal.value.trim();
          if (!source) return;
          const { account } = modal;
          if (isGithub(cfg.accounts[account])) return say("Drafts become Linear issues: tab to a Linear workspace", "error");
          const acc = cfg.accounts[account]!;
          setModal(null);
          say("Starting an agent to read it…");
          void (async () => {
            try {
              const s = await loadState();
              await startIntake({ state: s, account, acc, source, focus: false });
              await persist(s);
              setBatches(await listBatches());
              say("Reading it in the orbis-inbox session. Drafts show up here when it is done.", "ok");
            } catch (err) {
              say(`Could not start: ${(err as Error).message}`, "error");
            }
          })();
          return;
        }
        typeIntoModal(key);
        return;
      }
      case "local-title": {
        if (key.name === "tab") {
          const i = accounts.indexOf(modal.account);
          return setModal({ ...modal, account: accounts[(i + 1) % accounts.length]! });
        }
        if (key.ctrl && key.name === "g") return setModal({ ...modal, goal: !modal.goal });
        if (key.name === "return") {
          const title = modal.value.trim();
          if (!title) return;
          const repos = findRepos(cfg.accounts[modal.account]!.roots);
          if (!repos.length) return say("No git repos under this workspace's folders (7 Settings, f)", "error");
          return setModal({ kind: "local-repo", account: modal.account, title, repos, index: 0, goal: modal.goal });
        }
        typeIntoModal(key);
        return;
      }
      case "local-repo":
        if (down) return setModal({ ...modal, index: Math.min(modal.index + 1, modal.repos.length - 1) });
        if (up) return setModal({ ...modal, index: Math.max(0, modal.index - 1) });
        if (key.name === "return") {
          const { account, title, goal } = modal;
          const repo = modal.repos[modal.index]!;
          setModal(null);
          void startLocal(account, title, repo, goal);
        }
        return;
      case "launch-agent": {
        const names = Object.keys(AGENTS);
        if (down) return setModal({ ...modal, index: Math.min(modal.index + 1, names.length - 1) });
        if (up) return setModal({ ...modal, index: Math.max(0, modal.index - 1) });
        if (key.name === "return" || key.name === "b") {
          const agent = names[modal.index]!;
          if (!installed.includes(agent)) return say(`${AGENTS[agent]!.label} is not installed`, "error");
          setModal(null);
          void launchSelected(key.name === "b", false, agent);
        }
        return;
      }
      case "handoff": {
        const names = Object.keys(AGENTS);
        if (down) return setModal({ ...modal, index: Math.min(modal.index + 1, names.length - 1) });
        if (up) return setModal({ ...modal, index: Math.max(0, modal.index - 1) });
        if (key.name === "return") {
          const { launch } = modal;
          setModal(null);
          void reopen(launch, names[modal.index]!);
        }
        return;
      }
      case "confirm-orphan":
        setModal(null);
        if (key.name === "y") void removeOrphan(modal.orphan);
        return;
      case "edit-text": {
        if (key.name === "return") {
          const v = modal.value.trim();
          if (modal.field === "env") {
            const env: Record<string, string> = {};
            for (const pair of v.split(/\s+/).filter(Boolean)) {
              const eq = pair.indexOf("=");
              if (eq <= 0) return say(`Not NAME=path: ${pair}`, "error");
              const name = pair.slice(0, eq);
              if (/TOKEN|KEY|SECRET|PASSWORD/i.test(name)) return say("Only paths here, never tokens or keys: Rex saves them with the tab", "error");
              env[name] = pair.slice(eq + 1);
            }
            setAccountField(modal.account, { env: Object.keys(env).length ? env : undefined });
          } else {
            setAccountField(modal.account, { [modal.field]: v || undefined });
          }
          return setModal(null);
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
          const { account, title, start, description, draft } = modal;
          setModal(null);
          say(`Creating issue in ${team.name}…`);
          const d = draft ? draft.batch.drafts[draft.index] : undefined;
          void createIssue(account, team.id, title, { description, project: d?.project, priority: d?.priority })
            .then(async (id) => {
              await logEvent("issue_created", keyOf(account, id), title);
              setEvents(await readEvents());
              if (draft) {
                await markDraft(draft.batch, draft.index, { created: id });
                setBatches(await listBatches());
              }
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

  const paneW = showDetails && (isList || view === "Sessions" || view === "Inbox") ? Math.min(64, Math.max(36, Math.floor(width * 0.34))) : 0;
  const listW = width - 2 - (paneW ? paneW + 1 : 0);
  const bodyH = Math.max(5, height - 7 - (updateNote ? 1 : 0));
  const groupRows = isList ? Object.keys(counts).length : view === "Inbox" || view === "Jobs" ? 2 : 0;
  const visible = Math.max(3, bodyH - groupRows);
  const top = Math.max(0, Math.min(cursor - Math.floor(visible / 2), rows - visible));

  const hints: Array<[string, string]> =
    view === "Settings"
      ? [["a", "add workspace"], ["d", "doctor"], ["R", "reconnect"], ["x", "remove"], ["g", "agent"], ["f", "folders"], ["w", "repos"], ["p", "PR"], ["l", "login"], ["b", "before"], ["m", "merged"], ["N", "notifications"], ["e", "edit file"]]
      : view === "Inbox"
        ? [["ctrl+k", "search"], ["a", "paste a source"], ["enter", currentInbox?.kind === "draft" ? "create" : "open"], ["m", "mark read"], ["d", "drop draft"], ["L", "launch issue"], ["tab", "account"], ["?", "help"]]
      : view === "Jobs"
        ? [["d", "remove worktree"], ["r", "refresh"], ["?", "help"]]
      : view === "Sessions"
        ? [["ctrl+k", "search"], ["enter", currentLaunch?.lost ? "reopen" : "go to tab"], ["H", "hand off"], ["D", "dev server"], ["S", "split"], ["z", "pause"], ["O", "PR"], ["v", "diff"], ["c", "clean up"], ["L", "local task"], ["?", "help"]]
        : view === "Stats"
          ? [["t", "range"], ["g", "issue / project"], ["?", "help"]]
          : view === "Today" || view === "Log"
            ? [["?", "help"], ["q", "quit"]]
            : [["enter", "launch"], ["ctrl+k", "search"], ["/", "filter"], ["s", "status"], ["b", "background"], ["G", "goal"], ["A", "agent"], ["x", "mark"], ["space", "sub-issues"], ["tab", "account"], ["← →", "project"], ["F", "subs only"], ["i", "details"], ["n", "new"], ["L", "local task"], ["?", "help"]];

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
          {isList && statusFilter && (
            <span fg={C.yellow}>{`status: ${STATUS_FILTERS.find((f) => f.key === statusFilter)?.label}   `}</span>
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
                ? "Loading issues…"
                : filter || projectFilter || subsOnly || statusFilter
                  ? "No issues match the filter. ctrl+k searches every view and workspace."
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
          {view === "Inbox" && (
            <InboxView
              rows={inboxRows.slice(top, top + visible)}
              offset={top}
              cursor={cursor}
              width={listW}
              updates={updates.filter((u) => !accountFilter || u.account === accountFilter).length}
              checking={checkingUpdates && !updates.length}
              showAccount={accounts.length > 1 && !accountFilter}
            />
          )}
          {view === "Jobs" && (
            <JobsView
              rows={jobsRows.slice(top, top + visible)}
              offset={top}
              cursor={cursor}
              width={listW}
              scanning={scanning}
              orphans={orphans.length}
              jobs={jobs.length}
            />
          )}
        </box>
        {paneW > 0 && (
          <box width={paneW} marginLeft={1} border={["left"]} borderColor={C.line} paddingLeft={2} height={bodyH}>
            {view === "Inbox" ? (
              <InboxDetail row={currentInbox} height={bodyH} />
            ) : (
            <DetailPane
              issue={currentIssue}
              launch={currentLaunch}
              agent={currentLaunch ? agentStates[currentLaunch.key] : undefined}
              usage={currentLaunch ? usage[currentLaunch.key] : undefined}
              report={currentLaunch ? reports[currentLaunch.key] : undefined}
              height={bodyH}
              width={paneW - 3}
            />
            )}
          </box>
        )}
      </box>

      {modal && (
        <ModalView
          modal={modal}
          accounts={accounts}
          installed={installed}
          search={{ results: searchResults, loading: remote.loading, launches: state.launches, height: Math.max(6, height - 12), width: width - 14 }}
        />
      )}

      <box flexDirection="column" paddingLeft={1} paddingRight={1} backgroundColor={C.panel}>
        {updateNote && (
          <text wrapMode="none" truncate fg={C.accent}>
            {updateNote}
          </text>
        )}
        <Hint keys={fitHints(hints, width - 2)} />
        <text wrapMode="none" truncate fg={flash?.kind === "error" ? C.red : flash?.kind === "ok" ? C.green : C.muted}>
          {flash?.text ?? (isList || view === "Sessions" || view === "Settings" || view === "Inbox" || view === "Jobs" ? `${rows} ${view === "Sessions" ? "sessions" : view === "Settings" ? "workspaces" : view === "Inbox" ? "items" : view === "Jobs" ? "items" : "issues"}${marked.size ? ` · ${marked.size} marked` : ""}` : " ")}
        </text>
      </box>
    </box>
  );
}
