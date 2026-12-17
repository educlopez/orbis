export const C = {
  bg: "#0b0d12",
  panel: "#11141b",
  line: "#232836",
  dim: "#6b7280",
  muted: "#9ca3af",
  text: "#e5e7eb",
  bright: "#f9fafb",
  accent: "#a5b4fc",
  accentBg: "#312e81",
  green: "#86efac",
  yellow: "#fde68a",
  orange: "#fdba74",
  red: "#fca5a5",
  blue: "#93c5fd",
  selBg: "#1c2130",
};

export type Key = {
  name: string;
  sequence: string;
  ctrl: boolean;
  meta: boolean;
  shift: boolean;
  number?: boolean;
};

export const pad = (s: string, n: number) =>
  n <= 0 ? "" : s.length > n ? s.slice(0, Math.max(0, n - 1)) + "…" : s.padEnd(n);

export const shortDate = (iso: string) =>
  iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "2-digit" }) : "";

export const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** Linear priority: 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
export function priorityMark(p: number): { text: string; fg: string; label: string } {
  switch (p) {
    case 1:
      return { text: "!!!", fg: C.red, label: "Urgent" };
    case 2:
      return { text: "▮▮▮", fg: C.orange, label: "High" };
    case 3:
      return { text: "▮▮▯", fg: C.yellow, label: "Medium" };
    case 4:
      return { text: "▮▯▯", fg: C.muted, label: "Low" };
    default:
      return { text: "···", fg: C.line, label: "No priority" };
  }
}

/**
 * Apply a key to a one-line text field. Returns the new value, or null when
 * the key is not an edit (so the caller can handle enter, esc and the rest).
 */
export function editText(value: string, key: Key): string | null {
  if (key.name === "backspace") return value.slice(0, -1);
  if (key.ctrl && key.name === "u") return "";
  if (key.ctrl && key.name === "w") return value.replace(/\S+\s*$/, "");
  if (key.ctrl || key.meta) return null;
  const s = key.sequence ?? "";
  // Printable text only; pasted text arrives as one multi-character sequence.
  if (s && !/[\x00-\x1f\x7f]/.test(s)) return value + s;
  return null;
}

/**
 * Markdown cleaned for the terminal renderer: HTML tags go (Linear and GitHub
 * embed them), images become "[image]", extra blank lines collapse.
 */
export function termMarkdown(md: string): string {
  return md
    .replace(/<[^>]+>/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "[image]")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Markdown to plain lines for the details pane. */
export function plainText(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, (m) => m.replace(/```\w*/g, ""))
    .replace(/<[^>]+>/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "[image]")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** Tab name at a given length: full, first letters, or none (number only). */
export const tabLabel = (v: string, size: number) => (size >= v.length ? ` ${v}` : size > 0 ? ` ${v.slice(0, size)}` : "");

/** Drop key hints from the end until the row fits; ? help always stays. */
export function fitHints(hints: Array<[string, string]>, width: number): Array<[string, string]> {
  const len = (h: Array<[string, string]>) => h.reduce((n, [k, l]) => n + k.length + l.length + 4, 0);
  const out = [...hints];
  while (out.length > 1 && len(out) > width) {
    const help = out.findIndex(([k]) => k === "?");
    out.splice(help === out.length - 1 ? out.length - 2 : out.length - 1, 1);
  }
  return out;
}
