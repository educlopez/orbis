// Writes the licenses of every runtime dependency bundled into the binary to stdout.
// usage: bun scripts/notices.ts > THIRD_PARTY_NOTICES
// Walks package.json `dependencies` and their own dependencies and optional
// dependencies (OpenTUI's native packages), as installed in node_modules.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const root = join(import.meta.dir, "..");

type Pkg = { name: string; version: string; license?: string; dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> };

function resolve(name: string, from: string): string | null {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return candidate;
    if (dir === root || dir === dirname(dir)) return null;
  }
}

// Every license, notice and source note a package ships. OpenTUI's native package
// has one per bundled library, among them FFmpeg (LGPL-2.1) and its source note.
const NOTICE_FILE = /^(licen[cs]e|copying|notice|authors|patents)([-._].*)?$|-SOURCE\.md$/i;

function licenseText(dir: string): string | null {
  const files = readdirSync(dir).filter((f) => NOTICE_FILE.test(f)).sort();
  if (!files.length) return null;
  if (files.length === 1) return readFileSync(join(dir, files[0]!), "utf8").trim();
  return files.map((f) => `[${f}]\n\n${readFileSync(join(dir, f), "utf8").trim()}`).join("\n\n");
}

const rootPkg: Pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const seen = new Map<string, { pkg: Pkg; dir: string }>();
const queue: [string, string][] = Object.keys(rootPkg.dependencies ?? {}).map((n) => [n, root]);
const missing: string[] = [];

while (queue.length) {
  const [name, from] = queue.shift()!;
  const dir = resolve(name, from);
  if (!dir) {
    if (!(name in (rootPkg.dependencies ?? {}))) continue; // an optional dependency for another platform
    missing.push(name);
    continue;
  }
  const pkg: Pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const key = `${pkg.name}@${pkg.version}`;
  if (seen.has(key)) continue;
  seen.set(key, { pkg, dir });
  for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) queue.push([dep, dir]);
}

if (missing.length) {
  console.error(`not installed: ${missing.join(", ")}`);
  process.exit(1);
}

const parts = [...seen.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, { pkg, dir }]) => {
  const text = licenseText(dir) ?? `License: ${pkg.license ?? "unknown"} (no license file in the package)`;
  return `${key}\n${"-".repeat(key.length)}\n\n${text}\n`;
});

process.stdout.write(
  `orbis bundles the following packages. Their licenses follow.\n\n${parts.join("\n")}`,
);
