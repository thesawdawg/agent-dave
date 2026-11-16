/**
 * Which skills the model is told about. Pi lists every skill's name and description in the system prompt on every request;
 * a skill you rarely want picked automatically can be hidden from that list. It stays installed and `/skill:name` still
 * runs it. The choice is kept in DAVE's own `dave.json` (`skills.hide`), so no skill file is edited, `skills update`
 * cannot undo it, and other agents that share `~/.agents/skills` are not affected.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { agentDir } from "./connections/files.ts";

/** The part of a loaded skill this module needs. */
export interface SkillEntry { name: string; description?: string }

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
  if (existsSync(file(dir))) current = JSON.parse(readFileSync(file(dir), "utf8")) as Record<string, unknown>;
  const skills = (current.skills && typeof current.skills === "object" ? current.skills : {}) as Record<string, unknown>;
  const next = { ...current, skills: { ...skills, hide: [...new Set(names)].sort() } };
  const temp = `${file(dir)}.tmp`;
  writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(temp, file(dir));
}

/** Removes the hidden skills from pi's list in place (pi builds the prompt from it afterwards). Returns how many were removed. */
export function hideFrom(skills: SkillEntry[] | undefined, hide: string[]): number {
  if (!Array.isArray(skills) || !hide.length) return 0;
  let removed = 0;
  for (let i = skills.length - 1; i >= 0; i--) if (hide.includes(skills[i].name)) { skills.splice(i, 1); removed++; }
  return removed;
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
