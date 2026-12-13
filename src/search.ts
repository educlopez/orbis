import type { Issue } from "./linear/issues.ts";

/** Lowercase, without accents, with runs of spaces collapsed: "Diseño  Móvil" to "diseno movil". */
export function normalize(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Query words, normalized. Empty for a blank query. */
export const tokens = (q: string) => normalize(q).split(" ").filter(Boolean);

/** Identifier without separators, so "pha86", "PHA 86" and "pha-86" all match PHA-86. */
const compactId = (s: string) => normalize(s).replace(/[^a-z0-9]/g, "");

/** Edit distance up to a limit; returns limit + 1 when it is larger. */
function distance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]!);
    }
    if (best > limit) return limit + 1;
    prev = cur;
  }
  return prev[b.length]!;
}

/** Fields of an issue in normalized form, built once per issue. */
export type Haystack = {
  id: string;
  idCompact: string;
  /** Parts of the id: "web#123" gives web and 123, so "#123" or "123" finds a GitHub issue. */
  idWords: string[];
  title: string;
  titleWords: string[];
  meta: string;
  metaWords: string[];
  description: string;
};

export function haystack(issue: Issue, parentTitle?: string): Haystack {
  const title = normalize(issue.title);
  const meta = normalize(
    [issue.labels.join(" "), issue.project ?? "", issue.team, issue.parentId ?? "", parentTitle ?? "", issue.status, issue.account].join(" "),
  );
  return {
    id: normalize(issue.id),
    idCompact: compactId(issue.id),
    idWords: normalize(issue.id).split(/[^a-z0-9]+/).filter(Boolean),
    title,
    titleWords: title.split(/[^a-z0-9]+/).filter(Boolean),
    meta,
    metaWords: meta.split(/[^a-z0-9]+/).filter(Boolean),
    description: normalize(issue.description),
  };
}

/**
 * Score of one query word against an issue; 0 when it does not match. Order:
 * the identifier, a title word that starts with it, anywhere in the title,
 * labels, project, parent and status, the description, then a title word one
 * typo away.
 */
function wordScore(t: string, h: Haystack): number {
  if (h.id === t || h.idCompact === compactId(t)) return 400;
  if (t.length >= 2 && h.id.startsWith(t)) return 200;
  if (h.idWords.includes(compactId(t))) return 150;
  if (h.titleWords.some((w) => w.startsWith(t))) return h.title.startsWith(t) ? 130 : 100;
  if (h.title.includes(t)) return 60;
  if (h.metaWords.some((w) => w.startsWith(t))) return 45;
  if (h.meta.includes(t)) return 35;
  if (h.description.includes(t)) return 15;
  if (t.length >= 4 && h.titleWords.some((w) => distance(t, w.slice(0, t.length + 1), 1) <= 1 || distance(t, w, 1) <= 1)) return 8;
  return 0;
}

/**
 * Score of a whole query: every word has to match somewhere (multi-word AND).
 * The exact identifier always ranks first, then title matches, then the rest.
 */
export function scoreIssue(query: string, h: Haystack): number {
  const words = tokens(query);
  if (!words.length) return 0;
  const whole = normalize(query);
  if (h.id === whole || h.idCompact === compactId(whole)) return 10_000;
  let total = 0;
  for (const w of words) {
    const s = wordScore(w, h);
    if (!s) return 0;
    total += s;
  }
  if (words.length > 1 && h.title.includes(whole)) total += 120;
  return total;
}

const STATUS_RANK: Record<string, number> = { started: 0, unstarted: 1, triage: 2, backlog: 3 };

/** Issues that match the query, best first. Parent titles come from the pool itself. */
export function rankIssues(query: string, pool: Issue[], parents: Map<string, string> = parentTitles(pool)): Issue[] {
  if (!tokens(query).length) return [];
  const scored: Array<{ issue: Issue; score: number }> = [];
  for (const issue of pool) {
    const parentTitle = issue.parentId ? parents.get(`${issue.account}:${issue.parentId}`) : undefined;
    const score = scoreIssue(query, haystack(issue, parentTitle));
    if (score > 0) scored.push({ issue, score });
  }
  return scored
    .sort(
      (a, b) =>
        b.score - a.score ||
        (STATUS_RANK[a.issue.statusType] ?? 9) - (STATUS_RANK[b.issue.statusType] ?? 9) ||
        b.issue.updatedAt.localeCompare(a.issue.updatedAt),
    )
    .map((x) => x.issue);
}

/** account:ID to title, for matching a sub-issue by its parent's title. */
export function parentTitles(pool: Issue[]): Map<string, string> {
  return new Map(pool.map((i) => [`${i.account}:${i.id}`, i.title]));
}

/** Drop duplicates (same account and id), keeping the first one. */
export function uniqueIssues(list: Issue[]): Issue[] {
  const seen = new Set<string>();
  return list.filter((i) => {
    const k = `${i.account}:${i.id}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Status filter chips for the list views, cycled with s. */
export const STATUS_FILTERS = [
  { key: null, label: "all statuses" },
  { key: "started", label: "started" },
  { key: "unstarted", label: "todo" },
  { key: "backlog", label: "backlog" },
  { key: "triage", label: "triage" },
] as const;
export type StatusFilter = (typeof STATUS_FILTERS)[number]["key"];
