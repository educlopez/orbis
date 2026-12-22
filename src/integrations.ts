/** Task trackers people ask about, for "I use something else" in the workspace wizard. */
export const OTHER_TOOLS = ["Jira", "Asana", "Notion", "Trello", "ClickUp", "Shortcut", "Plane", "GitLab", "Height", "Other"] as const;

export const RELEASES_REPO = "educlopez/orbis-releases";
export const SOURCE_REPO = "educlopez/orbis";

/**
 * New-issue page on the source repo, prefilled with a request for one
 * tool. orbis only opens it in the browser; the user decides whether to submit.
 */
export function integrationRequestUrl(tool: string): string {
  const title = `Integration request: ${tool}`;
  const body = [
    `Tool: ${tool}`,
    "",
    "How my team uses it (issues, sub-issues, statuses):",
    "",
    "What orbis should read from it:",
    "",
    "Others who want this: add a thumbs-up reaction to this issue instead of a new one.",
  ].join("\n");
  return `https://github.com/${SOURCE_REPO}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
}
