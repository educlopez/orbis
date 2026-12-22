import { useKeyboard, usePaste } from "@opentui/react";
import { useEffect, useRef, useState } from "react";
import { AGENTS, installedAgents } from "../agents.ts";
import { PR_PRESETS, saveConfig, suggestRoots, type AccountConfig, type Config } from "../config.ts";
import { ghLogin } from "../github/issues.ts";
import { cloneParents, newPicker, pickerKey, type Picker } from "../github/repos.ts";
import { integrationRequestUrl, OTHER_TOOLS } from "../integrations.ts";
import { accountNameFor, connectNewAccount, openInBrowser, type WhoAmI } from "../linear/mcp.ts";
import { C, editText, SPINNER, type Key } from "./theme.ts";
import { fillPicker, findRepos } from "./data.ts";
import { RepoPicker, Wordmark } from "./views.tsx";

type Step =
  | { k: "intro" }
  | { k: "provider"; index: number }
  | { k: "github"; error?: string }
  | { k: "watch"; picker: Picker }
  | { k: "other"; index: number; opened?: string }
  | { k: "connecting"; url?: string; error?: string }
  | { k: "folders"; value: string }
  | { k: "agent"; index: number }
  | { k: "pr"; index: number; custom: string; editing: boolean }
  | { k: "done"; reconnected: boolean };

type Draft = { name: string; me: WhoAmI; acc: AccountConfig };

const PROVIDERS = [
  { label: "Linear", extra: "log in with the browser; every workspace you pick" },
  { label: "GitHub Issues", extra: "issues assigned to you, through the gh CLI" },
  { label: "I use something else", extra: "Jira, Asana, Notion, Trello and more" },
];

/**
 * Connect a workspace and set it up: Linear (login in the browser) or GitHub
 * Issues (through gh), then folders with repos, agent, and what the agent does
 * when the work is ready. Used on first run and from Settings (a).
 */
export function Onboarding(props: {
  cfg: Config;
  firstRun: boolean;
  width: number;
  height: number;
  onDone: (cfg: Config, account: string) => void;
  onCancel: () => void;
}) {
  const { cfg } = props;
  const [step, setStep] = useState<Step>(props.firstRun ? { k: "intro" } : { k: "provider", index: 0 });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [tick, setTick] = useState(0);
  const [repoCount, setRepoCount] = useState<number | null>(null);
  const abort = useRef<AbortController | null>(null);
  const agents = Object.keys(AGENTS);
  const installed = installedAgents();

  useEffect(() => {
    if (step.k !== "connecting" || step.error) return;
    const t = setInterval(() => setTick((n) => n + 1), 90);
    return () => clearInterval(t);
  }, [step]);

  useEffect(() => {
    if (step.k === "connecting" && !step.error && !abort.current) void connect();
    if (step.k === "github" && !step.error) void connectGithub();
  }, [step]);

  useEffect(() => {
    if (step.k !== "folders") return;
    setRepoCount(null);
    const t = setTimeout(() => setRepoCount(findRepos(splitRoots(step.value)).length), 250);
    return () => clearTimeout(t);
  }, [step]);

  useEffect(() => () => abort.current?.abort(), []);

  async function connect() {
    const ac = new AbortController();
    abort.current = ac;
    try {
      const nameFor = (me: WhoAmI) => {
        const same = Object.entries(cfg.accounts).find(([, a]) => a.url === me.workspace.url);
        if (same) return same[0];
        let name = accountNameFor(me);
        for (let n = 2; cfg.accounts[name]; n++) name = `${accountNameFor(me)}-${n}`;
        return name;
      };
      // ORBIS_TEST_LOGIN skips Linear so the wizard can be tested without a browser.
      const { name, me } = process.env.ORBIS_TEST_LOGIN
        ? await new Promise<{ name: string; me: WhoAmI }>((r) => {
            const me = { user: { name: "Test User", email: "" }, workspace: { name: "Test Workspace", url: "https://linear.app/test-ws" } };
            setStep({ k: "connecting", url: "https://linear.app/oauth/authorize?test" });
            setTimeout(() => r({ name: nameFor(me), me }), 1500);
          })
        : await connectNewAccount({
            signal: ac.signal,
            nameFor,
            onAuthUrl: (url) => setStep({ k: "connecting", url }),
          });
      const existing = cfg.accounts[name];
      const acc: AccountConfig = existing ?? {
        agent: installed[0] ?? "claude",
        pr: PR_PRESETS[0].text,
        roots: suggestRoots(),
        repos: {},
      };
      acc.workspace = me.workspace.name;
      acc.url = me.workspace.url;
      acc.user = me.user.name;
      setDraft({ name, me, acc });
      if (existing) setStep({ k: "done", reconnected: true });
      else setStep({ k: "folders", value: acc.roots.join(", ") });
    } catch (err) {
      if (ac.signal.aborted) return;
      setStep({ k: "connecting", error: (err as Error).message });
    } finally {
      abort.current = null;
    }
  }

  /** GitHub Issues: no login of its own, gh's is enough. */
  async function connectGithub() {
    const login = process.env.ORBIS_TEST_LOGIN ? "test-user" : await ghLogin();
    if (!login) {
      setStep({ k: "github", error: "gh is not installed or not logged in. Run gh auth login in a shell, then press enter." });
      return;
    }
    let name = "github";
    for (let n = 2; cfg.accounts[name]; n++) name = `github-${n}`;
    const me: WhoAmI = { user: { name: login, email: "" }, workspace: { name: "GitHub", url: `https://github.com/${login}` } };
    const roots = suggestRoots();
    setDraft({
      name,
      me,
      acc: { kind: "github", watch: [], agent: installed[0] ?? "claude", pr: PR_PRESETS[0].text, roots, repos: {}, user: login },
    });
    setStep({ k: "watch", picker: newPicker() });
    fillPicker(roots, (fn) => setStep((s) => (s.k === "watch" ? { ...s, picker: fn(s.picker) } : s)));
  }

  async function finish() {
    if (!draft) return;
    const next: Config = { ...cfg, accounts: { ...cfg.accounts, [draft.name]: draft.acc } };
    await saveConfig(next);
    props.onDone(next, draft.name);
  }

  usePaste((event) => {
    const text = new TextDecoder().decode(event.bytes).replace(/[\r\n]+/g, " ");
    const key: Key = { name: "", sequence: text, ctrl: false, meta: false, shift: false };
    setStep((s) =>
      s.k === "folders" ? { ...s, value: editText(s.value, key) ?? s.value }
      : s.k === "watch" ? { ...s, picker: pickerKey(s.picker, key) as Picker }
      : s.k === "pr" && s.editing ? { ...s, custom: editText(s.custom, key) ?? s.custom }
      : s,
    );
  });

  useKeyboard((key: Key) => {
    if (key.name === "escape") {
      if (step.k === "pr" && step.editing) return setStep({ ...step, editing: false });
      if (step.k === "other" || step.k === "github" || step.k === "watch") return setStep({ k: "provider", index: step.k === "other" ? 2 : 1 });
      abort.current?.abort();
      return props.onCancel();
    }
    if (key.ctrl && key.name === "c") return props.onCancel();
    switch (step.k) {
      case "intro":
        if (key.name === "return") setStep({ k: "provider", index: 0 });
        return;
      case "provider":
        if (key.name === "down" || key.name === "j") return setStep({ k: "provider", index: Math.min(step.index + 1, PROVIDERS.length - 1) });
        if (key.name === "up" || key.name === "k") return setStep({ k: "provider", index: Math.max(0, step.index - 1) });
        if (key.name === "return") setStep(step.index === 0 ? { k: "connecting" } : step.index === 1 ? { k: "github" } : { k: "other", index: 0 });
        return;
      case "github":
        if (step.error && key.name === "return") setStep({ k: "github" });
        return;
      case "watch": {
        const next = pickerKey(step.picker, key);
        if ("done" in next) {
          if (!draft) return;
          // Propose the folders that hold clones of the picked repos (all listed ones for "every issue").
          const { clones, repos } = step.picker;
          const wanted = next.done.length ? next.done : (repos ?? []).map((r) => r.nameWithOwner);
          const found = wanted.map((w) => clones?.get(w.toLowerCase())).filter((p): p is string => !!p);
          const home = process.env.HOME ?? "";
          const roots = found.length ? cloneParents(found).map((p) => (home && p.startsWith(home) ? "~" + p.slice(home.length) : p)) : draft.acc.roots;
          setDraft({ ...draft, acc: { ...draft.acc, watch: next.done, roots } });
          setStep({ k: "folders", value: roots.join(", ") });
          return;
        }
        setStep((s) => (s.k === "watch" ? { ...s, picker: pickerKey(s.picker, key) as Picker } : s));
        return;
      }
      case "other":
        if (key.name === "down" || key.name === "j") return setStep({ k: "other", index: Math.min(step.index + 1, OTHER_TOOLS.length - 1) });
        if (key.name === "up" || key.name === "k") return setStep({ k: "other", index: Math.max(0, step.index - 1) });
        if (key.name === "return") {
          const tool = OTHER_TOOLS[step.index]!;
          // Opens a prefilled page; orbis never submits anything itself.
          openInBrowser(integrationRequestUrl(tool));
          setStep({ ...step, opened: tool });
        }
        return;
      case "connecting":
        if (step.error && key.name === "return") setStep({ k: "connecting" });
        if (step.url && key.name === "o") Bun.spawn(["open", step.url]);
        return;
      case "folders": {
        if (key.name === "return") {
          const roots = splitRoots(step.value);
          if (!roots.length || !draft) return;
          setDraft({ ...draft, acc: { ...draft.acc, roots } });
          setStep({ k: "agent", index: Math.max(0, agents.indexOf(draft.acc.agent)) });
          return;
        }
        setStep((s) => (s.k === "folders" ? { ...s, value: editText(s.value, key) ?? s.value } : s));
        return;
      }
      case "agent":
        if (key.name === "down" || key.name === "j") return setStep({ k: "agent", index: Math.min(step.index + 1, agents.length - 1) });
        if (key.name === "up" || key.name === "k") return setStep({ k: "agent", index: Math.max(0, step.index - 1) });
        if (key.name === "return" && draft) {
          setDraft({ ...draft, acc: { ...draft.acc, agent: agents[step.index]! } });
          setStep({ k: "pr", index: 0, custom: "", editing: false });
        }
        return;
      case "pr": {
        const n = PR_PRESETS.length + 1;
        if (step.editing) {
          if (key.name === "return" && step.custom.trim() && draft) {
            setDraft({ ...draft, acc: { ...draft.acc, pr: step.custom.trim() } });
            return setStep({ k: "done", reconnected: false });
          }
          setStep((s) => (s.k === "pr" ? { ...s, custom: editText(s.custom, key) ?? s.custom } : s));
          return;
        }
        if (key.name === "down" || key.name === "j") return setStep({ ...step, index: Math.min(step.index + 1, n - 1) });
        if (key.name === "up" || key.name === "k") return setStep({ ...step, index: Math.max(0, step.index - 1) });
        if (key.name === "return" && draft) {
          if (step.index === PR_PRESETS.length) return setStep({ ...step, editing: true });
          setDraft({ ...draft, acc: { ...draft.acc, pr: PR_PRESETS[step.index]!.text } });
          setStep({ k: "done", reconnected: false });
        }
        return;
      }
      case "done":
        if (key.name === "return") void finish();
        return;
    }
  });

  const w = Math.min(78, props.width - 4);
  const stepNo = { intro: 0, provider: 1, github: 1, watch: 1, other: 1, connecting: 1, folders: 2, agent: 3, pr: 4, done: 5 }[step.k];

  return (
    <box width={props.width} height={props.height} justifyContent="center" alignItems="center" backgroundColor={C.bg}>
      <box
        width={w}
        border
        borderStyle="rounded"
        borderColor={C.line}
        title={props.firstRun ? " orbis · setup " : " Add a workspace "}
        titleAlignment="left"
        padding={1}
        paddingLeft={2}
        paddingRight={2}
        flexDirection="column"
        backgroundColor={C.panel}
      >
        {stepNo > 0 && stepNo < 5 && (
          <text fg={C.dim} wrapMode="none" truncate>
            {["Connect", "Repos", "Agent", "Pull requests"].map((s, i) => (
              <span key={s} fg={i + 1 === stepNo ? C.accent : i + 1 < stepNo ? C.green : C.dim}>
                {`${i + 1}. ${s}`}
                {i < 3 ? "   " : ""}
              </span>
            ))}
          </text>
        )}
        {stepNo > 0 && stepNo < 5 && <box height={1} />}

        {step.k === "intro" && (
          <>
            <Wordmark font="block" color={C.accent} />
            <box height={1} />
            <text fg={C.bright}>
              <strong>Welcome to orbis</strong>
            </text>
            <box height={1} />
            <text fg={C.text} wrapMode="word">
              orbis turns your Linear issues into agent sessions. Pick an issue and it creates a git worktree, opens a
              Rex tab with your coding agent on it, shows the pull request when it is ready, and cleans everything up
              once it merges.
            </text>
            <box height={1} />
            <text fg={C.muted} wrapMode="word">
              First, connect where your issues live: a Linear workspace or GitHub Issues. You can add more workspaces
              later in Settings.
            </text>
            <box height={1} />
            <Hint keys={[["enter", "start"], ["esc", "quit"]]} />
          </>
        )}

        {step.k === "provider" && (
          <>
            <text fg={C.bright}>
              <strong>Where do your issues live?</strong>
            </text>
            <box height={1} />
            {PROVIDERS.map((p, i) => {
              const sel = i === step.index;
              return (
                <box key={p.label} backgroundColor={sel ? C.selBg : undefined}>
                  <text wrapMode="none" truncate>
                    <span fg={C.accent}>{sel ? "› " : "  "}</span>
                    <span fg={sel ? C.bright : C.text}>{p.label.padEnd(24)}</span>
                    <span fg={C.dim}>{p.extra}</span>
                  </text>
                </box>
              );
            })}
            <box height={1} />
            <Hint keys={[["↑↓", "choose"], ["enter", "next"], ["esc", "cancel"]]} />
          </>
        )}

        {step.k === "github" && (
          <>
            <text fg={step.error ? C.red : C.bright}>
              <strong>{step.error ? "gh is not ready" : "Checking the GitHub CLI…"}</strong>
            </text>
            <text fg={C.muted} wrapMode="word">
              {step.error ?? "orbis reads GitHub Issues through gh, with gh's own login."}
            </text>
            <box height={1} />
            <Hint keys={step.error ? [["enter", "try again"], ["esc", "back"]] : [["esc", "back"]]} />
          </>
        )}

        {step.k === "watch" && (
          <>
            <text fg={C.bright}>
              <strong>Which repos should orbis watch?</strong>
            </text>
            <text fg={C.muted} wrapMode="word">
              orbis lists the open issues assigned to you in the repos you pick. Each row says where its local clone is.
            </text>
            <box height={1} />
            <RepoPicker picker={step.picker} height={Math.max(5, props.height - 16)} width={w - 6} />
            <box height={1} />
            <Hint keys={[["type", "filter"], ["space", "toggle"], ["↑↓", "move"], ["enter", "next"], ["esc", "back"]]} />
          </>
        )}

        {step.k === "other" && (
          <>
            <text fg={C.bright}>
              <strong>Which tool do you use?</strong>
            </text>
            <text fg={C.muted} wrapMode="word">
              enter opens a prefilled request on GitHub, where you can submit it or vote on one that is already open.
              orbis sends nothing by itself.
            </text>
            <box height={1} />
            {OTHER_TOOLS.map((t, i) => {
              const sel = i === step.index;
              return (
                <box key={t} backgroundColor={sel ? C.selBg : undefined}>
                  <text wrapMode="none" truncate>
                    <span fg={C.accent}>{sel ? "› " : "  "}</span>
                    <span fg={sel ? C.bright : C.text}>{t.padEnd(12)}</span>
                    <span fg={C.green}>{step.opened === t ? "request opened in the browser" : ""}</span>
                  </text>
                </box>
              );
            })}
            <box height={1} />
            <text fg={C.muted} wrapMode="word">
              Meanwhile, local tasks (L in orbis) run an agent on any repo with no tracker. They use a workspace's agent
              settings, so if you have nothing else, connect GitHub Issues: it only needs gh.
            </text>
            <box height={1} />
            <Hint keys={[["↑↓", "choose"], ["enter", "open request"], ["esc", "back"]]} />
          </>
        )}

        {step.k === "connecting" && !step.error && (
          <>
            <text fg={C.bright}>
              <span fg={C.accent}>{SPINNER[tick % SPINNER.length]} </span>
              <strong>Waiting for Linear in your browser…</strong>
            </text>
            <box height={1} />
            <text fg={C.muted} wrapMode="word">
              Choose the workspace on Linear's page and approve orbis. This window continues by itself.
            </text>
            {step.url && (
              <>
                <box height={1} />
                <text fg={C.dim} wrapMode="char">
                  {`Browser did not open? Press o, or visit: ${step.url}`}
                </text>
              </>
            )}
            <box height={1} />
            <Hint keys={[["o", "open again"], ["esc", "cancel"]]} />
          </>
        )}

        {step.k === "connecting" && step.error && (
          <>
            <text fg={C.red}>
              <strong>Could not connect</strong>
            </text>
            <text fg={C.muted} wrapMode="word">
              {step.error}
            </text>
            <box height={1} />
            <Hint keys={[["enter", "try again"], ["esc", "cancel"]]} />
          </>
        )}

        {draft && stepNo >= 2 && stepNo < 5 && (
          <text fg={C.green} wrapMode="none" truncate>
            {`Connected as ${draft.me.user.name} to ${draft.me.workspace.name}`}
          </text>
        )}
        {draft && stepNo >= 2 && stepNo < 5 && <box height={1} />}

        {step.k === "folders" && (
          <>
            <text fg={C.bright}>
              <strong>Where are the repos for this workspace?</strong>
            </text>
            <text fg={C.muted} wrapMode="word">
              {draft?.acc.kind === "github"
                ? "Folders orbis searches for a repo's clone, by its GitHub remote. A repo with no clone is cloned into the first one. Separate several with commas."
                : "Folders orbis searches when an issue's project has no repo yet. It asks once per project and remembers. Separate several with commas."}
            </text>
            <box height={1} />
            <box border borderStyle="single" borderColor={C.accent} paddingLeft={1} paddingRight={1}>
              <text fg={C.bright} wrapMode="none" truncate>{`${step.value}▏`}</text>
            </box>
            <text fg={repoCount === 0 ? C.orange : C.dim} wrapMode="none" truncate>
              {repoCount === null ? "Looking for git repos…" : `${repoCount} git repos found two levels down`}
            </text>
            <box height={1} />
            <Hint keys={[["enter", "next"], ["ctrl+u", "clear"], ["esc", "cancel"]]} />
          </>
        )}

        {step.k === "agent" && (
          <>
            <text fg={C.bright}>
              <strong>Which agent works on the issues?</strong>
            </text>
            <text fg={C.muted} wrapMode="word">
              It starts in a Rex tab inside the issue's worktree, with the issue as its first prompt.
            </text>
            <box height={1} />
            {agents.map((a, i) => {
              const sel = i === step.index;
              const ok = installed.includes(a);
              return (
                <box key={a} backgroundColor={sel ? C.selBg : undefined}>
                  <text wrapMode="none" truncate>
                    <span fg={C.accent}>{sel ? "› " : "  "}</span>
                    <span fg={sel ? C.bright : C.text}>{AGENTS[a]!.label.padEnd(16)}</span>
                    <span fg={ok ? C.green : C.dim}>{ok ? "installed" : "not found on PATH"}</span>
                  </text>
                </box>
              );
            })}
            <box height={1} />
            <Hint keys={[["↑↓", "choose"], ["enter", "next"], ["esc", "cancel"]]} />
          </>
        )}

        {step.k === "pr" && (
          <>
            <text fg={C.bright}>
              <strong>When the work is ready, the agent should…</strong>
            </text>
            <text fg={C.muted} wrapMode="word">
              orbis shows the PR in a split pane when it opens, and cleans up the worktree and tab once it merges.
            </text>
            <box height={1} />
            {[...PR_PRESETS.map((p) => p.label), "Write my own instruction"].map((label, i) => {
              const sel = i === step.index;
              return (
                <box key={label} backgroundColor={sel ? C.selBg : undefined}>
                  <text wrapMode="none" truncate>
                    <span fg={C.accent}>{sel ? "› " : "  "}</span>
                    <span fg={sel ? C.bright : C.text}>{label}</span>
                  </text>
                </box>
              );
            })}
            {step.editing && (
              <>
                <box height={1} />
                <box border borderStyle="single" borderColor={C.accent} paddingLeft={1} paddingRight={1}>
                  <text fg={C.bright} wrapMode="word">{`${step.custom}▏`}</text>
                </box>
                <text fg={C.dim} wrapMode="none" truncate>
                  For example: Open a pull request, wait for the checks, and fix any that fail.
                </text>
              </>
            )}
            <box height={1} />
            <Hint keys={step.editing ? [["enter", "save"], ["esc", "back"]] : [["↑↓", "choose"], ["enter", "next"], ["esc", "cancel"]]} />
          </>
        )}

        {step.k === "done" && draft && (
          <>
            <text fg={C.green}>
              <strong>{step.reconnected ? `${draft.name} reconnected` : `${draft.me.workspace.name} is ready`}</strong>
            </text>
            <box height={1} />
            <Row label="Account" value={`${draft.name} · ${draft.me.user.name}`} />
            {draft.acc.kind === "github" && (
              <Row label="Watching" value={draft.acc.watch?.length ? draft.acc.watch.join(", ") : "every issue assigned to you"} />
            )}
            <Row label="Repos in" value={draft.acc.roots.join(", ")} />
            <Row label="Agent" value={AGENTS[draft.acc.agent]?.label ?? draft.acc.agent} />
            <Row label="When ready" value={PR_PRESETS.find((p) => p.text === draft.acc.pr)?.label ?? draft.acc.pr} />
            <box height={1} />
            <text fg={C.muted} wrapMode="word">
              Change any of this later in 7 Settings. Next: pick an issue and press enter.
            </text>
            <box height={1} />
            <Hint keys={[["enter", props.firstRun ? "open orbis" : "done"]]} />
          </>
        )}
      </box>
    </box>
  );
}

const splitRoots = (v: string) =>
  v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

function Row({ label, value }: { label: string; value: string }) {
  return (
    <text wrapMode="none" truncate>
      <span fg={C.dim}>{label.padEnd(12)}</span>
      <span fg={C.text}>{value}</span>
    </text>
  );
}

export function Hint({ keys }: { keys: Array<[string, string]> }) {
  return (
    <text wrapMode="none" truncate>
      {keys.map(([k, label], i) => (
        <span key={k + label}>
          <span fg={C.bright}>{k}</span>
          <span fg={C.dim}>{` ${label}${i < keys.length - 1 ? "   " : ""}`}</span>
        </span>
      ))}
    </text>
  );
}
