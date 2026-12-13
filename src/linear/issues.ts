import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { callTool, connectLinear, type ConnectOptions, type WhoAmI } from "./mcp.ts";

export type Issue = {
  account: string;
  id: string; // e.g. SPARK-114
  uuid: string;
  title: string;
  description: string;
  url: string;
  branch: string;
  status: string;
  statusType: string; // backlog | unstarted | started | completed | canceled | triage
  priority: number;
  project: string | null;
  team: string;
  labels: string[];
  /** Parent issue identifier, e.g. SAI-7993, when this is a sub-issue. */
  parentId: string | null;
  assignee: string | null;
  updatedAt: string;
  /** Where the issue lives; missing means Linear. */
  provider?: "linear" | "github";
  /** GitHub only: owner/repo the issue belongs to. */
  repo?: string;
  /** Found by a server-side search, not in the lists loaded for the user. */
  remote?: boolean;
};

/** Fields asked of list_issues: the defaults plus the parent. */
const FIELDS = [
  "id", "uuid", "title", "description", "priority", "url", "gitBranchName", "updatedAt",
  "status", "statusType", "labels", "project", "team", "parentId", "assignee",
];

type RawIssue = {
  id: string;
  uuid: string;
  title: string;
  description?: string;
  url: string;
  gitBranchName: string;
  status: string;
  statusType: string;
  priority?: { value: number };
  project?: string | null;
  team: string;
  labels?: Array<string | { name: string }>;
  parentId?: string | null;
  assignee?: string | null;
  updatedAt: string;
};

const clients = new Map<string, Promise<Client>>();

/**
 * Cached client for one account. Background reads never open the browser: a
 * missing login fails with NotConnectedError until connectAccount runs.
 */
export function linear(account: string): Promise<Client> {
  let c = clients.get(account);
  if (!c) {
    c = connectLinear(account, { interactive: false });
    clients.set(account, c);
    c.catch(() => clients.delete(account));
  }
  return c;
}

/** Log in (opening the browser if needed) and replace the cached client. */
export async function connectAccount(account: string, opts: ConnectOptions = {}): Promise<Client> {
  const old = clients.get(account);
  clients.delete(account);
  (await old?.catch(() => null))?.close();
  const c = connectLinear(account, { ...opts, interactive: true });
  clients.set(account, c);
  c.catch(() => clients.delete(account));
  return c;
}

/** Drop the cached client, e.g. after an account is removed. */
export async function forgetClient(account: string) {
  const old = clients.get(account);
  clients.delete(account);
  (await old?.catch(() => null))?.close();
}

export async function closeLinear() {
  for (const c of clients.values()) (await c.catch(() => null))?.close();
  clients.clear();
}

function toIssue(account: string, r: RawIssue): Issue {
  return {
    account,
    id: r.id,
    uuid: r.uuid,
    title: r.title,
    description: r.description ?? "",
    url: r.url,
    branch: r.gitBranchName,
    status: r.status,
    statusType: r.statusType,
    priority: r.priority?.value ?? 0,
    project: r.project ?? null,
    team: r.team,
    labels: (r.labels ?? []).map((l) => (typeof l === "string" ? l : l.name)),
    parentId: r.parentId ?? null,
    assignee: r.assignee ?? null,
    updatedAt: r.updatedAt,
  };
}

export async function whoami(account: string): Promise<WhoAmI> {
  return callTool<WhoAmI>(await linear(account), "whoami");
}

/** Issues assigned to the account's user in one state type, all pages. */
export async function myIssues(account: string, state: string): Promise<Issue[]> {
  const client = await linear(account);
  const out: Issue[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const res = await callTool<{ issues: RawIssue[]; hasNextPage: boolean; cursor?: string }>(
      client,
      "list_issues",
      { assignee: "me", state, limit: 100, orderBy: "updatedAt", fields: FIELDS, ...(cursor ? { cursor } : {}) },
    );
    out.push(...res.issues.map((r) => toIssue(account, r)));
    if (!res.hasNextPage || !res.cursor) break;
    cursor = res.cursor;
  }
  return out;
}

/** Sub-issues of one issue, whoever they are assigned to. */
export async function issueChildren(account: string, id: string): Promise<Issue[]> {
  const res = await callTool<{ issues: RawIssue[] }>(await linear(account), "list_issues", {
    parentId: id,
    limit: 100,
    fields: FIELDS,
  });
  return res.issues.map((r) => toIssue(account, r));
}

/** Server-side keyword search in one workspace, whoever the issues are assigned to. */
export async function searchIssues(account: string, query: string, limit = 25): Promise<Issue[]> {
  const res = await callTool<{ issues: RawIssue[] }>(await linear(account), "list_issues", {
    query,
    limit,
    orderBy: "updatedAt",
    fields: FIELDS,
  });
  return (res.issues ?? []).map((r) => toIssue(account, r));
}

/** Full description of one issue (list results are truncated). */
export async function issueDetail(account: string, id: string): Promise<Issue> {
  const r = await callTool<RawIssue>(await linear(account), "get_issue", { id });
  return toIssue(account, r);
}

/** Move an issue to a workflow state by name or type, e.g. "started". */
export async function setIssueState(account: string, id: string, state: string): Promise<void> {
  await callTool(await linear(account), "save_issue", { id, state });
}
