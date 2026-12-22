import { callTool } from "./mcp.ts";
import { linear } from "./issues.ts";

/** One Linear inbox notification: a comment, a status change, an assignment… */
export type Update = {
  account: string;
  id: string;
  type: string;
  title: string;
  /** Who did what, e.g. "Jorge Ramos commented: …". */
  subtitle: string;
  url: string;
  /** Issue identifier from the URL, e.g. ENG-9275, when the update is about an issue. */
  issueId: string | null;
  createdAt: string;
  read: boolean;
};

type RawNotification = {
  id: string;
  type: string;
  title?: string;
  subtitle?: string;
  url?: string;
  createdAt: string;
  readAt?: string | null;
  archivedAt?: string | null;
  snoozedUntilAt?: string | null;
};

export const issueIdFromUrl = (url: string) => url.match(/\/issue\/([A-Z][A-Z0-9]*-\d+)/)?.[1] ?? null;

/** Unread Linear notifications for an account, newest first. */
export async function unreadUpdates(account: string, limit = 50): Promise<Update[]> {
  const res = await callTool<{ notifications: RawNotification[] }>(await linear(account), "get_notifications", {
    limit,
    unreadOnly: true,
  });
  const now = Date.now();
  return (res.notifications ?? [])
    .filter((n) => !n.archivedAt && !(n.snoozedUntilAt && Date.parse(n.snoozedUntilAt) > now))
    .map((n) => ({
      account,
      id: n.id,
      type: n.type,
      title: n.title ?? "",
      subtitle: n.subtitle ?? "",
      url: n.url ?? "",
      issueId: issueIdFromUrl(n.url ?? ""),
      createdAt: n.createdAt,
      read: !!n.readAt,
    }));
}

export async function markRead(account: string, id: string): Promise<void> {
  await callTool(await linear(account), "mark_notification", { id, read: true });
}
