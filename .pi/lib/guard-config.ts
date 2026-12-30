// The guard's configuration: what guard.jsonc may say, how it is read and checked, and the types
// the decision logic works on, extracted from .pi/extensions/guard.ts so both are readable alone.
import { readFileSync, statSync, writeFileSync, mkdirSync, chmodSync, rmSync } from "node:fs";
import os from "node:os";
import { isDeepStrictEqual } from "node:util";
import path from "node:path";
import { globRe, type Span } from "./guard-command.ts";
import { validPattern, type GuardPattern } from "./guard-pattern.ts";
import { MODEL_DEFAULTS, type ModelSettings } from "./guard-models.ts";

export type Mode = "allow" | "ask" | "never" | "check";
/** The dial names in force for the current implementation. */
export type Dial = "ask-before-everything" | "ask-before-changes" | "ask-before-anything-leaves" | "trust-the-model" | "dave-take-the-wheel";
export type JudgeLink = { url: string; model: string; apiKey: string; from: string };
export type JudgeRules = { policy: string[]; allowAt: number; timeoutMs: number; coldStartMs: number; ifUnavailable: Mode; maxVerdict: "ask" | "never" };
export type Judge = JudgeLink & JudgeRules;

/** One rule from the config file. n is its place in the file (0 = a session-only pattern). */
export type Rule = {
  pattern?: GuardPattern;
  command?: string[];
  exact?: boolean;
  file?: string[];
  tool?: string[];
  access: "write" | "read" | "any";
  mode: Mode;
  why: string;
  n: number;
  /** A short hash of what it matches plus its mode, so a saved approval can name the rule it excepts. */
  id: string;
  /** Where it comes from when that isn't the policy file (this session's task rules). */
  from?: string;
};

// models: the per-user reviewer settings (guard-models.json), never from the project file.
export type Config = {
  dial: Dial;
  rules: Rule[];
  otherCommands?: Mode;
  outsideThisFolder: Mode;
  readOutsideThisFolder: Mode;
  /** Running the project's own code (tests, builds, scripts, literal inline code); unset keeps the dial's answer. */
  projectCode?: Mode;
  installedSkills: "allow" | "ask";
  readOnlyCommands: "allow" | "ask";
  destructiveTools: Mode;
  noOneToAsk: "allow" | "never";
  compoundCommands: "each-step" | "whole";
  judgeRules: JudgeRules;
  judge?: Judge;
  models: ModelSettings;
  source: string;
};

// rule: the rule that decided, if one did. hits: the parts of the command (or path) that made it decide.
// steps: for a shell line, how each simple command in it was decided (the strictest one decides the line).
// dynamic: why part of a shell line is only decided when it runs ($G push, eval, text piped into sh).
export type Decision = { mode: Mode; why: string; source: string; key: string; capped?: boolean; rule?: Rule; hits?: Span[]; steps?: StepDecision[]; dynamic?: string; personOnly?: boolean; effect?: import("./guard-effects.ts").EffectFacts; /** Numbers of every never rule that decided or would have decided this call — the rules a typed RUN may override once. */ nevers?: number[] };
export type StepDecision = Span & { text: string; mode: Mode; why: string; source: string; rule?: Rule; personOnly?: boolean; effect?: import("./guard-effects.ts").EffectFacts };
/** How strict each mode is: the strictest step of a shell line decides it. */
export const STRICTNESS: Record<Mode, number> = { allow: 0, check: 1, ask: 2, never: 3 };

export const CONFIG_NAME = ".pi/guard.jsonc";
export const AGENT_DIR = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
export const JUDGE_FILE = path.join(AGENT_DIR, "guard-judge.json");
export const MODELS_FILE = path.join(AGENT_DIR, "guard-models.json");
export const USER_CONFIG = path.join(AGENT_DIR, "guard.jsonc");
export const USER_SOURCE = "~/.pi/agent/guard.jsonc";
export const JUDGE_DEFAULTS: JudgeRules = { policy: [], allowAt: 0.8, timeoutMs: 8000, coldStartMs: 30000, ifUnavailable: "ask", maxVerdict: "never" };
export const MODES = ["allow", "ask", "never", "check"];
export const DIALS = ["ask-before-everything", "ask-before-changes", "ask-before-anything-leaves", "trust-the-model", "dave-take-the-wheel"];
/** What each dial does, in a few words, for the "Turn the dial" card. */
export const DIAL_HELP: Record<Dial, string> = {
  "ask-before-everything": "ask before every tool call, even reading a file",
  "ask-before-changes": "ask before commands, file edits and MCP tools that aren't read-only",
  "ask-before-anything-leaves": "only the rules below (recommended)",
  "trust-the-model": "eligible checks may go to a model. Explicit asks and prohibitions still apply",
  "dave-take-the-wheel": "AUTONOMOUS: unmatched calls may run automatically. Explicit asks and prohibitions still apply",
};

/** Legacy dials that support the reviewer for eligible checks. */
export const isTrusting = (dial: Dial): boolean => dial === "trust-the-model" || dial === "dave-take-the-wheel";

export const list = (v: unknown) => (v === undefined ? undefined : (Array.isArray(v) ? v : [v]).map(String).filter(Boolean));
export const cleanUrl = (u: string) => u.trim().replace(/\/+$/, "").replace(/\/v1\/systemone$/, "").replace(/\/v1$/, "");

export function linkFrom(j: { url?: string; model?: string; apiKey?: string }, from: string): JudgeLink {
  const key = String(j.apiKey || "");
  return { url: cleanUrl(String(j.url)), model: String(j.model || "clef:27b"), apiKey: key.startsWith("$") ? process.env[key.slice(1)] || "" : key, from };
}
export function readJudgeFile(): JudgeLink | undefined {
  try {
    const j = JSON.parse(readFileSync(JUDGE_FILE, "utf8"));
    return String(j.url || "").trim() ? linkFrom(j, "~/.pi/agent/guard-judge.json") : undefined;
  } catch {
    return undefined;
  }
}
export function saveJudgeFile(link: { url: string; model: string; apiKey: string } | undefined): void {
  if (!link) return rmSync(JUDGE_FILE, { force: true });
  mkdirSync(AGENT_DIR, { recursive: true });
  writeFileSync(JUDGE_FILE, JSON.stringify(link, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  if (process.platform !== "win32") chmodSync(JUDGE_FILE, 0o600);
}
export const mtimeOf = (f: string): number => { try { return statSync(f).mtimeMs; } catch { return -1; } };
/** Changes whenever a file does: file times are coarse, so two quick writes can share one; the size tells them apart. */
export const stampOf = (f: string): string => { try { const s = statSync(f); return `${s.mtimeMs}:${s.size}`; } catch { return ""; } };

// ---------- reading guard.jsonc ----------
// JSON with comments and trailing commas, the way VS Code edits it.
export function parseJsonc(text: string): unknown {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      const start = i;
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++;
      out += text.slice(start, i + 1);
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      out += text.slice(i, end < 0 ? text.length : end + 2).replace(/[^\n]/g, " ");
      i = end < 0 ? text.length : end + 1;
    } else out += c;
  }
  // Drop trailing commas before } or ], outside strings only: "a, ]" inside a rule's text stays as it is.
  let clean = "";
  for (let i = 0; i < out.length; i++) {
    const c = out[i];
    if (c === '"') {
      const start = i;
      for (i++; i < out.length && out[i] !== '"'; i++) if (out[i] === "\\") i++;
      clean += out.slice(start, i + 1);
      continue;
    }
    if (c === ",") {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j])) j++;
      if (out[j] === "}" || out[j] === "]") continue;
    }
    clean += c;
  }
  return JSON.parse(clean);
}

/**
 * The policy files that exist for a folder: its own, and the user's. A folder's own file replaces the user's one there (they are
 * never merged), so a rule saved to the user's file does not apply in a folder that has its own.
 */
export function policyFiles(cwd: string): { project?: string; user?: string } {
  const project = path.join(cwd, CONFIG_NAME);
  return { project: mtimeOf(project) >= 0 ? project : undefined, user: mtimeOf(USER_CONFIG) >= 0 ? USER_CONFIG : undefined };
}

/** Adds a rule (already as JSON) at the top of the "rules" array of a policy file, keeping its comments. Throws with a plain reason. */
export function insertRule(file: string, saved: string, comment?: string): void {
  const text = readFileSync(file, "utf8");
  const problems: string[] = [];
  validate(parseJsonc(text) as Record<string, unknown>, problems);
  if (problems.length) throw new Error("Fix the existing configuration errors first.");
  const at = /^([ \t]*)"rules"[ \t]*:[ \t]*\[[ \t]*\r?\n/m.exec(text);
  if (!at) throw new Error('Cannot find the rules array.');
  const after = text.slice(at.index + at[0].length);
  const hasRules = ((parseJsonc(text) as { rules?: unknown[] }).rules ?? []).length > 0;
  const indent = at[1] + "  ";
  const body = comment ? `${indent}${comment}\n${indent}${saved}` : `${indent}${saved}`;
  writeFileSync(file, text.slice(0, at.index + at[0].length) + `\n${body}${hasRules ? "," : ""}\n` + after);
}

/** The policy file in effect for a folder (the one a saved setting must go to, or it would not apply there); throws when there is none. */
export function effectiveFile(cwd: string): string {
  const files = policyFiles(cwd);
  const file = files.project ?? files.user;
  if (!file) throw new Error(`there is no ${CONFIG_NAME} or ${USER_SOURCE} to save in`);
  return file;
}
/** Where a setting saved for this folder lands, as the words used in messages. */
export const savedWhere = (cwd: string): string => (policyFiles(cwd).project || !policyFiles(cwd).user ? CONFIG_NAME : USER_SOURCE);
export const SCOPE_SESSION = "This session", SCOPE_PROJECT = "This project", SCOPE_EVERYWHERE = "Everywhere";

/** A stable id for a rule: a short hash of what it matches plus its mode. Editing the rule makes a new id. */
export function ruleId(rule: Omit<Rule, "id" | "n">): string {
  return ruleHash(JSON.stringify({ c: rule.command, e: rule.exact, f: rule.file, t: rule.tool, a: rule.access, m: rule.mode, p: rule.pattern }));
}
/** FNV-1a, eight hex digits: stable, short, and good enough for naming rules and approvals. */
export function ruleHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
}

export function validate(raw: Record<string, unknown>, problems: string[]): Omit<Config, "source"> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("the file should hold one { ... } block");
  const mode = (v: unknown, where: string, fallback: Mode): Mode => {
    if (v === undefined) return fallback;
    if (MODES.includes(String(v))) return v as Mode;
    problems.push(`${where}: "${v}" isn't allow, ask, never or check; using "${fallback}"`);
    return fallback;
  };
  let dial = (raw.dial ?? "ask-before-anything-leaves") as Dial;
  if (!DIALS.includes(dial)) {
    problems.push(`dial: "${raw.dial}" isn't one of ${DIALS.join(", ")}; using ask-before-changes`);
    dial = "ask-before-changes";
  }
  const rules: Rule[] = [];
  (Array.isArray(raw.rules) ? raw.rules : []).forEach((r: Record<string, unknown>, i: number) => {
    const n = i + 1;
    const command = list(r?.command), file = list(r?.file), tool = list(r?.tool);
    const pattern = validPattern(r?.pattern) ? r.pattern : undefined;
    const kinds = [command, file, tool, pattern].filter(Boolean).length;
    if (kinds !== 1) return problems.push(`rule ${n}: needs exactly one of "command", "file", "tool" or "pattern"; skipped`);
    let ruleMode = r.mode as Mode;
    if (!MODES.includes(String(r.mode))) {
      problems.push(`rule ${n}: "mode" should be allow, ask, never or check, not "${r.mode ?? ""}"; asking to be safe`);
      ruleMode = "ask";
    }
    // A misspelled "access" on a never rule is read as "any": a typo must not quietly open reading.
    const fallbackAccess = r.access !== undefined && ruleMode === "never" ? "any" : "write";
    const access = (["write", "read", "any"].includes(String(r.access)) ? r.access : fallbackAccess) as Rule["access"];
    if (r.access !== undefined && access !== r.access) problems.push(`rule ${n}: "access" must be write, read or any; using ${fallbackAccess}`);
    const what = pattern ? `use ${pattern.tool} matching ${pattern.glob}` : command ? `run ${command.join(" / ")}` : file ? `${access === "read" ? "read" : "change"} ${file.join(" / ")}` : `use ${tool!.join(" / ")}`;
    const base = { pattern, command, exact: r.exact === true && !!command, file, tool, access, mode: ruleMode, why: String(r.why || what) };
    rules.push({ ...base, id: ruleId(base), n });
  });
  if (!Array.isArray(raw.rules)) problems.push(`"rules" should be a list in [ ... ]; no rules loaded`);
  if (raw.installedSkills !== undefined && raw.installedSkills !== "allow" && raw.installedSkills !== "ask") problems.push(`installedSkills: "${raw.installedSkills}" isn't allow or ask; using "allow"`);
  if (raw.readOnlyCommands !== undefined && raw.readOnlyCommands !== "allow" && raw.readOnlyCommands !== "ask") problems.push(`readOnlyCommands: "${raw.readOnlyCommands}" isn't allow or ask; using "allow"`);
  if (raw.compoundCommands !== undefined && raw.compoundCommands !== "each-step" && raw.compoundCommands !== "whole") problems.push(`compoundCommands: "${raw.compoundCommands}" isn't each-step or whole; using "whole"`);
  const noOne = raw.noOneToAsk === "allow" ? "allow" : "never";
  if (noOne === "allow") problems.push(`noOneToAsk: "allow" isn't supported (with nobody to answer, an approval is never assumed), so those calls are blocked`);
  // Connections are per user now. Say so instead of silently ignoring what an older file still holds.
  if (raw.explainer !== undefined) problems.push(`explainer: ignored here; it is a per-user setting now (/guard models explainer provider/model)`);
  const j = (raw.judge && typeof raw.judge === "object" ? raw.judge : {}) as Record<string, unknown>;
  const ifUnavailable = mode(j.ifUnavailable, "judge.ifUnavailable", "ask");
  if (ifUnavailable === "allow") problems.push(`judge.ifUnavailable: "allow" isn't supported (a judge that can't answer can't approve anything), so it asks you instead`);
  if (j.maxVerdict !== undefined && j.maxVerdict !== "ask" && j.maxVerdict !== "never") {
    problems.push(`judge.maxVerdict: "${j.maxVerdict}" should be "ask" or "never"; using "never"`);
  }
  const timeoutMs = Number(j.timeoutMs) > 0 ? Number(j.timeoutMs) : JUDGE_DEFAULTS.timeoutMs;
  const judgeRules: JudgeRules = {
    policy: list(j.policy) || [],
    allowAt: Number.isFinite(Number(j.allowAt ?? NaN)) ? Math.min(1, Math.max(0, Number(j.allowAt))) : 0.8,
    timeoutMs,
    // A cold call loads the model first, so it gets longer. Never shorter than timeoutMs.
    coldStartMs: Math.max(timeoutMs, Number(j.coldStartMs) > 0 ? Number(j.coldStartMs) : JUDGE_DEFAULTS.coldStartMs),
    ifUnavailable: ifUnavailable === "never" ? "never" : "ask",
    // The strictest answer the judge may give. "ask" turns its "never" into a question for you.
    maxVerdict: j.maxVerdict === "ask" ? "ask" : "never",
  };
  if (String(j.url || "").trim()) problems.push(`judge.url: ignored here; the judge's connection is per user (/guard judge setup)`);
  return {
    dial,
    rules,
    otherCommands: raw.otherCommands === undefined ? undefined : mode(raw.otherCommands, "otherCommands", "ask"),
    judgeRules,
    outsideThisFolder: mode(raw.outsideThisFolder, "outsideThisFolder", "ask"),
    readOutsideThisFolder: mode(raw.readOutsideThisFolder, "readOutsideThisFolder", "ask"),
    projectCode: raw.projectCode === undefined ? undefined : mode(raw.projectCode, "projectCode", "ask"),
    installedSkills: raw.installedSkills === "ask" ? "ask" : "allow",
    readOnlyCommands: raw.readOnlyCommands === "ask" ? "ask" : "allow",
    destructiveTools: mode(raw.destructiveTools, "destructiveTools", "ask"),
    noOneToAsk: noOne,
    compoundCommands: raw.compoundCommands === "each-step" ? "each-step" : "whole",
    models: MODEL_DEFAULTS,
  };
}

// ---------- matching ----------
/** Does a file rule's pattern name this path? Judged as written and by where it really leads (symlinks). */
export function fileMatches(pattern: string, target: string, cwd: string): boolean {
  const flags = process.platform === "win32" ? "i" : "";
  const slash = (s: string) => s.replaceAll("\\", "/").replace(/\/+$/, "");
  const abs = slash(target);
  let p = slash(pattern.trim());
  if (!p.includes("/")) return abs.split("/").some((part) => globRe(p, flags).test(part));
  if (p.startsWith("~/")) p = slash(os.homedir()) + p.slice(1);
  else if (!path.isAbsolute(p)) p = slash(path.resolve(cwd, p));
  return globRe(p, flags).test(abs) || globRe(p + "/**", flags).test(abs);
}

// A tool rule names a tool. MCP tools ("mcp__<server>__<tool>") are named with their server,
// "server__tool" or "mcp__server__*", so a rule for "write_file" never covers every server's write_file.
export function toolMatches(pattern: string, name: string): boolean {
  const re = globRe(pattern.replace(/[^A-Za-z0-9_*?]/g, "_"));
  return re.test(name) || (name.startsWith("mcp__") && re.test(name.slice("mcp__".length)));
}

// Switch "dial" and "otherCommands" in guard.jsonc, keeping its comments.
export function setDial(file: string, dial: Dial): void {
  const text = readFileSync(file, "utf8");
  const before = parseJsonc(text) as Record<string, unknown>;
  if (before.dial === dial) return;
  // A policy can occupy one line. Verify that a match was a real top-level setting
  // before writing, since comments and nested objects can also contain "dial".
  const expected = {...before, dial};
  const pattern = Object.hasOwn(before, "dial") ? /"dial"\s*:\s*"[a-z-]*"/g : /\{/g;
  for (const match of text.matchAll(pattern)) {
    const value = match[0] === "{" ? `{\n  "dial": "${dial}",` : `"dial": "${dial}"`;
    const next = text.slice(0, match.index) + value + text.slice(match.index + match[0].length);
    try { if (!isDeepStrictEqual(parseJsonc(next), expected)) continue; }
    catch { continue; }
    writeFileSync(file, next);
    return;
  }
  throw new Error("Could not locate the approval level in the policy. The file was left intact.");
}

export function setOtherCommands(file: string, value: Mode | undefined): void {
  let text = readFileSync(file, "utf8");
  const line = /^([ \t]*)(\/\/[ \t]*)?"otherCommands"[ \t]*:[ \t]*"[a-z]*"[ \t]*,?/m;
  const want = value ? `"otherCommands": "${value}",` : `// "otherCommands": "check",`;
  if (line.test(text)) text = text.replace(line, (_m, indent) => indent + want);
  else text = text.replace(/^([ \t]*)"outsideThisFolder"/m, (_m, indent) => `${indent}${want}\n${indent}"outsideThisFolder"`);
  writeFileSync(file, text);
}
