import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { run, type RunResult } from "../sh.ts";
import { editText, type Key } from "../tui/theme.ts";

type Runner = (cmd: string[], opts?: { cwd?: string; timeoutMs?: number }) => Promise<RunResult>;
const sh: Runner = (cmd, opts) => run(cmd, { timeoutMs: 30_000, ...opts });

export type GhRepo = { nameWithOwner: string; pushedAt: string; isArchived?: boolean };

const REPO_FIELDS = "nameWithOwner,pushedAt,isArchived";

/**
 * Repos the gh user can see: their own, then each org's from `gh api user/orgs`.
 * Archived ones are dropped; newest push first.
 */
export async function listGhRepos(runner: Runner = sh): Promise<GhRepo[]> {
  const orgs = await runner(["gh", "api", "user/orgs", "--jq", ".[].login"]);
  const owners = [null, ...(orgs.ok ? orgs.stdout.split("\n").map((s) => s.trim()).filter(Boolean) : [])];
  const lists = await Promise.all(
    owners.map(async (owner) => {
      const r = await runner(["gh", "repo", "list", ...(owner ? [owner] : []), "--limit", "200", "--json", REPO_FIELDS]);
      if (!r.ok) {
        // The user's own list must work; an org that refuses (SSO, permissions) is skipped.
        if (!owner) throw new Error(`gh repo list failed: ${r.stderr || r.stdout}`);
        return [];
      }
      return JSON.parse(r.stdout || "[]") as GhRepo[];
    }),
  );
  const seen = new Set<string>();
  const out: GhRepo[] = [];
  for (const repo of lists.flat()) {
    const key = repo.nameWithOwner.toLowerCase();
    if (repo.isArchived || seen.has(key)) continue;
    seen.add(key);
    out.push(repo);
  }
  return out.sort((a, b) => b.pushedAt.localeCompare(a.pushedAt));
}

/**
 * owner/repo of a GitHub remote URL, lowercased, or null when it is not on
 * github.com. Accepts https://github.com/o/r(.git), git@github.com:o/r(.git)
 * and ssh://git@github.com/o/r(.git).
 */
export function githubSlug(url: string): string | null {
  const m = url.trim().match(/^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/(?:[^@/]+@)?|[^@/]+@)github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i);
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : null;
}

/** owner/repo of a local repo's origin (lowercased), or null. */
export async function originSlug(dir: string, runner: Runner = sh): Promise<string | null> {
  const r = await runner(["git", "-C", dir, "remote", "get-url", "origin"], { timeoutMs: 5_000 }).catch(() => null);
  return r?.ok ? githubSlug(r.stdout) : null;
}

/** Local clones by their origin's owner/repo (lowercased). The first clone found wins. */
export async function clonesByRemote(dirs: string[], runner: Runner = sh): Promise<Map<string, string>> {
  // 16 git calls at a time: a deep scan can find hundreds of repos.
  const slugs: Array<string | null> = [];
  for (let i = 0; i < dirs.length; i += 16) slugs.push(...(await Promise.all(dirs.slice(i, i + 16).map((d) => originSlug(d, runner)))));
  const out = new Map<string, string>();
  dirs.forEach((d, i) => {
    const slug = slugs[i];
    if (slug && !out.has(slug)) out.set(slug, d);
  });
  return out;
}

/** Folders that hold the given clones, for the folders step: each clone's parent, once. */
export function cloneParents(paths: string[]): string[] {
  return [...new Set(paths.map((p) => dirname(p)))].sort();
}

/** A free path for a new clone of owner/repo under root: root/repo, else root/repo-owner. */
export function cloneTarget(root: string, nameWithOwner: string): string {
  const [owner, name] = nameWithOwner.split("/") as [string, string];
  const first = join(root, name);
  if (!existsSync(first)) return first;
  const second = join(root, `${name}-${owner}`);
  if (!existsSync(second)) return second;
  for (let n = 2; ; n++) if (!existsSync(`${second}-${n}`)) return `${second}-${n}`;
}

/** `gh repo clone owner/repo path`; throws with gh's message when it fails. */
export async function cloneRepo(nameWithOwner: string, path: string, runner: Runner = sh): Promise<void> {
  const r = await runner(["gh", "repo", "clone", nameWithOwner, path], { timeoutMs: 600_000 });
  if (!r.ok) throw new Error(r.stderr || r.stdout || `gh repo clone exited ${r.code}`);
}

/**
 * Repo picker state: a filter, a cursor and the selected watch entries.
 * Row 0 is "every issue assigned to me", which is an empty selection.
 */
export type Picker = {
  repos: GhRepo[] | null;
  error?: string;
  filter: string;
  index: number;
  selected: string[];
  /** owner/repo (lowercased) to local path, filled in when the scan ends. */
  clones?: Map<string, string>;
};

export function newPicker(watch: string[] = []): Picker {
  return { repos: null, filter: "", index: 0, selected: [...watch] };
}

/**
 * Rows the picker shows after the filter: the gh list, plus watch entries it
 * does not have (owners, repos you lost access to) so they can be kept or dropped.
 */
export function pickerRows(p: Picker): string[] {
  const listed = (p.repos ?? []).map((r) => r.nameWithOwner);
  const known = new Set(listed.map((r) => r.toLowerCase()));
  const extra = p.selected.filter((w) => !known.has(w.toLowerCase()));
  const q = p.filter.trim().toLowerCase();
  return [...extra, ...listed].filter((r) => !q || r.toLowerCase().includes(q));
}

/**
 * Apply a key to the picker. Returns the next state, or { done: watch } on enter.
 * Letters go to the filter, so only the arrows move the cursor.
 */
export function pickerKey(p: Picker, key: Key): Picker | { done: string[] } {
  const rows = pickerRows(p);
  const n = rows.length + 1;
  if (key.name === "return") return { done: p.selected };
  if (key.name === "down" || (key.ctrl && key.name === "n")) return { ...p, index: Math.min(p.index + 1, n - 1) };
  if (key.name === "up" || (key.ctrl && key.name === "p")) return { ...p, index: Math.max(0, p.index - 1) };
  if (key.name === "space") {
    if (p.index === 0) return { ...p, selected: [] };
    const row = rows[p.index - 1];
    if (!row) return p;
    const on = p.selected.some((s) => s.toLowerCase() === row.toLowerCase());
    return { ...p, selected: on ? p.selected.filter((s) => s.toLowerCase() !== row.toLowerCase()) : [...p.selected, row] };
  }
  const filter = editText(p.filter, key);
  if (filter === null || filter === p.filter) return p;
  // Typing moves to the first match, past the "every issue" row.
  return { ...p, filter, index: Math.min(1, pickerRows({ ...p, filter }).length) };
}
