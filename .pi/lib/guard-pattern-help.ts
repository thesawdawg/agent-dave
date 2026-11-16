/**
 * Plain-language help around guard patterns, for people who don't write wildcards: the choices offered for a call,
 * what a pattern means in words, which real files it would cover, and a heads-up when it is broad. It only describes;
 * what a pattern does is still decided by guard-pattern.ts.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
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

/**
 * The ways to widen one call, narrowest first: only this call, the same kind of file in its folder, any file in its
 * folder, any file below it. The first one is always the call itself. Shell commands are widened only for the programs listed
 * above, and only in their last file argument, which must exist.
 */
export function patternChoices(tool: string, input: Record<string, unknown>, cwd: string): PatternChoice[] {
  const words = tool === "bash" ? simpleWords(String(input.command ?? "")) : undefined;
  if (tool === "bash" && !words) return [];
  const exactGlob = words ? words.map(quote).join(" ") : String(input.path ?? "");
  if (!exactGlob) return [];
  const program = words ? path.basename(words[0]) : "";
  const risky = tool === "edit" || tool === "write" || CHANGES.has(program);
  const choices: PatternChoice[] = [{ label: `Only this exact ${tool === "bash" ? "command" : "file"}`, glob: exactGlob }];

  let target = typeof input.path === "string" ? input.path : "";
  if (words) {
    const last = words.length - 1;
    target = last >= 1 && (READS.has(program) || CHANGES.has(program)) && !words[last].startsWith("-") && !/[?*\[\]]/.test(words[last]) && existsSync(path.resolve(cwd, words[last])) ? words[last] : "";
  }
  if (target && !isDirectory(path.resolve(cwd, target)) && !/[?*\[\]]/.test(target)) {
    const parent = path.dirname(target), extension = path.extname(target);
    const wide = (glob: string): string => (words ? [...words.slice(0, -1), glob].map(quote).join(" ") : glob);
    if (extension) choices.push({ label: `${risky ? "" : "Recommended: "}Any ${extension} file in ${here(parent)}`, glob: wide(path.join(parent, `*${extension}`)) });
    choices.push({ label: `Any file in ${here(parent)}`, glob: wide(path.join(parent, "*")) });
    choices.push({ label: `Any file in ${here(parent)} and every folder below it`, glob: wide(path.join(parent, "**", "*")) });
  }
  const valid = choices.filter(c => { const p = { tool, glob: c.glob }; return validPattern(p) && patternMatches(p as GuardPattern, tool, input, cwd); });
  if (valid.length === 1 || risky) valid[0].label = `Recommended: ${valid[0].label}`;
  return valid.map(c => ({ ...c, label: `${c.label} — ${c.glob}` }));
}

/** The wildcard part of a path glob in words: "any .md file in `docs`", "any file in this folder and every folder below it". */
function wildcardWords(glob: string): string {
  const below = glob.includes("**");
  const base = path.basename(glob);
  const star = base.match(/^\*(\.[\w.-]+)?$/);
  if (!star) return `any path matching \`${glob}\``;
  const folder = below ? glob.split("**")[0].replace(/\/$/, "") || "." : path.dirname(glob);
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
  const show = (file: string): string => (pattern.tool === "bash" ? words.map((w, i) => quote(i === index ? file : w)).join(" ") : file);
  return { wildcard: true, count: matches.length, examples: matches.slice(0, limit).map(show) };
}

/** A warning when a pattern is wide enough that a mistake would cost something; empty when it is narrow or only denies. */
export function riskNote(pattern: GuardPattern, mode: string): string {
  if (mode !== "allow" || !/[*?]/.test(pattern.glob)) return "";
  const program = pattern.tool === "bash" ? path.basename((simpleWords(pattern.glob) ?? [""])[0]) : "";
  if (CHANGES.has(program)) return `\`${program}\` changes or deletes files, and this covers many of them. Once saved, DAVE can do that without asking.`;
  if (pattern.tool === "edit" || pattern.tool === "write") return "This lets me change every matching file without asking.";
  if (pattern.glob.includes("**")) return "This reaches into every folder below, so it covers more than you can see at a glance.";
  return "";
}
