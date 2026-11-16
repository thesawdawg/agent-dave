/**
 * Plain-language help around guard patterns, for people who don't write wildcards: the choices offered for a call,
 * what a pattern means in words, which real files it would cover, and a heads-up when it is broad. It only describes;
 * what a pattern does is still decided by guard-pattern.ts.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { globMatches, patternMatches, simpleWords, validPattern, type GuardPattern } from "./guard-pattern.ts";

export type PatternChoice = { label: string; glob: string };

/** Programs that only look at files: a pattern may widen their file argument. */
const READS = new Set(["cat", "head", "tail", "less", "more", "wc", "stat", "file", "ls", "grep", "rg", "diff", "sort", "uniq", "nl", "du"]);
/** Programs that change or delete files: a wildcard for them gets a warning, and the narrow choice is the recommended one. */
const CHANGES = new Set(["rm", "mv", "cp", "touch", "mkdir", "chmod", "chown", "truncate", "shred", "dd"]);
const quote = (word: string): string => (/\s/.test(word) ? `"${word}"` : word);
const here = (dir: string): string => (dir === "." || dir === "" ? "this folder" : `\`${dir}\``);
const isDirectory = (p: string): boolean => { try { return statSync(p).isDirectory(); } catch { return false; } };

/** True for folders no pattern should offer as a ceiling: the root, a top-level folder such as /home, or your own home folder and above. */
function tooBroad(dir: string): boolean {
  const home = os.homedir();
  return dir === path.sep || dir.split(path.sep).filter(Boolean).length < 2 || dir === home || home.startsWith(dir + path.sep);
}

/**
 * The rungs above one path operand, narrowest first: the file type in its folder, anything directly in its folder, then
 * anything under each folder above it, up to a ceiling (your project folder when the path is inside it, otherwise a folder
 * that isn't your home or a top-level one). `deep` is false for programs and tools that change files: they stop at the first folder.
 * Globs are written the way the operand was: absolute stays absolute, relative stays relative.
 */
function ladder(operand: string, cwd: string, deep: boolean): Array<{ label: string; glob: string; type?: boolean }> {
  const abs = path.resolve(cwd, operand);
  const absolute = path.isAbsolute(operand);
  const inside = abs === cwd || abs.startsWith(cwd + path.sep);
  const isDir = operand.endsWith("/") || isDirectory(abs);
  const show = (dir: string, tail: string): string => {
    if (absolute) return dir === path.sep ? `${path.sep}${tail}` : `${dir}/${tail}`;
    const rel = path.relative(cwd, dir);
    return rel ? `${rel}/${tail}` : tail;
  };
  const name = (dir: string): string => (absolute ? `\`${dir}\`` : here(path.relative(cwd, dir) || "."));
  const parent = path.dirname(abs);
  const extension = isDir ? "" : path.extname(abs);
  const out: Array<{ label: string; glob: string; type?: boolean }> = [];
  if (extension) out.push({ label: `Any ${extension} file in ${name(parent)}`, glob: show(parent, `*${extension}`), type: true });
  out.push({ label: `Anything directly in ${name(parent)}`, glob: show(parent, "*") });
  if (!deep) return out;
  // In the project folder itself, the next rung up is the whole project; otherwise climb one folder at a time.
  let dir = inside && parent === cwd ? cwd : path.dirname(parent);
  for (let rungs = 0; rungs < 3; rungs++) {
    if (inside ? !(dir === cwd || dir.startsWith(cwd + path.sep)) : tooBroad(dir)) break;
    out.push({ label: `Anything under ${name(dir)}, in every folder below it`, glob: show(dir, "**") });
    if (inside && dir === cwd) break;
    const up = path.dirname(dir);
    if (up === dir || up === parent) break;
    dir = up;
  }
  return out;
}

/**
 * The ways to widen one call, narrowest first: only this call, the same kind of file in its folder, anything in its folder,
 * then anything under each folder above it (see ladder). The first is always the call itself. Shell commands are widened
 * only for the programs listed above, and only in their last path argument; programs that change files get no "everything
 * under" rungs.
 */
export function patternChoices(tool: string, input: Record<string, unknown>, cwd: string): PatternChoice[] {
  const words = tool === "bash" ? simpleWords(String(input.command ?? "")) : undefined;
  if (tool === "bash" && !words) return [];
  const exactGlob = words ? words.map(quote).join(" ") : String(input.path ?? "");
  if (!exactGlob) return [];
  const program = words ? path.basename(words[0]) : "";
  const changes = tool === "edit" || tool === "write" || CHANGES.has(program);
  const choices: Array<PatternChoice & { type?: boolean }> = [{ label: `Only this exact ${tool === "bash" ? "command" : "file"}`, glob: exactGlob }];

  let operand = typeof input.path === "string" ? input.path : "";
  if (words) {
    const last = words.length - 1, word = words[last];
    operand = last >= 1 && (READS.has(program) || CHANGES.has(program)) && !word.startsWith("-") && !/[?*\[\]]/.test(word) && (word.includes("/") || existsSync(path.resolve(cwd, word))) ? word : "";
  }
  if (operand && !/[?*\[\]]/.test(operand)) {
    const wide = (glob: string): string => (words ? [...words.slice(0, -1), glob].map(quote).join(" ") : glob);
    for (const rung of ladder(operand, cwd, !changes)) choices.push({ label: rung.label, glob: wide(rung.glob), type: rung.type });
  }
  const valid = choices.filter(c => { const p = { tool, glob: c.glob }; return validPattern(p) && patternMatches(p as GuardPattern, tool, input, cwd); });
  // Recommended: a reading command's same-type rung; otherwise the exact call, the safe default.
  const recommended = changes ? valid[0] : valid.find(c => c.type) ?? valid[0];
  return valid.map(c => ({ label: `${c === recommended ? "Recommended: " : ""}${c.label} — ${c.glob}`, glob: c.glob }));
}

/** The exact call as a pattern (every word as written, so it matches only that call), or undefined when it isn't a simple command. */
export function exactGlob(command: string): string | undefined {
  const words = simpleWords(command);
  return words ? words.map(quote).join(" ") : undefined;
}

/** The wildcard part of a path glob in words: "any .md file in `docs`", "anything under `/home/x`, in every folder below it". */
function wildcardWords(glob: string): string {
  const base = path.basename(glob);
  if (base === "**") return `anything under ${here(path.dirname(glob) === "." ? "." : path.dirname(glob))}, in every folder below it`;
  const below = glob.includes("**");
  const star = base.match(/^\*(\.[\w.-]+)?$/);
  if (!star) return `any path matching \`${glob}\``;
  const folder = below ? glob.split("**")[0].replace(/\/$/, "") || "." : path.dirname(glob);
  if (!star[1] && !below) return `anything directly in ${here(folder)}`;
  return `any ${star[1] ? `${star[1]} ` : ""}file in ${here(folder)}${below ? " and every folder below it" : ""}`;
}

/** What a pattern allows or denies, in a sentence. */
export function describePattern(pattern: GuardPattern): string {
  if (pattern.tool !== "bash") {
    const verb = { read: "Read", edit: "Change", write: "Write" }[pattern.tool];
    return /[*?]/.test(pattern.glob) ? `${verb} ${wildcardWords(pattern.glob)}.` : `${verb} only \`${pattern.glob}\`.`;
  }
  const words = simpleWords(pattern.glob) ?? [];
  const [program = "", ...rest] = words;
  const flags = rest.filter(w => w.startsWith("-")), operands = rest.filter(w => !w.startsWith("-"));
  if (!operands.some(w => /[*?]/.test(w))) return `Run exactly \`${pattern.glob}\`, and nothing else.`;
  const on = operands.map(w => (/[*?]/.test(w) ? wildcardWords(w) : `\`${w}\``));
  return `Run \`${program}\`${flags.length ? ` with ${flags.map(f => `\`${f}\``).join(" ")}` : ""}${on.length ? ` on ${on.join(" and ")}` : ""}, and nothing else: no other program, flag or number of arguments.`;
}

/** Files under `dir` (skipping dot-folders, node_modules and anything past a budget), as paths relative to `cwd`. */
function* walk(cwd: string, dir: string, budget: { left: number }, depth = 0): Generator<string> {
  if (depth > 6) return;
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (budget.left-- <= 0) return;
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(cwd, full, budget, depth + 1);
    else yield path.relative(cwd, full);
  }
}

/** Which real files the pattern would cover right now, with up to `limit` examples (as the commands or paths they would be). */
export function previewMatches(pattern: GuardPattern, cwd: string, limit = 4): { wildcard: boolean; count: number; examples: string[] } {
  const words = pattern.tool === "bash" ? simpleWords(pattern.glob) ?? [] : [pattern.glob];
  const index = words.findIndex((w, i) => (pattern.tool === "bash" ? i > 0 && !w.startsWith("-") : true) && /[*?]/.test(w));
  if (index < 0) return { wildcard: false, count: 0, examples: [] };
  const glob = path.resolve(cwd, words[index]);
  const start = path.resolve(cwd, words[index].split(/[*?]/)[0].replace(/[^/]*$/, "") || ".");
  const matches: string[] = [];
  for (const file of walk(cwd, start, { left: 5000 })) if (globMatches(glob, path.resolve(cwd, file))) matches.push(file);
  const written = (file: string): string => (path.isAbsolute(words[index]) ? path.resolve(cwd, file) : file);
  const show = (file: string): string => (pattern.tool === "bash" ? words.map((w, i) => quote(i === index ? written(file) : w)).join(" ") : written(file));
  return { wildcard: true, count: matches.length, examples: matches.slice(0, limit).map(show) };
}

/** A warning when a pattern is wide enough that a mistake would cost something; empty when it is narrow or only denies. */
export function riskNote(pattern: GuardPattern, mode: string, cwd?: string): string {
  if (mode !== "allow" || !/[*?]/.test(pattern.glob)) return "";
  const words = pattern.tool === "bash" ? simpleWords(pattern.glob) ?? [] : [pattern.glob];
  const program = pattern.tool === "bash" ? path.basename(words[0] ?? "") : "";
  const wild = words.find((w, i) => (pattern.tool !== "bash" || i > 0) && /[*?]/.test(w)) ?? "";
  const outside = !!cwd && path.isAbsolute(wild) && !path.resolve(wild.split(/[*?]/)[0]).startsWith(cwd);
  const notes: string[] = [];
  if (CHANGES.has(program)) notes.push(`\`${program}\` changes or deletes files, and this covers many of them. Once saved, DAVE can do that without asking.`);
  else if (pattern.tool === "edit" || pattern.tool === "write") notes.push("This lets DAVE change every matching file without asking.");
  else if (pattern.glob.includes("**")) notes.push("This reaches into every folder below, so it covers more than you can see at a glance.");
  if (outside) notes.push("It is outside the folder you are working in.");
  return notes.join(" ");
}
