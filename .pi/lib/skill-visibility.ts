/**
 * Which skills the model is told about. Pi lists every skill's name and description in the system prompt on every request;
 * a skill you rarely want picked automatically can be hidden from that list. It stays installed and `/skill:name` still
 * runs it. The choice is kept in DAVE's own `dave.json` (`skills.hide`), so no skill file is edited, `skills update`
 * cannot undo it, and other agents that share `~/.agents/skills` are not affected.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { agentDir } from "./connections/files.ts";

/** The part of a loaded skill this module needs. */
export interface SkillEntry { name: string; description?: string; filePath?: string; baseDir?: string }

const file = (dir: string): string => path.join(dir, "dave.json");

/** The hidden skill names from dave.json; nothing hidden when the file or key is missing or unreadable. */
export function readHidden(dir: string = agentDir()): string[] {
  try {
    const hide = (JSON.parse(readFileSync(file(dir), "utf8")) as { skills?: { hide?: unknown } }).skills?.hide;
    return Array.isArray(hide) ? hide.filter((n): n is string => typeof n === "string") : [];
  } catch { return []; }
}

/** Saves the hidden names, keeping every other key in dave.json. Written to a temporary file first, so a crash cannot leave half a file. */
export function writeHidden(names: string[], dir: string = agentDir()): void {
  let current: Record<string, unknown> = { version: 1 };
  if (existsSync(file(dir))) {
    try { current = JSON.parse(readFileSync(file(dir), "utf8")) as Record<string, unknown>; }
    catch { throw new Error("Repair dave.json before changing skill visibility."); }
  }
  const object = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === "object" && !Array.isArray(value);
  if (!object(current) || (current.skills !== undefined && !object(current.skills)))
    throw new Error("Repair dave.json before changing skill visibility.");
  const skills = current.skills ?? {};
  const next = { ...current, skills: { ...skills, hide: [...new Set(names)].sort() } };
  mkdirSync(dir, {recursive: true, mode: 0o700});
  const temp = `${file(dir)}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, {mode: 0o600, flag: "wx"});
  renameSync(temp, file(dir));
}

/** Removes the hidden skills from pi's list in place (pi builds the prompt from it afterwards). Returns how many were removed. */
export function hideFrom(skills: SkillEntry[] | undefined, hide: string[]): number {
  if (!Array.isArray(skills) || !hide.length) return 0;
  let removed = 0;
  for (let i = skills.length - 1; i >= 0; i--) if (hide.includes(skills[i].name)) { skills.splice(i, 1); removed++; }
  return removed;
}

/** Name and description from a SKILL.md's front matter (single-line values, as DAVE's own skills use). */
function frontMatter(file: string): { name: string; description: string } | undefined {
  try {
    const head = readFileSync(file, "utf8").split(/^---\s*$/m)[1] ?? "";
    const value = (key: string): string => (head.match(new RegExp(`^${key}:\\s*(.+?)\\s*$`, "m"))?.[1] ?? "").replace(/^(["'])(.*)\1$/, "$2");
    const name = value("name");
    return name ? { name, description: value("description") } : undefined;
  } catch { return undefined; }
}

/**
 * DAVE bundles its own skills, but pi lists the first copy it finds by name, and a copy in ~/.agents/skills beats the bundled one
 * without a warning. Point such an entry back at the bundled folder, so DAVE behaves the same on every machine. `bundled` are the
 * folders from package.json. Returns how many entries were repointed.
 */
export function preferBundled(skills: SkillEntry[] | undefined, bundled: string[]): number {
  if (!Array.isArray(skills)) return 0;
  let changed = 0;
  for (const dir of bundled) {
    const own = frontMatter(path.join(dir, "SKILL.md"));
    const entry = own && skills.find(x => x.name === own.name);
    if (!own || !entry || entry.filePath?.startsWith(`${dir}${path.sep}`)) continue;
    entry.filePath = path.join(dir, "SKILL.md");
    entry.baseDir = dir;
    entry.description = own.description;
    changed++;
  }
  return changed;
}

/** The skill folders DAVE bundles, as absolute paths, from package.json. */
export function bundledSkillDirs(root: string): string[] {
  try {
    const list = (JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { pi?: { skills?: string[] } }).pi?.skills ?? [];
    return list.map(p => path.resolve(root, p)).filter(d => existsSync(path.join(d, "SKILL.md")));
  } catch { return []; }
}

const USAGE = "/dave skills | hide NAME... | show NAME...";

/** `/dave skills ...`: what is listed to the model and what it costs; hide or show by name. Returns the text to show. */
export function skillsCommand(words: string[], loaded: SkillEntry[], dir: string = agentDir()): string {
  const [sub = "list", ...names] = words;
  const hidden = readHidden(dir);
  if (sub === "list") {
    const size = (s: SkillEntry): number => s.name.length + (s.description?.length ?? 0);
    const rows = [...loaded].sort((a, b) => size(b) - size(a)).map(s => `${hidden.includes(s.name) ? "hidden " : "listed "} ${String(size(s)).padStart(4)}  ${s.name}`);
    const listed = loaded.filter(s => !hidden.includes(s.name));
    return [`${listed.length} skills are listed to the model (about ${listed.reduce((n, s) => n + size(s) + 120, 0)} characters); ${hidden.length} hidden.`, ...rows, "Hidden skills still run with /skill:NAME.", `Usage: ${USAGE}`].join("\n");
  }
  if (sub !== "hide" && sub !== "show") return `Usage: ${USAGE}`;
  if (!names.length) return `Name at least one skill. Usage: ${USAGE}`;
  const unknown = sub === "hide" ? names.filter(n => !loaded.some(s => s.name === n)) : [];
  if (unknown.length) return `Not installed: ${unknown.join(", ")}. Nothing changed. Run /dave skills to see the names.`;
  writeHidden(sub === "hide" ? [...hidden, ...names] : hidden.filter(n => !names.includes(n)), dir);
  return `${sub === "hide" ? "Hidden" : "Listed again"}: ${names.join(", ")}. Takes effect from the next prompt.`;
}
