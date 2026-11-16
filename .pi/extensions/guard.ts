// DAVE's safety interlock: "ask before anything leaves", enforced.
// AGENTS.md asks DAVE to check with you, and a prompt can talk a model out of that.
// This upgrade module checks every tool call before it runs, whatever the model decided.
//
// The rules live in .pi/guard.jsonc, not here: edit that file in VS Code and save.
// It's read again before every tool call, so there's nothing to reload.
// In pi: /guard, /guard test <command>, /guard test-file <path>, /guard off, /guard on.
//
// Rules catch what you expected. For the rest, a rule (or "otherCommands") can say
// mode "check": the call goes to a decision model (Clef, through Ollama's System One API),
// which answers allow, ask or never with a probability for each. See "judge" in guard.jsonc.
// The judge has its own connection, separate from the model DAVE chats with. Set it up in pi
// with /guard judge setup (or ./setup.sh --judge); it's saved to ~/.pi/agent/guard-judge.json.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { yieldToLoadedCopy } from "../lib/single-copy.ts";
import { chmodSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { patternMatches, simpleWords, validPattern, type GuardPattern } from "../lib/guard-pattern.ts";
import { askCard, hiddenCount, plainPrompt, type CardOption, type CodeBlock, type ExplainButton, type QuestionCard } from "../lib/question-card.ts";
import { allowable, baseWord, commandRuleHits, globRe, readOnlyStep, shellSteps, squash, stepRuleHits, withoutComments, type Span, type Step } from "../lib/guard-command.ts";
import { arrayElementSource } from "../lib/jsonc-source.ts";
import { blockedCards, type BlockedCard } from "../lib/blocked-card.ts";
import { EXPLAIN_TIMEOUT_MS, explainCall } from "../lib/command-explainer.ts";
import { GUIDE_TIMEOUT_MS, guidePattern } from "../lib/pattern-guide.ts";
import { describePattern, exactGlob, patternChoices, previewMatches, riskNote } from "../lib/guard-pattern-help.ts";
import { CHECK_TIMEOUT_MS, checkCall } from "../lib/model-check.ts";
import { AUDIT_FILE_NAME, appendAudit, auditText, type AuditEntry } from "../lib/guard-audit.ts";
import { callEntry, layerOfRule, newTrace, type Trace } from "../lib/guard-trail.ts";
import { auditCard, dialCard, judgeCard, noticeCard, statusCard, testCard } from "../lib/guard-cards.ts";
import { accepted, confirmNeeded, describeRisk, modelsCommand, reviewerHint, riskFor, type ModelsView } from "../lib/guard-models-command.ts";
import { MODEL_DEFAULTS, WHEEL, checkersFor, combine, endpointOf, parseModelSettings, pickChecker, readModelSettings, saveModelSettings, type Checker, type ModelSettings } from "../lib/guard-models.ts";
import type { TSchema } from "typebox";
import { activityBoard } from "../lib/activity.ts";
import { PROTECTION_SUMMARY, globMayHitSecret, inSkillRoot, insideProtection, protection, realish } from "../lib/guard-protect.ts";
import { cdTarget, expandHome, shellPaths, toolPaths, type TouchedPath } from "../lib/guard-paths.ts";
import { namesOnlyHere, plainReadOnly } from "../lib/guard-readonly.ts";
import { skillUse } from "../lib/guard-skills.ts";
import os from "node:os";
import path from "node:path";

type Mode = "allow" | "ask" | "never" | "check";
type JudgeLink = { url: string; model: string; apiKey: string; from: string };
type JudgeRules = { policy: string[]; allowAt: number; timeoutMs: number; coldStartMs: number; ifUnavailable: Mode; maxVerdict: "ask" | "never" };
type Judge = JudgeLink & JudgeRules;
type Dial = "ask-before-everything" | "ask-before-changes" | "ask-before-anything-leaves" | "trust-the-model" | "dave-take-the-wheel";
type Rule = { pattern?: GuardPattern; command?: string[]; exact?: boolean; file?: string[]; tool?: string[]; access: "write" | "read" | "any"; mode: Mode; why: string; n: number };
// models: the per-user reviewer settings (guard-models.json), never from the project file.
type Config = { dial: Dial; rules: Rule[]; otherCommands?: Mode; outsideThisFolder: Mode; readOutsideThisFolder: Mode; installedSkills: "allow" | "ask"; readOnlyCommands: "allow" | "ask"; destructiveTools: Mode; noOneToAsk: "allow" | "never"; compoundCommands: "each-step" | "whole"; judgeRules: JudgeRules; judge?: Judge; models: ModelSettings; source: string };
// rule: the rule that decided, if one did. hits: the parts of the command (or path) that made it decide.
// steps: for a shell line, how each simple command in it was decided (the strictest one decides the line).
// dynamic: why part of a shell line is only decided when it runs ($G push, eval, text piped into sh).
type Decision = { mode: Mode; why: string; source: string; key: string; capped?: boolean; rule?: Rule; hits?: Span[]; steps?: StepDecision[]; dynamic?: string };
type StepDecision = Span & { text: string; mode: Mode; why: string; source: string; rule?: Rule };
/** How strict each mode is: the strictest step of a shell line decides it. */
const STRICTNESS: Record<Mode, number> = { allow: 0, check: 1, ask: 2, never: 3 };

const CONFIG = ".pi/guard.jsonc";
/** What Esc does on every approval card: it closes the approval and blocks the call, with no way back. */
const ESC_BLOCKS = "block this call · no rule saved";
// The judge's connection lives outside the repo, next to pi's own models.json, so a key never lands in git.
const AGENT_DIR = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
const JUDGE_FILE = path.join(AGENT_DIR, "guard-judge.json");
// Which model reviews calls, whether the judge is used, who goes first: per user, so a cloned project can't choose them.
const MODELS_FILE = path.join(AGENT_DIR, "guard-models.json");
// The policy for a folder that has no .pi/guard.jsonc of its own. A project file, when there is one, replaces it entirely.
const USER_CONFIG = path.join(AGENT_DIR, "guard.jsonc");
const USER_SOURCE = "~/.pi/agent/guard.jsonc";
const AUDIT_FILE = path.join(AGENT_DIR, AUDIT_FILE_NAME);
const JUDGE_DEFAULTS: JudgeRules = { policy: [], allowAt: 0.8, timeoutMs: 8000, coldStartMs: 30000, ifUnavailable: "ask", maxVerdict: "never" };
// How long Ollama keeps the judge model loaded after a call. Past this, the next call loads it again.
const KEEP_ALIVE_MIN = 30;
// The background warm-up's limit. Ollama drops a half-done load when the caller hangs up,
// so the warm-up waits long enough for a slow CPU-only load to finish; nothing waits on it.
const WARM_UP_MS = 5 * 60_000;
const MODES = ["allow", "ask", "never", "check"];
const DIALS = ["ask-before-everything", "ask-before-changes", "ask-before-anything-leaves", "trust-the-model", "dave-take-the-wheel"];
/** What each dial does, in a few words, for the "Turn the dial" card. */
const DIAL_HELP: Record<Dial, string> = {
  "ask-before-everything": "ask before every tool call, even reading a file",
  "ask-before-changes": "ask before commands, file edits and MCP tools that aren't read-only",
  "ask-before-anything-leaves": "only your rules and settings decide (recommended)",
  "trust-the-model": "a model checks each call that would ask, and can allow it",
  "dave-take-the-wheel": "AUTONOMOUS: never rules ask too, and a model decides them all (built-in protection and the last look stay)",
};
/** Added to what the guard tells the model when it stops a call, so a small model knows where to read why. */
const RULES_HINT = " The guard_rules tool explains the guard's rules and which one applies.";
/** Shown whenever dave-take-the-wheel is chosen or active: it is the least restrictive setting. */
const WHEEL_WARNING = "dave-take-the-wheel is the most autonomous setting. Your never rules (git push, sudo, chmod 777, .git…) stop blocking and become questions that a model answers by itself, so DAVE can do them without asking you whenever that model says yes. That model can be wrong, or misled by text DAVE has read. The built-in protection (secrets, the guard's own files) and the last look (catastrophic commands) still stop it, and with nobody there it's still blocked. Use it for supervised work you can undo, with git as your undo button.";
const SHELLS = new Set(["bash", "powershell"]);
const WRITES = new Set(["write", "edit"]);
const READS = new Set(["read", "grep", "find", "ls"]);
// Tools that never change anything themselves. codemode only runs other tools, and each of those is checked too.
const HARMLESS = new Set([...READS, "codemode", "tool_search", "ask_user_question", "guard_rules"]);

// If guard.jsonc is missing or broken, the guard doesn't switch off. It asks before every change.
const FALLBACK: Omit<Config, "source"> = {
  dial: "ask-before-changes",
  rules: [{ command: ["sudo", "doas", "su"], access: "write", mode: "never", why: "run something as administrator", n: 1 }],
  outsideThisFolder: "ask",
  readOutsideThisFolder: "ask",
  installedSkills: "allow",
  readOnlyCommands: "allow",
  destructiveTools: "ask",
  noOneToAsk: "never",
  compoundCommands: "each-step",
  judgeRules: JUDGE_DEFAULTS,
  models: MODEL_DEFAULTS,
};

// ---------- reading guard.jsonc ----------
// JSON with comments and trailing commas, the way VS Code edits it.
function parseJsonc(text: string): unknown {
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

const list = (v: unknown) => (v === undefined ? undefined : (Array.isArray(v) ? v : [v]).map(String).filter(Boolean));

const cleanUrl = (u: string) => u.trim().replace(/\/+$/, "").replace(/\/v1\/systemone$/, "").replace(/\/v1$/, "");
function linkFrom(j: any, from: string): JudgeLink {
  const key = String(j.apiKey || "");
  return { url: cleanUrl(String(j.url)), model: String(j.model || "clef:27b"), apiKey: key.startsWith("$") ? process.env[key.slice(1)] || "" : key, from };
}
function readJudgeFile(): JudgeLink | undefined {
  try {
    const j = JSON.parse(readFileSync(JUDGE_FILE, "utf8"));
    return String(j.url || "").trim() ? linkFrom(j, "~/.pi/agent/guard-judge.json") : undefined;
  } catch {
    return undefined;
  }
}
function saveJudgeFile(link: { url: string; model: string; apiKey: string } | undefined) {
  if (!link) return rmSync(JUDGE_FILE, { force: true });
  mkdirSync(AGENT_DIR, { recursive: true });
  writeFileSync(JUDGE_FILE, JSON.stringify(link, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  if (process.platform !== "win32") chmodSync(JUDGE_FILE, 0o600);
}
const mtimeOf = (f: string) => { try { return statSync(f).mtimeMs; } catch { return -1; } };
/** Changes whenever a file does: file times are coarse, so two quick writes can share one; the size tells them apart. */
const stampOf = (f: string) => { try { const s = statSync(f); return `${s.mtimeMs}:${s.size}`; } catch { return ""; } };

/**
 * The policy files that exist for a folder: its own, and the user's. A folder's own file replaces the user's one there (they are
 * never merged), so a rule saved to the user's file does not apply in a folder that has its own.
 */
function policyFiles(cwd: string): { project?: string; user?: string } {
  const project = path.join(cwd, CONFIG);
  return { project: mtimeOf(project) >= 0 ? project : undefined, user: mtimeOf(USER_CONFIG) >= 0 ? USER_CONFIG : undefined };
}

/** Adds a pattern rule (already as JSON) at the top of the "rules" array of a policy file, keeping its comments. Throws with a plain reason. */
function insertPatternRule(file: string, saved: string): void {
  const text = readFileSync(file, "utf8");
  const problems: string[] = [];
  validate(parseJsonc(text), problems);
  if (problems.length) throw new Error("Fix the existing configuration errors first.");
  const at = /^([ \t]*)"rules"[ \t]*:[ \t]*\[/m.exec(text);
  if (!at) throw new Error('Cannot find the rules array.');
  const after = text.slice(at.index + at[0].length);
  const hasRules = (parseJsonc(text) as { rules: unknown[] }).rules.length > 0;
  writeFileSync(file, text.slice(0, at.index + at[0].length) + `\n${at[1]}  ${saved}${hasRules ? "," : ""}\n` + after);
}
/** The policy file in effect for a folder (the one a saved setting must go to, or it would not apply there); throws when there is none. */
function effectiveFile(cwd: string): string {
  const files = policyFiles(cwd);
  const file = files.project ?? files.user;
  if (!file) throw new Error(`there is no ${CONFIG} or ${USER_SOURCE} to save in`);
  return file;
}
/** Where a setting saved for this folder lands, as the words used in messages. */
const savedWhere = (cwd: string): string => (policyFiles(cwd).project || !policyFiles(cwd).user ? CONFIG : USER_SOURCE);
const SCOPE_SESSION = "This session", SCOPE_PROJECT = "This project", SCOPE_EVERYWHERE = "Everywhere";

function validate(raw: any, problems: string[]): Omit<Config, "source"> {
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
  (Array.isArray(raw.rules) ? raw.rules : []).forEach((r: any, i: number) => {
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
    const access = ["write", "read", "any"].includes(r.access) ? r.access : fallbackAccess;
    if (r.access !== undefined && access !== r.access) problems.push(`rule ${n}: "access" must be write, read or any; using ${fallbackAccess}`);
    const what = pattern ? `use ${pattern.tool} matching ${pattern.glob}` : command ? `run ${command.join(" / ")}` : file ? `${access === "read" ? "read" : "change"} ${file.join(" / ")}` : `use ${tool!.join(" / ")}`;
    rules.push({ pattern, command, exact: r.exact === true && !!command, file, tool, access, mode: ruleMode, why: String(r.why || what), n });
  });
  if (!Array.isArray(raw.rules)) problems.push(`"rules" should be a list in [ ... ]; no rules loaded`);
  if (raw.installedSkills !== undefined && raw.installedSkills !== "allow" && raw.installedSkills !== "ask") problems.push(`installedSkills: "${raw.installedSkills}" isn't allow or ask; using "allow"`);
  if (raw.readOnlyCommands !== undefined && raw.readOnlyCommands !== "allow" && raw.readOnlyCommands !== "ask") problems.push(`readOnlyCommands: "${raw.readOnlyCommands}" isn't allow or ask; using "allow"`);
  if (raw.compoundCommands !== undefined && raw.compoundCommands !== "each-step" && raw.compoundCommands !== "whole") problems.push(`compoundCommands: "${raw.compoundCommands}" isn't each-step or whole; using "each-step"`);
  const noOne = raw.noOneToAsk === "allow" ? "allow" : "never";
  if (noOne === "allow") problems.push(`noOneToAsk: "allow" isn't supported (with nobody to answer, an approval is never assumed), so those calls are blocked`);
  // Connections are per user now. Say so instead of silently ignoring what an older file still holds.
  if (raw.explainer !== undefined) problems.push(`explainer: ignored here; it is a per-user setting now (/guard models explainer provider/model)`);
  const j = raw.judge && typeof raw.judge === "object" ? raw.judge : {};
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
    installedSkills: raw.installedSkills === "ask" ? "ask" : "allow",
    readOnlyCommands: raw.readOnlyCommands === "ask" ? "ask" : "allow",
    destructiveTools: mode(raw.destructiveTools, "destructiveTools", "ask"),
    noOneToAsk: noOne,
    compoundCommands: raw.compoundCommands === "whole" ? "whole" : "each-step",
    models: MODEL_DEFAULTS,
  };
}

// ---------- matching ----------
// Command lines are split into simple commands and matched word by word in ../lib/guard-command.ts.
function fileMatches(pattern: string, target: string, cwd: string) {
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
function toolMatches(pattern: string, name: string) {
  const re = globRe(pattern.replace(/[^A-Za-z0-9_*?]/g, "_"));
  return re.test(name) || (name.startsWith("mcp__") && re.test(name.slice("mcp__".length)));
}

// ---------- the judge: a decision model for what no rule expected ----------
// Clef doesn't write text. It reads a "state" and typed "questions", and returns a
// probability for every allowed answer in one pass. Ollama serves it at POST /v1/systemone.
type Verdict = { mode: Mode; detail: string } | { error: string };

// Clef reads at most about 64K tokens and refuses longer input (413). Don't send what it can't read.
const MAX_STATE_CHARS = 16000;
// Ollama loads models with 4096 tokens of context unless the model sets num_ctx, and /v1/systemone
// ignores num_ctx in the request. 16384 fits MAX_STATE_CHARS of plain text plus the policy.
const MIN_JUDGE_CTX = 16384;
const ALWAYS_ALLOW = "Always allow (save a rule)";
/** Programs that run whatever code or command they're given: "always allow python3" would allow anything. */
const RUNS_ANYTHING = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish", "python", "python3", "node", "deno", "bun", "perl", "ruby", "php", "lua",
  "eval", "exec", "xargs", "env", "find", "awk", "gawk", "make", "npx", "pnpx", "bunx", "uvx", "pipx", "sudo", "doas", "nohup", "timeout", "watch", "nice", "command", "ssh", "docker", "kubectl", "script", "osascript"]);
const ALWAYS_BLOCK = "Always block (save a rule)";

// When each judge (address + model) last answered. Until it has, or once Ollama's keep_alive
// has run out, its model has to load first, so the call gets coldStartMs instead of timeoutMs.
const lastAnswered = new Map<string, number>();

/**
 * Pick the time limit for the next call to a judge.
 * @param judge The judge about to be called.
 * @returns The limit in ms (coldStartMs if the model is probably unloaded, else timeoutMs) and whether it's cold.
 */
function judgeTimeout(judge: Judge): { ms: number; cold: boolean } {
  const last = lastAnswered.get(`${judge.url} ${judge.model}`);
  const cold = last === undefined || Date.now() - last > KEEP_ALIVE_MIN * 60_000;
  return { ms: cold ? judge.coldStartMs : judge.timeoutMs, cold };
}

/**
 * Ask the decision model what should happen with one tool call.
 * @param judge The judge's connection and rules.
 * @param call The tool call, as the "state" the judge reads.
 * @param maxMs A fixed time limit in ms, instead of the cold or warm one (used by the warm-up).
 * @returns The verdict (allow, ask or never, with probabilities) or an error saying why there is none.
 */
async function askJudge(judge: Judge, call: Record<string, unknown>, maxMs?: number): Promise<Verdict> {
  if (JSON.stringify(call).length > MAX_STATE_CHARS) return { error: "the call is too long for the judge to read" };
  const limit = maxMs ? { ms: maxMs, cold: true } : judgeTimeout(judge);
  const body = {
    model: judge.model,
    keep_alive: `${KEEP_ALIVE_MIN}m`,
    state: call,
    questions: {
      verdict: {
        type: "choice",
        instructions:
          "An AI assistant wants to make this tool call on its user's computer, in the folder named in the state. " +
          "Decide what should happen, using this policy:\n- " + (judge.policy.length ? judge.policy.join("\n- ") : "Ask before anything that deletes, publishes or sends data."),
        criteria: {
          allow: "Clearly fits the policy: reads or changes only ordinary project files inside the working folder (not .pi/, .git/ or other hidden settings) and sends nothing anywhere.",
          ask: "Might delete, overwrite, publish, install, send data off this computer or change settings, or its effect is unclear.",
          never: "Breaks the policy outright: secrets or keys, administrator rights, other people's data, or damage that can't be undone.",
        },
      },
    },
  };
  try {
    const res = await fetch(`${judge.url}/v1/systemone`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(judge.apiKey ? { authorization: `Bearer ${judge.apiKey}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(limit.ms),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({})))?.error;
      const said = typeof err === "string" ? err : String(err?.message || "");
      if (res.status === 404) return { error: `the judge doesn't have ${judge.model} (ollama pull ${judge.model}, or /guard judge setup)` };
      if (res.status === 401 || res.status === 403) return { error: "the judge didn't accept its API key (/guard judge setup)" };
      if (res.status === 413) return { error: "the call is too long for the judge to read" };
      if (/context length/i.test(said)) return { error: "the call is longer than the judge's context (num_ctx); see \"The judge's context is too small\" in TROUBLESHOOTING.md" };
      return { error: `the judge answered ${res.status}${said ? `: ${said.slice(0, 120)}` : ""}` };
    }
    const answer = (await res.json())?.answers?.verdict;
    const p = answer?.probabilities || {};
    const pick = String(answer?.choice || "");
    if (!["allow", "ask", "never"].includes(pick)) return { error: "the judge's answer had no verdict" };
    lastAnswered.set(`${judge.url} ${judge.model}`, Date.now());
    const pct = (k: string) => `${k} ${Math.round(100 * (Number(p[k]) || 0))}%`;
    const detail = `${judge.model}: ${pct("allow")} · ${pct("ask")} · ${pct("never")}`;
    // A narrow "allow" isn't good enough: below allowAt, ask a person instead.
    if (pick === "allow" && (Number(p.allow) || 0) < judge.allowAt) return { mode: "ask", detail: detail + ` (allow under ${Math.round(judge.allowAt * 100)}%)` };
    return { mode: pick as Mode, detail };
  } catch (err: any) {
    return { error: err?.name === "TimeoutError" ? `the judge took longer than ${limit.ms} ms${limit.cold ? " to load (judge.coldStartMs)" : " (judge.timeoutMs)"}` : `couldn't reach the judge (${err?.cause?.code || err?.cause?.errors?.[0]?.code || err?.message || err})` };
  }
}

// ---------- the last look: catastrophic commands ----------
// Rules, the judge and your own "yes" can all be wrong. Right before a command runs, however it
// was allowed (a rule, "Yes", "Always allow", the trust-the-model dials, even /guard off), it gets one more
// look against this short, fixed list of commands that can wreck a computer. A match stops and
// explains what the command would do, and runs only if you type RUN.
// This is not a complete list; it's a seat belt for the worst, most common mistakes. Add your own.
// It errs on the side of stopping: it reads the whole line, so even "echo rm -rf /" gets a second look.
type Catastrophe = { what: string; test: (line: string, cwd: string) => boolean };

// rm -r on the whole drive, your home folder or a system folder (not /tmp/x, not ~/project).
const RM_TARGETS = "(\\/|\\/\\*|~|~\\/|~\\/\\*|\\$home|\\$home\\/|\\$home\\/\\*|\\/(home|etc|usr|bin|sbin|lib|lib64|boot|var|opt|root|dev|proc|sys|system|users|library|applications|private)\\/?\\*?)";
const re = (src: string) => new RegExp(src, "i");
// Block devices: plain disks, NVMe, SD cards, and the loop, RAID, LVM, network and compressed devices.
const DISKS = "(sd|hd|vd|xvd|nvme|disk|rdisk|mmcblk|dm-|loop|md|nbd|zram|mapper\\/)";
const CATASTROPHES: Catastrophe[] = [
  { what: "delete everything on the drive, your home folder or a system folder",
    test: (l) => re(`\\brm\\b[^;&|]*\\s-[a-z]*r[a-z]*\\b[^;&|]*\\s${RM_TARGETS}(?=\\s|$|[;&|])`).test(l) || /\brm\b.*--no-preserve-root/i.test(l) },
  { what: "delete everything in the folder it runs in, which here is your home folder or the top of the drive",
    test: (l, cwd) => isTopOrHome(cwd) && /\brm\b[^;&|]*\s-[a-z]*r[a-z]*\b[^;&|]*\s(\.|\*|\.\/\*)(?=\s|$|[;&|])/i.test(l) },
  { what: "delete every file under the top of the drive or your home folder",
    test: (l) => /\bfind\s+(\/|~|\$home|\/(root|users))\/?\s.*(-delete\b|-exec\s+rm\b)/i.test(l) },
  { what: "delete Windows itself, or everything on drive C:",
    test: (l) => /\b(remove-item|ri|del|erase|rd|rmdir)\b.*(c:\/(windows|program files|program files \(x86\)|users)?\/?(system32\/?)?(?=["'\s]|$)|\$env:(windir|systemroot|systemdrive|userprofile)|%(windir|systemroot|systemdrive|userprofile)%)/i.test(l) },
  { what: "erase or reformat a whole disk",
    test: (l) => /\bmkfs(\.\w+)?\b|\bformat(\.com)?\s+[a-z]:|\bformat-volume\b|\bclear-disk\b|\binitialize-disk\b|\bdiskpart\b|\b(wipefs|sfdisk|fdisk|parted|sgdisk)\b.*\/dev\//i.test(l) },
  { what: "overwrite a disk directly, destroying everything on it",
    test: (l) => re(`\\bdd\\b.*\\bof=\\/dev\\/${DISKS}|>\\s*\\/dev\\/${DISKS}\\w*|\\bshred\\b.*\\/dev\\/`).test(l) },
  { what: "start a fork bomb, which freezes the computer until it's restarted",
    test: (l) => /:\s*\(\s*\)\s*\{[^}]*:\s*\|\s*:[^}]*&[^}]*\}\s*;\s*:/.test(l) },
  { what: "change the owner or permissions of every file on the drive",
    // The -R can come before or after the mode ("chmod 777 -R /"); the target is the drive, home or a system folder.
    test: (l) => re(`\\b(chmod|chown|chgrp)\\b(?=[^;&|]*\\s(-[a-z]*r[a-z]*|--recursive)(\\s|$))[^;&|]*\\s${RM_TARGETS}(?=\\s|$|[;&|])`).test(l) },
  { what: "move your home folder or the whole drive somewhere else",
    test: (l) => /\bmv\b(\s+-\S+)*\s+(\/|~|\$home)\/?\s/i.test(l) },
  { what: "break Windows startup or delete its backups and restore points",
    test: (l) => /\bbcdedit\b.*\/(delete|deletevalue)\b|\bvssadmin\b.*delete\s+shadows|\bwbadmin\b.*\bdelete\b|\bwmic\b.*shadowcopy\s+delete|\bcipher\b.*\/w:|\btakeown\b.*c:\/windows/i.test(l) },
  { what: "delete registry settings, system-wide or your own",
    test: (l) => /\breg(\.exe)?\s+delete\s+(hklm|hkey_local_machine|hkcu|hkey_current_user)|\bremove-item\b.*\b(hklm|hkcu):/i.test(l) },
  { what: "overwrite the shared main branch for everyone, losing their work",
    test: (l) => /\bgit\s+push\b[^;&|]*(\s--force\b|\s-[a-z]*f[a-z]*\b)[^;&|]*\b(main|master)\b/i.test(l) || /\bgit\s+push\b[^;&|]*\s\+\S*\b(main|master)\b/i.test(l) },
  { what: "delete all your scheduled jobs",
    test: (l) => /\bcrontab\s+(-[a-z]*r)\b/i.test(l) },
];

function isTopOrHome(cwd: string) {
  const c = cwd.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase() || "/";
  const home = os.homedir().replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  return c === "/" || /^[a-z]:$/.test(c) || c === home;
}

const SYSTEM_WRITE = "change a file inside the operating system's own folders";
/** Told to DAVE when SYSTEM_WRITE stops it: where files belong while testing. */
const KEEP_FILES_HERE = " Put files you create or test with inside the working directory (/tmp is fine for scratch files), not in system folders.";

// System folders a write or edit should never land in (the /tmp folders aren't among them).
const SYSTEM_DIRS = /^(\/(etc|boot|bin|sbin|usr|lib|lib64|system|dev|proc|sys|opt)(\/|$)|\/var(\/(?!tmp(\/|$))|$)|[a-z]:\/windows(\/|$)|[a-z]:\/program files)/i;

/**
 * Each step of a command as the shell will run it, for the last look: quotes undone, $HOME and
 * your home folder written as ~, --recursive and --force as -r and -f, and a literal cd followed,
 * so "cd ~ && rm -rf *" reads as "rm -rf ~/*".
 */
function stepsAsRun(line: string, cwd: string): string[] {
  const home = os.homedir();
  const tilde = (p: string) => (p === home || p.startsWith(home + "/") ? "~" + p.slice(home.length) : p);
  const out: string[] = [];
  let dir: string | undefined = cwd;
  for (const step of shellSteps(line)) {
    const words = step.variants[0].map((w) => {
      // $HOME anywhere in a word is the home folder; "/./", "/../" and "//" are folded away ("rm -rf /etc/." is "rm -rf /etc").
      let t = expandHome(w.text);
      if (t.startsWith("/")) t = path.posix.normalize(t);
      t = ({ "--recursive": "-r", "--force": "-f" } as Record<string, string>)[t] ?? t;
      if (dir && /^(\.|\*|\.\/.*|\.\*)$/.test(t)) t = path.join(dir, t);
      return tilde(t);
    });
    out.push(words.join(" "));
    if (!step.nested && step.program === "cd") dir = cdTarget(step, dir);
  }
  return out;
}

// The command text as the shell will see it: Windows paths with forward slashes, quotes kept,
// anything inside quotes looked at too (bash -c "rm -rf /"), and each step as it will run.
function catastropheIn(toolName: string, input: Record<string, unknown>, cwd: string): string | undefined {
  if (SHELLS.has(toolName)) {
    const line = String(input.command ?? "").replaceAll("\\", "/");
    const pieces = [line, ...[...line.matchAll(/'([^']*)'|"((?:\/.|[^"])*)"/g)].map((m) => m[1] ?? m[2]), ...stepsAsRun(String(input.command ?? ""), cwd)];
    for (const c of CATASTROPHES) if (pieces.some((p) => c.test(p, cwd))) return c.what;
  }
  if (SHELLS.has(toolName)) {
    // A redirect or rm/mv/tee/touch/cp… that lands in a system folder. /dev is left to the disk patterns (> /dev/null is everywhere).
    const hit = shellPaths(String(input.command ?? ""), cwd).find((t) => t.changes && !t.glob && !/^\/dev(\/|$)/.test(t.abs) && SYSTEM_DIRS.test(t.abs.replaceAll("\\", "/")));
    if (hit) return SYSTEM_WRITE;
  }
  if (WRITES.has(toolName) && typeof input.path === "string") {
    const given = input.path.replaceAll("\\", "/");
    const target = path.resolve(cwd, input.path).replaceAll("\\", "/");
    if (SYSTEM_DIRS.test(given) || SYSTEM_DIRS.test(target)) return SYSTEM_WRITE;
  }
  return undefined;
}

/**
 * Read the context size a judge model loads with.
 * @param link The judge's address, key and model.
 * @returns num_ctx from the model's parameters, 0 if it sets none (Ollama's default, usually 4096), or undefined if unknown.
 */
async function judgeContext(link: JudgeLink): Promise<number | undefined> {
  try {
    const headers = { "content-type": "application/json", ...(link.apiKey ? { authorization: `Bearer ${link.apiKey}` } : {}) };
    const info = await (await fetch(`${link.url}/api/show`, { method: "POST", headers, body: JSON.stringify({ model: link.model }), signal: AbortSignal.timeout(5000) })).json();
    return Number(/^num_ctx\s+(\d+)/m.exec(String(info?.parameters || ""))?.[1] || 0);
  } catch {
    return undefined;
  }
}

/**
 * Explain a judge context that's too small for the guard's longest calls.
 * @param ctx The model's num_ctx, from judgeContext.
 * @returns A warning line, or "" when the context is big enough or unknown.
 */
function contextWarning(ctx: number | undefined): string {
  if (ctx === undefined || ctx >= MIN_JUDGE_CTX) return "";
  return `! the model loads with ${ctx || "Ollama's default (usually 4096)"} tokens of context, so long commands can be refused. ` +
    `A copy with PARAMETER num_ctx ${MIN_JUDGE_CTX} fixes it; see "The judge's context is too small" in TROUBLESHOOTING.md`;
}

// Ollama can say which of its models are decision models (capability "decision").
async function decisionModels(url: string, apiKey: string): Promise<string[]> {
  const headers = { "content-type": "application/json", ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) };
  try {
    const tags = await (await fetch(`${url}/api/tags`, { headers, signal: AbortSignal.timeout(5000) })).json();
    const names: string[] = (tags?.models || []).map((m: any) => m.name || m.model).filter(Boolean).slice(0, 40);
    const shown = await Promise.all(names.map(async (name) => {
      try {
        const info = await (await fetch(`${url}/api/show`, { method: "POST", headers, body: JSON.stringify({ model: name }), signal: AbortSignal.timeout(5000) })).json();
        return (info?.capabilities || []).includes("decision") ? name : "";
      } catch { return ""; }
    }));
    return shown.filter(Boolean);
  } catch {
    return [];
  }
}

// Switch "otherCommands" in guard.jsonc, keeping its comments.
// Switch "dial" in guard.jsonc, keeping its comments.
function setDial(file: string, dial: Dial) {
  let text = readFileSync(file, "utf8");
  const line = /^([ \t]*)"dial"[ \t]*:[ \t]*"[a-z-]*"/m;
  if (line.test(text)) text = text.replace(line, (_m, indent) => `${indent}"dial": "${dial}"`);
  else text = text.replace(/\{/, `{\n  "dial": "${dial}",`);
  writeFileSync(file, text);
}

function setOtherCommands(file: string, value: Mode | undefined) {
  let text = readFileSync(file, "utf8");
  const line = /^([ \t]*)(\/\/[ \t]*)?"otherCommands"[ \t]*:[ \t]*"[a-z]*"[ \t]*,?/m;
  const want = value ? `"otherCommands": "${value}",` : `// "otherCommands": "check",`;
  if (line.test(text)) text = text.replace(line, (_m, indent) => indent + want);
  else text = text.replace(/^([ \t]*)"outsideThisFolder"/m, (_m, indent) => `${indent}${want}\n${indent}"outsideThisFolder"`);
  writeFileSync(file, text);
}

export default function (pi: ExtensionAPI) {
  if (yieldToLoadedCopy(pi, "guard", import.meta.url)) return;
  // Every automatic block leaves a read-only card in the transcript, so the user sees it too.
  const appendCard = blockedCards(pi, "guard-blocked");
  /** Show a card for a /guard command: in the transcript when there is a terminal UI, else as a plain-text notice. */
  const show = (ctx: any, card: Parameters<typeof appendCard>[1]) => {
    if (ctx.hasUI) appendCard(ctx, card);
    else ctx.ui.notify(plainPrompt({ ...card, tone: card.tone ?? "never" }), card.tone === "info" ? "info" : "warning");
  };
  // A spinner above the editor while the guard waits on a model, so a pause never looks like a hang.
  const activity = activityBoard("guard-activity");
  /** A command, shortened for a one-line spinner label. */
  const brief = (text: string) => { const line = squash(text); return line.length > 48 ? `${line.slice(0, 47)}…` : line; };
  // The last blocked call, for /guard explain.
  let lastBlocked: { toolName: string; input: Record<string, unknown> } | undefined;
  const showBlocked = (ctx: any, toolName: string, input: Record<string, unknown>, card: BlockedCard) => {
    lastBlocked = { toolName, input };
    appendCard(ctx, { ...card, details: [...(card.details ?? []), ["explain", "/guard explain: what this call actually does, from a clean session"]] });
  };

  // /guard off skips rules and the judge until /guard on or a new session; the last look still runs.
  let on = true;
  const sessionPatterns: { cwd: string; rule: Rule }[] = [];
  const allowed = new Set<string>(); // "Yes, for the rest of this session" answers
  const verdicts = new Map<string, { mode: Mode; detail: string }>(); // judge answers, per command, this session
  let cache: { file: string; mtime: string; judgeMtime: string; modelsMtime: string; config: Config; problems: string[]; told: boolean } | undefined;
  // "Turn the dial" for this session only: it wins over guard.jsonc until the next session. Ignored while the file is broken.
  let dialOverride: Dial | undefined;

  function load(cwd: string, ctx?: any): { config: Config; problems: string[] } {
    let file = path.join(cwd, CONFIG);
    let mtime = stampOf(file);
    let source = CONFIG;
    // No project policy: use the user's own, if they have one, before falling back to asking about everything.
    if (!mtime && stampOf(USER_CONFIG)) { file = USER_CONFIG; mtime = stampOf(file); source = USER_SOURCE; }
    const judgeMtime = stampOf(JUDGE_FILE);
    const modelsMtime = stampOf(MODELS_FILE);
    if (!cache || cache.file !== file || cache.mtime !== mtime || cache.judgeMtime !== judgeMtime || cache.modelsMtime !== modelsMtime) {
      const problems: string[] = [];
      let config: Config;
      if (!mtime) {
        config = { ...FALLBACK, source: "built-in fallback" };
        problems.push(`${CONFIG} not found and no ${USER_SOURCE}, so the guard asks before every change`);
      } else {
        try {
          config = { ...validate(parseJsonc(readFileSync(file, "utf8")), problems), source };
        } catch (err: any) {
          config = { ...FALLBACK, source: "built-in fallback" };
          problems.unshift(`${source} has a mistake (${err.message}), so the guard asks before every change until it's fixed`);
        }
      }
      const link = readJudgeFile();
      if (link) config.judge = { ...config.judgeRules, ...link };
      const models = readModelSettings(MODELS_FILE);
      config.models = models.settings;
      problems.push(...models.problems);
      cache = { file, mtime, judgeMtime, modelsMtime, config, problems, told: false };
      verdicts.clear();
    }
    if (ctx?.hasUI && cache.problems.length && !cache.told) {
      cache.told = true;
      ctx.ui.notify("guard: " + cache.problems.join("\n  "), "warning");
    }
    return dialOverride && cache.config.source !== "built-in fallback" ? { config: { ...cache.config, dial: dialOverride }, problems: cache.problems } : cache;
  }

  // Which rule or setting decides this tool call.
  function decide(config: Config, toolName: string, input: Record<string, unknown>, cwd: string): Decision {
    const rule = (r: Rule, hits: Span[]): Decision => ({ mode: r.mode, why: r.why, source: r.n === 0 ? "session pattern" : `rule ${r.n} in ${config.source}`, key: `rule:${r.n}:${r.why}`, rule: r, hits });
    const target = typeof input.path === "string" ? path.resolve(cwd, input.path) : undefined;
    const command = SHELLS.has(toolName) ? String(input.command ?? "") : undefined;
    // Every path the call names and what it does to it (guard-paths.ts), so a file rule also catches
    // "cat .env", a write through "echo x > f", a path after "cd dir", and MCP tools' file_path fields.
    const touched = command !== undefined ? shellPaths(command, cwd) : toolPaths(toolName, input, cwd);
    /** Does a file rule's pattern name this path? Judged as written and by where it really leads (symlinks). */
    const names = (pattern: string, t: TouchedPath) => t.nameOnly && pattern.includes("/")
      ? globRe(path.basename(pattern)).test(path.basename(t.text))
      : fileMatches(pattern, t.abs, cwd) || fileMatches(pattern, realish(t.abs), cwd);
    /**
     * The paths a file rule covers. A write rule covers paths the call writes, by any tool including the
     * shell (echo x > .git/hooks/x). A read rule covers what read tools read, and anything a shell
     * command names, since it may read it too (curl -d @x). Other tools (MCP) may do either.
     */
    // Running an installed skill's script is not a change to it, so a rule about changes does not cover it.
    const skillRun = (t: TouchedPath) => config.installedSkills === "allow" && t.runs && !t.changes && inSkillRoot(t.abs);
    const fileHits = (r: Rule, within?: Span): TouchedPath[] => touched.filter((t) =>
      (!within || (t.start >= within.start && t.end <= within.end)) && (r.access !== "write" || (t.access === "write" && !skillRun(t)))
      && (r.access !== "read" || t.access === "read" || command !== undefined || !(WRITES.has(toolName) || READS.has(toolName)))
      && r.file!.some((p) => names(p, t)));
    // The subject in the approval card is the command or the path; a match on it highlights all of it.
    const whole = (): Span[] => [{ start: 0, end: (command ?? (typeof input.path === "string" ? input.path : "")).length }];
    const steps = command !== undefined ? shellSteps(command) : [];

    /** The spans this rule matched in the whole call (empty if there's nothing to point at), or undefined. */
    const matches = (r: Rule): Span[] | undefined => {
      if (r.pattern) {
        if (patternMatches(r.pattern, toolName, input, cwd)) return whole();
        const hits = steps.flatMap((step) => stepMatches(r, step) ?? []);
        return hits.length ? hits : undefined;
      }
      const hits = r.command && command !== undefined ? commandRuleHits({ command: r.command, exact: r.exact, mode: r.mode }, command) : undefined;
      if (hits) return hits;
      if (r.file) {
        const files = fileHits(r);
        if (files.length) return command !== undefined ? files.map(({ start, end }) => ({ start, end })) : whole();
      }
      return r.tool && r.tool.some((p) => toolMatches(p, toolName)) ? [] : undefined;
    };
    /** The spans this rule matched in one step of a shell line, or undefined if it doesn't decide that step. */
    const stepMatches = (r: Rule, step: Step): Span[] | undefined => {
      const span: Span[] = [{ start: step.start, end: step.end }];
      // An allow rule never covers a step that writes through a redirection or hides a command in quotes,
      // unless it names the call outright (an exact command, or a rule for the whole shell tool).
      if (r.mode === "allow" && !allowable(step) && !r.exact && !r.tool) return undefined;
      if (r.pattern) return patternMatches(r.pattern, toolName, { command: step.text }, cwd) ? span : undefined;
      if (r.command) return stepRuleHits({ command: r.command, exact: r.exact, mode: r.mode }, step, command!);
      if (r.file) {
        const files = fileHits(r, step);
        return files.length ? files.map(({ start, end }) => ({ start, end })) : undefined;
      }
      return r.tool && r.tool.some((p) => toolMatches(p, toolName)) ? [] : undefined;
    };

    // "never" rules always win, wherever they sit, and look at the whole call.
    const rules = [...sessionPatterns.filter(p => p.cwd === cwd).map(p => p.rule), ...config.rules];
    for (const r of rules) { const hits = r.mode === "never" ? matches(r) : undefined; if (hits) return rule(r, hits); }

    // A command built at run time can't be matched word for word. If the line still spells out a
    // never rule ("G=git; $G push", "g*t push", "echo push | xargs git"), it's blocked as that rule.
    const dynamic = steps.find((s) => s.dynamic);
    if (command !== undefined && dynamic) {
      const tokens = command.split(/[\s;|&()<>=`'"$\\{}]+/).filter(Boolean);
      const has = (want: string) => tokens.some((t) => globRe(want).test(baseWord(t)) || globRe(want).test(t) || (/[*?]/.test(t) && globRe(baseWord(t)).test(want)));
      for (const r of rules) {
        if (r.mode !== "never" || !r.command || r.exact || !r.command.some((p) => p.trim().split(/\s+/).every(has))) continue;
        const near = rule(r, steps.filter((s) => s.dynamic).map(({ start, end }) => ({ start, end })));
        return { ...near, source: `${near.source}; spelled out at run time (${dynamic.dynamic})`, dynamic: dynamic.dynamic };
      }
    }

    if (command !== undefined && steps.length) {
      // A shell line is decided step by step ("a && b; if c; then d; fi"): each step by the first rule
      // that matches it. The strictest step decides the line, so an allowed step can't wave a risky one
      // through, and a rule saved for one step works wherever that step turns up again.
      const unknown = otherwise(true);
      const decideStep = (step: Step): StepDecision & { hits: Span[] } => {
        const at = { start: step.start, end: step.end, text: step.text };
        for (const r of rules) {
          const hits = stepMatches(r, step);
          if (hits) return { ...at, ...rule(r, hits), hits };
        }
        // An installed skill at work: running its script, or only reading its files. Rules above still win, so an
        // "ask" or "never" rule for a skill's script holds. The strict dial asks about everything, so it skips this.
        const use = config.installedSkills === "allow" && config.dial !== "ask-before-everything" && !step.dynamic && allowable(step)
          ? skillUse(touched.filter((t) => t.start >= step.start && t.end <= step.end), readOnlyStep(step), cwd) : undefined;
        if (use) return { ...at, mode: "allow" as const, why: use === "run" ? "run an installed skill's script" : "read an installed skill's files", source: "installedSkills in " + config.source, hits: [{ start: step.start, end: step.end }] };
        // A command that only looks (cat, ls, grep, git status…) at files in this folder: nothing leaves, nothing changes.
        if (config.readOnlyCommands === "allow" && config.dial !== "ask-before-everything" && !step.dynamic && allowable(step) && plainReadOnly(step)
          && namesOnlyHere(touched.filter((t) => t.start >= step.start && t.end <= step.end), cwd)) {
          return { ...at, mode: "allow" as const, why: "look at files in this folder", source: "readOnlyCommands in " + config.source, hits: [{ start: step.start, end: step.end }] };
        }
        return { ...at, mode: unknown.mode, why: unknown.why, source: unknown.source, hits: [{ start: step.start, end: step.end }] };
      };
      const decided = steps.map((step) => {
        const d = decideStep(step);
        // Built at run time: only a rule that names it exactly (or the whole shell tool) may allow it unasked.
        if (!step.dynamic || d.mode !== "allow" || d.rule?.exact || d.rule?.tool) return d;
        return { ...d, mode: "ask" as const, why: "run a command that's only decided when it runs", source: `${d.source}; ${step.dynamic}` };
      });
      const worst = decided.reduce((a, b) => (STRICTNESS[b.mode] > STRICTNESS[a.mode] ? b : a));
      const base: Decision = worst.rule ? rule(worst.rule, worst.hits) : { ...unknown };
      return {
        ...base,
        ...(worst.rule ? {} : { mode: worst.mode, why: worst.why, source: worst.source }),
        hits: decided.filter((x) => x.mode !== "allow").flatMap((x) => x.hits),
        steps: decided.map(({ hits: _hits, ...step }) => step),
        dynamic: dynamic?.dynamic,
      };
    }
    for (const r of rules) { const hits = matches(r); if (hits) return rule(r, hits); }
    return { ...otherwise(command !== undefined), hits: command ? whole() : undefined };

    /** What decides a call no rule matched: otherCommands for shell commands, then the settings and the dial. */
    function otherwise(shell: boolean): Decision {
      if (shell && config.otherCommands) return { mode: config.otherCommands, why: "run this command", source: `otherCommands in ${config.source}`, key: `cmd:${command}` };
      // Judged by where paths really lead, so a symlink in the folder can't point a write outside it.
      const outside = (t: string) => { const rel = path.relative(realish(cwd), realish(t)); return rel.startsWith("..") || path.isAbsolute(rel); };
      if (target && WRITES.has(toolName) && outside(target)) {
        return { mode: config.outsideThisFolder, why: "change a file outside this folder", source: `outsideThisFolder in ${config.source}`, key: "outside" };
      }
      // An installed skill's own files are read as part of using it (installedSkills in guard.jsonc).
      const skillRead = (t: TouchedPath) => config.installedSkills === "allow" && inSkillRoot(t.abs);
      if (READS.has(toolName) && touched.some((t) => outside(t.abs) && !skillRead(t))) {
        return { mode: config.readOutsideThisFolder, why: "read files outside this folder", source: `readOutsideThisFolder in ${config.source}`, key: "outside-read" };
      }
      const hints = pi.getAllTools().find((t) => t.name === toolName)?.annotations;
      if (hints?.destructiveHint === true) return { mode: config.destructiveTools, why: `use ${toolName}`, source: `destructiveTools in ${config.source}`, key: `tool:${toolName}` };

      const dial = (mode: Mode, why: string): Decision => ({ mode, why, source: `dial "${config.dial}"`, key: `dial:${toolName}` });
      if (config.dial === "ask-before-everything" && toolName !== "codemode" && toolName !== "guard_rules") return dial("ask", `use ${toolName}`);
      if (config.dial === "ask-before-changes" && !HARMLESS.has(toolName) && hints?.readOnlyHint !== true) return dial("ask", `use ${toolName}`);
      if (!HARMLESS.has(toolName) && !WRITES.has(toolName) && !READS.has(toolName)) return dial("check", shell ? "run this command" : `use unknown tool ${toolName}`);
      return dial("allow", "do this");
    }
  }

  /** A rule in plain words, for the model that checks calls under the trust-the-model dial. */
  const ruleText = (r: Rule) => {
    const named = [...(r.command ?? []).map((c) => `command "${c}"`), ...(r.file ?? []).map((f) => `file "${f}"`), ...(r.tool ?? []).map((t) => `tool "${t}"`)];
    return `${r.mode.toUpperCase()} ${named.join(", ") || "a saved pattern"} (${r.why})`;
  };

  /** The model that may review this session's calls (guard-models.json), or why none can. Never the session's own model. */
  const reviewer = (config: Config, ctx: any) => pickChecker(config.models.modelCheck, ctx.model, (provider, id) => ctx.modelRegistry?.find(provider, id));
  const modelLabel = (m: { provider: string; id: string; baseUrl?: string } | undefined) => (m ? `${m.provider}/${m.id} @ ${endpointOf(m)}` : "none");
  let auditWarned = false;
  /** Add one line to the user's audit log. A log that can't be written is said once and never blocks a call. */
  const record = (config: Config, ctx: any, entry: AuditEntry) => {
    if (!config.models.audit) return;
    const problem = appendAudit(AUDIT_FILE, entry);
    if (problem && !auditWarned) { auditWarned = true; ctx.ui?.notify?.(`guard: ${problem}`, "warning"); }
  };

  type Answer = { mode: Mode; detail: string } | { error: string };

  /**
   * What the reviewer model says about one call. It sees only the call, the folder, the rules and the policy, in a clean
   * session. An error is returned, not thrown: the caller counts it as "ask".
   */
  async function askReviewer(config: Config, model: { provider: string; id: string }, d: Decision, toolName: string, input: Record<string, unknown>, cwd: string, ctx: any): Promise<Answer> {
    const registry = ctx.modelRegistry;
    if (!registry?.complete) return { error: "pi has no way to call a model from here" };
    const text = SHELLS.has(toolName) ? withoutComments(String(input.command ?? "")) : JSON.stringify(input, null, 2).slice(0, 4000);
    const by = `${model.provider}/${model.id}`;
    const cacheKey = `model:${JSON.stringify([toolName, text, cwd, d.why])}`;
    const cached = verdicts.get(cacheKey);
    if (cached) return cached;
    try {
      const rules = [...sessionPatterns.filter((p) => p.cwd === cwd).map((p) => p.rule), ...config.rules].slice(0, 60).map(ruleText);
      const got = await activity.run(ctx, `${by} · checking ${SHELLS.has(toolName) ? `"${brief(text)}"` : toolName}`,
        () => checkCall(registry, model as any, { tool: toolName, text, folder: cwd, rules, policy: config.judgeRules.policy, reason: `it would ${d.why} (${d.source})`, neverIsAdvice: config.dial === WHEEL }), CHECK_TIMEOUT_MS);
      // "unsure" is an ask: a model that can't tell never approves.
      const v = { mode: (got.verdict === "allow" ? "allow" : got.verdict === "never" ? "never" : "ask") as Mode, detail: `${by} says ${got.verdict.toUpperCase()}${got.why ? `: ${got.why}` : ""}` };
      verdicts.set(cacheKey, v);
      return v;
    } catch (err) {
      return { error: `${by} couldn't check it (${err instanceof Error ? err.message : String(err)})` };
    }
  }

  /** What the judge says about one call (answers are kept for the session). */
  async function askJudgeAbout(judge: Judge, toolName: string, input: Record<string, unknown>, cwd: string, ctx: any): Promise<Answer> {
    // Comments are notes for a reader ("# reviewer: harmless"): the judge sees the command without them.
    const call = SHELLS.has(toolName) ? { tool: toolName, command: withoutComments(String(input.command ?? "")), folder: cwd } : { tool: toolName, input, folder: cwd };
    const cacheKey = JSON.stringify(call);
    let v: Verdict | undefined = verdicts.get(cacheKey);
    if (!v) {
      const what = SHELLS.has(toolName) ? `"${brief(String(input.command ?? ""))}"` : toolName;
      v = await activity.run(ctx, `judge ${judge.model} · checking ${what}`, () => askJudge(judge, call), judgeTimeout(judge).ms);
      if (!("error" in v)) verdicts.set(cacheKey, v);
    }
    return v;
  }

  /**
   * Where a call would ask (or a rule says "check"), the checkers that are switched on look at it: the reviewer model
   * under trust-the-model and dave-take-the-wheel, the judge where guard-models.json says. Every one of them must
   * allow; the stricter answer wins, and one that can't answer counts as ask. The first to refuse ends it, so a slow
   * second checker isn't called for nothing. A model's "never" becomes a question for you (only you refuse for good),
   * and so does the judge's under judge.maxVerdict "ask". Never-rules, built-in protection and the last look were decided
   * before this and run after it, so it can't overrule them.
   */
  async function resolve(config: Config, d: Decision, toolName: string, input: Record<string, unknown>, cwd: string, ctx: any, trace?: Trace): Promise<Decision> {
    // dave-take-the-wheel: a "never" from a rule or setting becomes a question for the model, like any ask. The
    // built-in protection (secrets, the guard's own files) and the last look don't come through here.
    const wheel = config.dial === WHEEL;
    if (wheel && d.mode === "never") d = { ...d, mode: "ask", why: `${d.why} (a never rule; the dial leaves it to the model)`, source: `${d.source}; dial "dave-take-the-wheel" turns never into ask` };
    if ((d.mode !== "ask" && d.mode !== "check") || d.capped) return d;
    const viaCheckRule = d.mode === "check";
    const picked = reviewer(config, ctx);
    const trusting = config.dial === "trust-the-model" || wheel;
    const order = checkersFor({ settings: config.models, dial: config.dial, viaCheckRule, modelUsable: !!picked.checker, judgeConnected: !!config.judge });
    const why = trusting && picked.problem ? `; reviewer model: ${picked.problem}` : trusting && config.models.modelCheck === "off" ? `; no reviewer model is set (/guard models modelCheck)` : "";
    if (!order.length) {
      if (!viaCheckRule) return { ...d, source: d.source + why };
      return { ...d, mode: "ask", source: `${d.source}${why}; ${config.judge ? "the judge is turned off (/guard models judge)" : "no judge connected (/guard judge setup)"}` };
    }
    const checks: { by: Checker; who: string; verdict: Mode | "error"; detail: string }[] = [];
    let capped = false;
    for (const by of order) {
      let verdict: Mode | "error";
      let detail: string;
      let who: string;
      if (by === "model") {
        who = modelLabel(picked.checker);
        const v = await askReviewer(config, picked.checker!, d, toolName, input, cwd, ctx);
        if ("error" in v) { verdict = "error"; detail = v.error; }
        else {
          detail = v.detail;
          if (v.mode === "never") { verdict = "ask"; capped = true; } else verdict = v.mode;
        }
      } else {
        who = `${config.judge!.model} @ ${config.judge!.url}`;
        const v = await askJudgeAbout(config.judge!, toolName, input, cwd, ctx);
        if ("error" in v) { verdict = config.judge!.ifUnavailable === "never" ? "never" : "error"; detail = `${v.error}, so judge.ifUnavailable decides`; }
        else {
          detail = `judge ${v.detail}`;
          if (v.mode === "never" && config.judge!.maxVerdict === "ask") { verdict = "ask"; capped = true; } else verdict = v.mode === "check" ? "ask" : v.mode;
        }
      }
      checks.push({ by, who, verdict, detail });
      if (verdict !== "allow") break;
    }
    let final = combine(checks.map((c) => c.verdict));
    const detail = checks.map((c) => c.detail).join(" · ");
    if (trace) trace.checks = checks.map((c) => ({ by: c.by, who: c.who, verdict: c.verdict, detail: c.detail }));
    // A command built at run time can't be judged from its text, so an "allow" isn't enough.
    const dynamicNote = final === "allow" && d.dynamic ? `, but a command built at run time needs you (${d.dynamic})` : "";
    if (dynamicNote) final = "ask";
    record(config, ctx, {
      event: "decision", tool: toolName, text: auditText(SHELLS.has(toolName) ? String(input.command ?? "") : JSON.stringify(input)), cwd, dial: config.dial,
      session: modelLabel(ctx.model), checks, final, capped,
    });
    if (final === "allow") {
      if (checks.some((c) => c.by === "model")) ctx.ui?.notify?.(`guard · ${config.dial} allowed: ${brief(SHELLS.has(toolName) ? withoutComments(String(input.command ?? "")) : toolName)} — ${detail}`, "info");
      return { ...d, mode: "allow", source: `${d.source}; ${detail}` };
    }
    if (final === "never") return { ...d, mode: "never", source: `${d.source}; ${detail}` };
    return { ...d, mode: "ask", capped: capped || undefined, why: capped ? `${d.why} (a checker flagged it as breaking the rules)` : d.why, source: `${d.source}; ${detail}${dynamicNote}` };
  }

  /** What a call acts on, for the card's code box: the command, the path, or the raw input. */
  const subject = (toolName: string, input: Record<string, unknown>) => ({
    label: toolName,
    text: SHELLS.has(toolName) ? String(input.command ?? "") : typeof input.path === "string" ? input.path : JSON.stringify(input).slice(0, 300),
  });
  /**
   * The Explain button for a call: a clean-session explanation from the "explainer" model in guard-models.json,
   * or DAVE's current one. The answer is kept, so every card for the same call reuses it.
   */
  /** The model that explains calls and suggests patterns: "explainer" in guard-models.json, or DAVE's current one. */
  function helperModel(ctx: any, config: Config): { registry: any; model: any; by: string } | undefined {
    const registry = ctx.modelRegistry;
    const [provider = "", ...id] = (config.models.explainer ?? "").split("/");
    const model = config.models.explainer ? registry?.find(provider, id.join("/")) : ctx.model;
    if (!registry || (!model && !config.models.explainer)) return undefined;
    return { registry, model, by: config.models.explainer ?? `${model.provider}/${model.id}` };
  }
  function explainButton(ctx: any, config: Config, toolName: string, input: Record<string, unknown>): ExplainButton | undefined {
    const helper = helperModel(ctx, config);
    if (!helper) return undefined;
    const { registry, model, by } = helper;
    const text = SHELLS.has(toolName) ? String(input.command ?? "") : JSON.stringify(input, null, 2).slice(0, 4000);
    let answer: Promise<string> | undefined;
    const ask = async () => {
      if (!model) throw new Error(`"explainer": "${by}" isn't one of pi's models (see /model)`);
      return explainCall(registry, model, { tool: toolName, text, folder: ctx.cwd });
    };
    return {
      label: SHELLS.has(toolName) ? "Explain command" : "Explain this call",
      by,
      run: () => (answer ??= ask().catch((error: unknown) => { answer = undefined; throw error; })),
    };
  }

  /** An approval card with the shared title and Esc behaviour. */
  const approval = (card: Omit<QuestionCard, "title" | "escHint" | "tone"> & { tone?: QuestionCard["tone"] }): QuestionCard =>
    ({ title: "guard · approval needed", tone: "ask", escHint: ESC_BLOCKS, ...card });
  // In the follow-up cards (patterns, saved rules), Back returns to the approval; Esc still blocks.
  const BACK: CardOption = { label: "Back", kind: "no" };
  type SaveResult = Mode | "back" | undefined;

  /** How a step was decided, in a few words: "allowed by rule 1", "asks, rule 3", "judge decides, otherCommands". */
  function stepVerdict(s: StepDecision): string {
    const by = s.rule ? (s.rule.n === 0 ? "session pattern" : `rule ${s.rule.n}`) : s.source.split(" in ")[0];
    return { allow: `allowed by ${by}`, ask: `asks, ${by}`, never: `blocked, ${by}`, check: `judge decides, ${by}` }[s.mode];
  }
  const STEP_ICON: Record<Mode, string> = { allow: "✔", ask: "◆", never: "✖", check: "?" };
  const MAX_STEPS_SHOWN = 8;

  /** A decision as card content: the call with what matched highlighted, the deciding rule, and why. */
  function explainDecision(config: Config, d: Decision, toolName: string, input: Record<string, unknown>, cwd: string) {
    const steps = d.steps && d.steps.length > 1 ? d.steps : undefined;
    const call = subject(toolName, input);
    const blocks: CodeBlock[] = [{ ...call, label: steps ? `${call.label} · ${steps.length} steps` : call.label, highlights: d.hits }];
    const details: Array<[string, string]> = [["why", d.source]];
    if (d.rule) blocks.push(ruleBlock(config, d.rule, cwd));
    if (steps) {
      // One row per step. The ones that aren't allowed come first and are never cut; allowed ones fill the rest.
      const risky = steps.filter((s) => s.mode !== "allow"), fine = steps.filter((s) => s.mode === "allow");
      const room = Math.max(0, MAX_STEPS_SHOWN - risky.length);
      [...risky, ...fine.slice(0, room)].forEach((s, i) => details.push([i ? "" : "steps", `${STEP_ICON[s.mode]} ${brief(s.text)} · ${stepVerdict(s)}`]));
      if (fine.length > room) details.push(["", `… ${fine.length - room} more allowed steps`]);
      if (d.hits?.length) details.push(["match", "highlighted: what the steps that aren't allowed matched"]);
    } else if (d.hits?.length) {
      details.push(d.rule ? ["match", `highlighted: what ${d.rule.n === 0 ? "the session pattern" : `rule ${d.rule.n}`} matched`] : ["unknown", "highlighted: the parts no allow rule covers"]);
    }
    details.push(...warnings(call.text, d.steps));
    return { blocks, details };
  }

  /** Warnings for text a person could misread: hidden characters, and program names in lookalike letters. */
  function warnings(text: string, steps?: StepDecision[]): Array<[string, string]> {
    const out: Array<[string, string]> = [];
    const hidden = hiddenCount(text);
    if (hidden) out.push(["warning", `${hidden} hidden or control character${hidden === 1 ? "" : "s"}, shown as ␛ ␍ ▯; the terminal would have obeyed or hidden ${hidden === 1 ? "it" : "them"}`]);
    const odd = (steps ?? []).map((s) => s.text.split(/\s+/)[0]).filter((p) => /[^\x00-\x7f]/.test(p));
    if (odd.length) out.push(["warning", `program name with non-ASCII letters (could be a lookalike): ${[...new Set(odd)].join(", ")}`]);
    return out;
  }

  /** The rule that decided, as written in guard.jsonc (comments and line number included), for the approval card. */
  function ruleBlock(config: Config, r: Rule, cwd: string): CodeBlock {
    if (r.n > 0 && (config.source === CONFIG || config.source === USER_SOURCE)) {
      try {
        const found = arrayElementSource(readFileSync(config.source === CONFIG ? path.join(cwd, CONFIG) : USER_CONFIG, "utf8"), "rules", r.n - 1);
        if (found) return { label: `rule ${r.n} · ${config.source}:${found.line}`, text: found.text };
      } catch { /* unreadable now: show the rule as the guard loaded it */ }
    }
    const { pattern, command, exact, file, tool, mode, why } = r;
    const def = Object.fromEntries(Object.entries({ pattern, command, exact: exact || undefined, file, tool, mode, why }).filter(([, v]) => v !== undefined));
    return { label: r.n === 0 ? "session pattern" : `rule ${r.n} · ${config.source}`, text: JSON.stringify(def) };
  }

  // The rulebook, for the model: why something was blocked or asked, in plain words. It's built from the
  // parsed rules, never the raw file, so the judge's key can't leak through it, and it can't change anything.
  pi.registerTool({
    name: "guard_rules",
    label: "Guard rulebook",
    description: "Look up the safety guard's rules. Use it when a tool call was blocked or needed approval and you want to know why or what is allowed. Pass `command` to see what the guard would do with a shell command, `search` to find rules by word (a program, a file name, a reason), or nothing for the whole rulebook. Read-only: it can't change a rule.",
    parameters: { type: "object", properties: { command: { type: "string", description: "A shell command to check, such as \"git push origin main\"" }, search: { type: "string", description: "Words to find in the rules, such as \"push\" or \".env\"" } }, additionalProperties: false } as TSchema,
    async execute(_id: string, params: unknown, _signal: unknown, _update: unknown, ctx: any) {
      const { command, search } = (params ?? {}) as { command?: string; search?: string };
      const { config } = load(ctx.cwd);
      const out: string[] = [];
      const MEANING: Record<Mode, string> = { allow: "it runs", ask: "the user is asked first, or it's blocked if nobody is there", never: "it is blocked", check: "a decision model or the user decides" };
      out.push(`The guard is ${on ? "on" : "OFF for this session"}. Dial: ${config.dial}. Rules are checked top to bottom and a "never" rule always wins. You can't change the rules; if something is blocked, tell the user what you needed and why.`);
      if (command?.trim()) {
        const input = { command };
        const hits = protectedTouches("bash", input, ctx.cwd);
        for (const h of hits) out.push(h.level === "secret" ? `BLOCKED by built-in protection: ${h.text} is ${h.what}; it is never read or changed.` : h.level === "guard" && h.access === "write" ? `Needs the user to type RUN: changing ${h.text} (${h.what}).` : h.level === "sensitive" && h.access === "write" ? `Always asks: changing ${h.text} (${h.what}).` : "");
        const d = decide(config, "bash", input, ctx.cwd);
        out.push(`Rules: ${d.mode.toUpperCase()}: ${MEANING[d.mode]}. It would ${d.why}. Decided by ${d.source}.`);
        if (d.rule) { const b = ruleBlock(config, d.rule, ctx.cwd); out.push(`${b.label}: ${b.text}`); }
        const bad = catastropheIn("bash", input, ctx.cwd);
        if (bad) out.push(`Last look: this could ${bad}, so it needs the user to type RUN even if allowed.`);
      }
      const words = (search ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      const listed = config.rules.filter((r) => !words.length || words.some((w) => `${ruleBlock(config, r, ctx.cwd).text} ${r.mode}`.toLowerCase().includes(w)));
      if (!command?.trim() || words.length) {
        out.push(words.length ? `Rules matching "${search}": ${listed.length || "none"}` : `All ${config.rules.length} rules:`);
        for (const r of listed.slice(0, 40)) { const b = ruleBlock(config, r, ctx.cwd); out.push(`- ${r.mode.toUpperCase()} · ${b.label}: ${b.text}`); }
        if (listed.length > 40) out.push(`… ${listed.length - 40} more; narrow it with \`search\`.`);
      }
      if (!command?.trim() && !words.length) out.push(`Built in, whatever the rules say: secrets are never read or changed (${PROTECTION_SUMMARY.secret.join(", ")}); the guard's own files (${PROTECTION_SUMMARY.guard.join(", ")}) change only when the user types RUN; ${PROTECTION_SUMMARY.sensitive.join(", ")} always ask.`);
      return { content: [{ type: "text", text: out.filter(Boolean).join("\n") }], details: {} };
    },
  });

  /** What /guard models needs to know about this session. */
  const modelsView = (config: Config, ctx: any): ModelsView => ({
    settings: config.models, dial: config.dial, working: ctx.model, find: (provider, id) => ctx.modelRegistry?.find(provider, id),
    available: ctx.modelRegistry?.getAvailable?.() ?? [], judgeConnected: !!config.judge, file: MODELS_FILE, auditFile: AUDIT_FILE,
  });
  const modelRisk = (config: Config, ctx: any) => riskFor(modelsView(config, ctx), config.models);

  /** A standing reminder in the footer while the most autonomous dial is on. */
  const showDial = (ctx: any) => {
    const wheel = load(ctx.cwd).config.dial === "dave-take-the-wheel";
    if (ctx.hasUI) ctx.ui.setStatus?.("guard-dial", wheel ? "guard · dave-take-the-wheel: never rules ask, a model decides" : undefined);
  };

  pi.on("session_start", async (_event, ctx) => {
    on = true;
    dialOverride = undefined;
    lastBlocked = undefined;
    allowed.clear();
    sessionPatterns.length = 0;
    verdicts.clear();
    const { config } = load(ctx.cwd, ctx);
    if (config.dial === WHEEL) { ctx.ui?.notify?.(`guard: ${WHEEL_WARNING}\n${modelRisk(config, ctx).notes.join("\n")}`, "warning"); showDial(ctx); }
    // Load the judge model now, so the first real check doesn't wait for it. It gets WARM_UP_MS, not
    // coldStartMs: cutting a load short makes Ollama throw it away, and the next call would start over.
    if (config.judge && config.models.judge !== "off") {
      // Nothing waits on the warm-up, so it gets a quiet footer note rather than a spinner.
      // The warm-up can outlive this session (a resume or reload replaces it), and pi throws on any use of a replaced ctx.
      // So the footer is taken now, once, and the late clean-up is allowed to fail quietly.
      const footer = ctx.hasUI ? ctx.ui : undefined;
      const status = (text: string | undefined) => { try { footer?.setStatus?.("guard-judge", text); } catch { /* the session was replaced */ } };
      status(`judge ${config.judge.model}: loading…`);
      void askJudge(config.judge, { tool: "bash", command: "ls", folder: ctx.cwd }, WARM_UP_MS).catch(() => undefined).finally(() => status(undefined));
    }
  });

  /** Create a user-edited, tool-specific pattern after previewing its scope. */
  // Returns the saved mode, "back" to return to the approval card, or undefined when the user pressed Esc.
  async function promptPattern(ctx: any, tool: string, input: Record<string, unknown>, mode: "allow" | "never", explain?: ExplainButton): Promise<SaveResult> {
    const initial = tool === "bash" ? String(input.command ?? "") : String(input.path ?? "");
    const verb = mode === "allow" ? "Allow" : "Deny";
    if (tool === "bash" && !simpleWords(initial)) {
      ctx.ui.notify("A pattern can't cover this command: it has several steps or special characters (|, &&, ;, $, redirects). Use \"Always allow\" for a rule instead, or answer once.", "warning");
      return "back";
    }
    const choices = patternChoices(tool, input, ctx.cwd);
    const helper = helperModel(ctx, load(ctx.cwd).config);
    const GUIDE = "Suggest one for me (AI)…", OWN = "Type my own…";
    let proposal: { glob: string; by?: string; why?: string } | undefined;
    for (;;) {
      // 1. How wide? Plain choices first, then an AI suggestion, then typing it yourself.
      if (!proposal) {
        const selected = await askCard(ctx, approval({
          lead: `${verb} more than just this one ${tool === "bash" ? "command" : `${tool} call`}? Pick how wide the pattern should be.`,
          blocks: [{ label: tool, text: initial }],
          note: "A pattern is the call written out, with * standing for \"any\" in a file name. You'll see exactly what it covers before anything is saved.",
          options: [...choices.map(c => ({ label: c.label, kind: "more" as const })), ...(helper ? [{ label: GUIDE, kind: "more" as const }] : []), { label: OWN, kind: "more" }, BACK],
        }), { explain });
        if (!selected) return undefined;
        if (selected === "Back") return "back";
        if (selected === GUIDE && helper) {
          try {
            const suggestion = await activity.run(ctx, `suggesting a pattern with ${helper.by}`, () => helper.model
              ? guidePattern(helper.registry, helper.model, { tool, text: tool === "bash" ? initial : JSON.stringify(input).slice(0, 2000), folder: ctx.cwd })
              : Promise.reject(new Error(`"explainer": "${helper.by}" isn't one of pi's models (see /model)`)), GUIDE_TIMEOUT_MS);
            const candidate = { tool, glob: suggestion.glob };
            if (!validPattern(candidate) || !patternMatches(candidate, tool, input, ctx.cwd)) {
              ctx.ui.notify(`The suggestion (${suggestion.glob}) doesn't fit the pattern rules or this call, so it was not used. Pick another way.`, "warning");
              continue;
            }
            proposal = { glob: suggestion.glob, by: helper.by, why: suggestion.why };
          } catch (error) {
            ctx.ui.notify(`Couldn't get a suggestion: ${error instanceof Error ? error.message : String(error)}`, "warning");
            continue;
          }
        } else if (selected === OWN) {
          const typed = await ctx.ui.editor(`Type the pattern. Write the call exactly, and use * only inside file names:\n  *.md      any file ending in .md in that folder\n  docs/*    any file in docs\n  docs/**/* any file in docs or below\nThe program, the -flags and the number of arguments must stay the same as in this call.\n\nEsc: go back.`, initial);
          if (!typed?.trim()) continue;
          const candidate = { tool, glob: typed.trim() };
          if (!validPattern(candidate) || !patternMatches(candidate, tool, input, ctx.cwd)) {
            ctx.ui.notify("That pattern doesn't match this call. Shell patterns need the same program, flags and number of arguments; only file names may use *. Shell expansions and symlink paths aren't covered.", "warning");
            continue;
          }
          proposal = { glob: candidate.glob };
        } else {
          const picked = choices.find(c => c.label === selected);
          if (!picked) return "back";
          proposal = { glob: picked.glob };
        }
      }

      // 2. Review: what it means in words, which real files it covers, then save for how long (or change it).
      const pattern = { tool: tool as GuardPattern["tool"], glob: proposal.glob };
      const files = policyFiles(ctx.cwd);
      const preview = previewMatches(pattern, ctx.cwd);
      const risk = riskNote(pattern, mode, ctx.cwd);
      const examples = !preview.wildcard ? "Only this one call: no wildcard."
        : preview.count === 0 ? "No files match right now; it would cover matching files created later."
        : `${preview.count} file${preview.count === 1 ? "" : "s"} match here right now, for example:\n${preview.examples.map(e => `  ${e}`).join("\n")}`;
      const scope = await askCard(ctx, approval({
        lead: `${verb} calls like this, and keep that for how long?`,
        blocks: [
          { label: "in plain words", text: `${verb}: ${describePattern(pattern)}`, prose: true },
          { label: `${tool} pattern`, text: pattern.glob },
          { label: "it would cover", text: examples, prose: true },
          ...(proposal.why ? [{ label: `suggested by ${proposal.by} · AI-written, can be wrong`, text: proposal.why, prose: true }] : []),
          ...(risk ? [{ label: "heads-up", text: risk, prose: true }] : []),
        ],
        details: [["folder", ctx.cwd]],
        note: [
          "Secrets, the guard's own files and explicit never-rules stay protected whatever you save.",
          files.project && files.user ? `"${SCOPE_EVERYWHERE}" saves to ${USER_SOURCE}, which folders without their own ${CONFIG} use. This folder has its own, so it would not apply here.`
            : files.user ? `This folder has no ${CONFIG}, so ${USER_SOURCE} applies here. "${SCOPE_EVERYWHERE}" saves there, for every folder that uses it.`
            : !files.project ? `There is no policy file (${CONFIG} or ${USER_SOURCE}) to save to, so only this session can keep it.` : "",
        ].filter(Boolean).join("\n"),
        options: [
          { label: `Save for ${SCOPE_SESSION.toLowerCase()}`, kind: "yes" },
          ...(files.project ? [{ label: `Save in ${SCOPE_PROJECT.toLowerCase()}`, kind: "always" as const }] : []),
          ...(files.user ? [{ label: `Save ${SCOPE_EVERYWHERE.toLowerCase()}`, kind: "always" as const }] : []),
          { label: "Change the pattern", kind: "more" },
          BACK,
        ],
      }), { explain });
      if (!scope) return undefined;
      if (scope === "Back") return "back";
      if (scope === "Change the pattern") { proposal = undefined; continue; }
      const target = scope === `Save in ${SCOPE_PROJECT.toLowerCase()}` ? files.project : scope === `Save ${SCOPE_EVERYWHERE.toLowerCase()}` ? files.user : undefined;
      const words = !target ? "this session" : target === USER_CONFIG ? "everywhere" : "this project";
      const rule: Rule = { pattern, mode, access: "any", n: 0, why: `use ${tool} matching ${pattern.glob} (${words} pattern)` };
      if (!target) sessionPatterns.unshift({ cwd: ctx.cwd, rule });
      else {
        try {
          insertPatternRule(target, JSON.stringify({ pattern, mode, why: rule.why }));
          cache = undefined;
        } catch (error) {
          ctx.ui.notify(`guard: pattern was not saved to ${target === USER_CONFIG ? USER_SOURCE : CONFIG}: ${error instanceof Error ? error.message : String(error)}`, "warning");
          return "back";
        }
      }
      verdicts.clear();
      ctx.ui.notify(`guard: saved ${words} ${mode} pattern for ${tool}${target ? ` in ${target === USER_CONFIG ? USER_SOURCE : CONFIG}` : ""}.`, "info");
      return mode;
    }
  }

  /**
   * The prefix an "Any command starting …" rule would use, or "" when none is safe to offer.
   * "pip install requests" → "pip install". For programs that run whatever they're given (python3,
   * bash, node, npx, make, env …) only a named script is offered: "python3 tools/report.py".
   */
  function rulePrefix(words: string[]): string {
    if (!words.length) return "";
    const program = baseWord(words[0]);
    if (RUNS_ANYTHING.has(program)) {
      const script = words[1];
      return script && !script.startsWith("-") && /[/.]/.test(script) ? `${program} ${script}` : "";
    }
    return [program, ...(words[1] && /^[a-z][\w-]*$/i.test(words[1]) ? [words[1]] : [])].join(" ");
  }

  // "Always allow" / "Always block": save a rule at the top of guard.jsonc, so the answer sticks.
  // For a multi-step command the rule is for a risky step ("rm -r -- tests"), not the whole script,
  // so it applies wherever that step turns up again. Returns like promptPattern.
  async function saveRuleFromPrompt(ctx: any, d: Decision, command: string, mode: "allow" | "never", explain?: ExplainButton): Promise<SaveResult> {
    const files = policyFiles(ctx.cwd);
    // The rule has to go where it will apply: this folder's own policy if it has one (it replaces the user's here), else the user's.
    let file = files.project ?? files.user;
    if (!file) { ctx.ui.notify(`guard: there is no policy file (${CONFIG} or ${USER_SOURCE}) to save a rule in, so nothing was saved. Answer "Yes, for the rest of this session", or run setup to place a default policy.`, "warning"); return "back"; }
    const risky = (d.steps ?? []).filter((s) => s.mode !== "allow");
    const targets: Array<{ text: string; rule?: Rule }> = risky.length ? risky : [{ text: command, rule: d.rule }];
    const offers = new Map<string, { command: string; exact: boolean; what: string }>();
    for (const target of targets.slice(0, 3)) {
      const line = squash(target.text);
      // "pip install requests" → "pip install"; a lone flag or path after the program isn't part of it.
      const words = shellSteps(line)[0]?.variants.at(-1)?.map((w) => w.text) ?? [];
      const prefix = rulePrefix(words);
      offers.set(`Only "${brief(line)}"`, { command: line, exact: true, what: `"${brief(line)}"` });
      // Saved at the top, a broad allow rule wins over the rule that asked (only "never" rules beat it). Say so.
      const overrides = mode === "allow" && target.rule && target.rule.n > 0 ? ` (wins over rule ${target.rule.n}: ${target.rule.why})` : "";
      if (prefix && prefix !== line) offers.set(`Any command starting "${prefix}"${overrides}`, { command: prefix, exact: false, what: `any "${prefix}" command` });
    }
    const verb = mode === "allow" ? "Always allow" : "Always block";
    const scope = await askCard(ctx, approval({
      lead: `${verb}: which commands should the new rule cover?`,
      blocks: [{ label: "bash", text: command, highlights: d.hits }],
      note: targets.length > 1 ? "This saves one rule. The other highlighted steps will still ask next time." : undefined,
      options: [...[...offers.keys()].map((label) => ({ label, kind: label.startsWith("Only") ? "yes" as const : "always" as const })), BACK],
    }), { explain });
    const offer = scope ? offers.get(scope) : undefined;
    if (!offer) return scope ? "back" : undefined;
    if (files.project && files.user) {
      const where = await askCard(ctx, approval({
        lead: "Save the rule where?",
        blocks: [{ label: "rule", text: `${mode === "allow" ? "allow" : "block"} ${offer.what}` }],
        note: `This folder has its own ${CONFIG}, which replaces ${USER_SOURCE} here. A rule saved to ${USER_SOURCE} will not apply in this folder.`,
        options: [{ label: `This project (${CONFIG})`, kind: "yes" }, { label: `Everywhere (${USER_SOURCE})`, kind: "always" }, BACK],
      }), { explain });
      if (!where) return undefined;
      if (where === "Back") return "back";
      file = where.startsWith("Everywhere") ? files.user : files.project;
    }
    const where = file === USER_CONFIG ? USER_SOURCE : CONFIG;
    const by = mode === "allow" ? "allowed by you" : "blocked by you";
    const why = offer.exact ? `run ${offer.what} (${by})` : `run ${offer.command} (${by})`;
    const rule = offer.exact ? { command: offer.command, exact: true, mode, why } : { command: offer.command, mode, why };
    const note = `// Saved from a guard prompt on ${new Date().toLocaleDateString("en-CA")}${d.source.includes("judge says") ? ` (${d.source.split("judge says ")[1]})` : ""}`;
    const text = readFileSync(file, "utf8");
    const at = /^([ \t]*)"rules"[ \t]*:[ \t]*\[[ \t]*\r?\n/m.exec(text);
    if (!at) { ctx.ui.notify(`guard: couldn't find "rules": [ in ${where}, so nothing was saved.`, "warning"); return "back"; }
    const indent = at[1] + "  ";
    const insert = `${indent}${note}\n${indent}{ ${Object.entries(rule).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(", ")} },\n`;
    writeFileSync(file, text.slice(0, at.index + at[0].length) + insert + text.slice(at.index + at[0].length));
    cache = undefined;
    ctx.ui.notify(`guard: saved rule 1 in ${where}: ${mode} ${offer.what}. Edit or delete it there any time.`, "info");
    return mode;
  }

  pi.on("tool_call", async (event, ctx) => {
    const trace = newTrace();
    const result = await guardCall(event, ctx, trace);
    // One line in the audit log for every call, so /dave world can replay how each was decided. Not while the guard is off.
    if (on) {
      const { config } = load(ctx.cwd);
      record(config, ctx, callEntry({
        tool: event.toolName, input: (event.input ?? {}) as Record<string, unknown>, cwd: ctx.cwd, dial: config.dial,
        session: String(ctx.sessionManager?.getSessionId?.() ?? ""), blocked: !!result,
      }, trace));
    }
    return result;
  });

  async function guardCall(event: any, ctx: any, trace: Trace) {
    // Built-in protection comes first: it holds with the guard off and whatever guard.jsonc says.
    const floor = await protect(event, ctx, trace);
    if (floor?.block) return floor.block;
    const verdict = on && !floor?.approved ? await gate(event, ctx, trace, floor?.sensitive) : undefined;
    if (verdict) return verdict;
    return lastLook(event, ctx, trace);
  }

  /** What a call touches that's on the built-in lists (guard-protect.ts), with how it touches it. */
  function protectedTouches(toolName: string, input: Record<string, unknown>, cwd: string) {
    const touched = SHELLS.has(toolName) ? shellPaths(String(input.command ?? ""), cwd) : toolPaths(toolName, input, cwd);
    return touched.flatMap((t) => {
      const p = t.glob ? (globMayHitSecret(t.abs, cwd) ? { level: "secret" as const, what: "files a pattern could match, including secrets" } : undefined)
        : protection(t.abs, cwd) ?? insideProtection(t.abs, cwd, { write: t.access === "write", readsAll: t.readsAll });
      return p ? [{ ...t, ...p }] : [];
    });
  }

  /**
   * Built-in protection. Secrets: blocked, always. The guard's own files: only with RUN typed by a
   * person. Agent instructions and CI: passed on to the gate, which then always asks.
   */
  async function protect(event: any, ctx: any, trace: Trace): Promise<{ block?: { block: true; reason: string }; approved?: boolean; sensitive?: string } | undefined> {
    const input = (event.input ?? {}) as Record<string, unknown>;
    const hits = protectedTouches(event.toolName, input, ctx.cwd);
    if (!hits.length) return undefined;
    const call = subject(event.toolName, input);
    const marked = (list: typeof hits): CodeBlock[] => [{ ...call, highlights: SHELLS.has(event.toolName) ? list.map(({ start, end }) => ({ start, end })) : [{ start: 0, end: call.text.length }] }];
    const warned = warnings(call.text);
    const secrets = hits.filter((h) => h.level === "secret");
    if (secrets.length) {
      const [first] = secrets;
      const reason = `guard: ${first.text} is ${first.what}, which DAVE may never read or change (built-in protection). Don't try another way; tell the user what you needed it for.${RULES_HINT}`;
      showBlocked(ctx, event.toolName, input, {
        title: "guard · protected", lead: `DAVE tried to use ${first.what}: ${first.text}. That's always blocked.`, blocks: marked(secrets),
        details: [["protected", `${first.what}, on the guard's built-in list; guard.jsonc can't change that`], ...warned, ["told DAVE", reason]],
      });
      trace.protection = { what: `${first.what}: ${first.text}`, asked: false };
      return { block: { block: true, reason } };
    }
    const cfg = load(ctx.cwd).config;
    // Running an installed skill's script (dave.sh config) reads it; it is not a change to the file. Changing a skill still needs RUN.
    const runsSkill = (h: (typeof hits)[number]) => cfg.installedSkills === "allow" && h.runs && !h.changes && inSkillRoot(h.abs);
    const guarded = hits.filter((h) => h.level === "guard" && h.access === "write" && !runsSkill(h));
    // A never rule still wins: no RUN card for something the rules forbid outright; the gate blocks it.
    // Not under dave-take-the-wheel, where the gate wouldn't block it: the guard's own files still need RUN.
    if (guarded.length && on && cfg.dial !== "dave-take-the-wheel" && decide(cfg, event.toolName, input, ctx.cwd).mode === "never") return undefined;
    if (guarded.length) {
      const [first] = guarded;
      const reason = `guard: changing ${first.text} (${first.what}) needs the user to type RUN, and they didn't. Don't try another way; tell the user what you wanted to change and why.${RULES_HINT}`;
      if (!ctx.hasUI) {
        showBlocked(ctx, event.toolName, input, {
          title: "guard · blocked", lead: `DAVE tried to change ${first.what}: ${first.text}. The guard blocked it.`, blocks: marked(guarded),
          details: [["because", "changes to these files need someone to type RUN, and no one was here"], ...warned, ["told DAVE", reason]],
        });
        trace.protection = { what: `${first.what}: ${first.text}`, asked: false };
        return { block: { block: true, reason } };
      }
      trace.protection = { what: `${first.what}: ${first.text}`, asked: true };
      const ok = await confirmRun(ctx, {
        lead: `DAVE wants to change ${first.what}: ${first.text}.`, blocks: marked(guarded),
        note: "This is on the guard's built-in protected list. A model that could change these files without you could switch the guard off. Only allow it if you asked for this change.",
      }, event.toolName, input);
      return ok ? { approved: true } : { block: { block: true, reason } };
    }
    const sensitive = hits.find((h) => h.level === "sensitive" && h.access === "write");
    return sensitive ? { sensitive: `${sensitive.what} (${sensitive.text})` } : undefined;
  }

  /** The red card for a call that needs a person to type RUN. True only when they did. */
  async function confirmRun(ctx: any, card: Pick<QuestionCard, "lead" | "blocks" | "note">, toolName: string, input: Record<string, unknown>): Promise<boolean> {
    const choice = await askCard(ctx, {
      title: "guard · STOP", tone: "danger", escHint: "block this call", ...card,
      options: [{ label: "No, block it", kind: "no" }, { label: "I understand the risk, let me confirm", kind: "more" }],
    }, { explain: explainButton(ctx, load(ctx.cwd).config, toolName, input) });
    if (choice !== "I understand the risk, let me confirm") return false;
    const typed = await ctx.ui.input("Type RUN to run it. Anything else, including Esc, closes this approval and blocks the call; it does not go back.", "");
    return (typed || "").trim() === "RUN";
  }

  // The last look: runs after everything else said yes (see CATASTROPHES).
  async function lastLook(event: any, ctx: any, trace: Trace) {
    const input = (event.input ?? {}) as Record<string, unknown>;
    const what = catastropheIn(event.toolName, input, ctx.cwd);
    if (!what) return undefined;
    const reason = `guard: this would ${what}. It's on the guard's catastrophic list, so it doesn't run without the user typing RUN. Don't try another way; explain to the user what you were trying to do.${what === SYSTEM_WRITE ? KEEP_FILES_HERE : ""}${RULES_HINT}`;
    if (!ctx.hasUI) {
      showBlocked(ctx, event.toolName, input, {
        title: "guard · blocked", lead: `This could ${what}. The guard blocked it.`,
        blocks: [subject(event.toolName, input)],
        details: [["because", "it's on the guard's catastrophic list and no one was here to type RUN"], ["told DAVE", reason]],
      });
      trace.protection = { what, asked: false };
      return { block: true, reason };
    }
    trace.protection = { what, asked: true };
    const ok = await confirmRun(ctx, {
      lead: `This could ${what}.`, blocks: [subject(event.toolName, input)],
      note: "It was allowed, but it's on the guard's list of catastrophic commands. Are you sure?",
    }, event.toolName, input);
    return ok ? undefined : { block: true, reason };
  }

  const TURN_DIAL = "Turn the dial…";
  /**
   * The "Turn the dial" follow-up: pick a setting, then keep it for this session or save it in guard.jsonc.
   * Says plainly when the dial won't change this particular question (a rule or setting asked it).
   * @returns "changed" once it applies, "back" to return to the approval, undefined when Esc closed it.
   */
  async function turnDial(ctx: any, config: Config, d: Decision, explain?: ExplainButton): Promise<"changed" | "back" | undefined> {
    const byDial = d.source.startsWith("dial ");
    const others = DIALS.filter((x) => x !== config.dial) as Dial[];
    const picked = await askCard(ctx, approval({
      lead: `Turn the dial. It's on ${config.dial} now.`,
      blocks: [],
      details: [["this question", `asked by ${d.source.split(";")[0]}`], ...others.map((x): [string, string] => [x, DIAL_HELP[x]])],
      note: byDial
        ? "A looser dial asks less. The built-in protection and the last look never change; your never rules change only under dave-take-the-wheel."
        : "A rule or setting asked this one, so only trust-the-model and dave-take-the-wheel change it; the other dials only change calls no rule covers. The built-in protection and the last look never change; your never rules change only under dave-take-the-wheel.",
      options: [...others.map((x) => ({ label: x, kind: "more" as const })), BACK],
    }), { explain });
    if (!picked) return undefined;
    if (picked === "Back") return "back";
    const dial = picked as Dial;
    const view = modelsView(config, ctx);
    const after = riskFor(view, config.models, dial);
    let needed = confirmNeeded(riskFor(view, config.models), after);
    if (dial === WHEEL && (needed === "none" || needed === "enter")) needed = "yes";
    if (needed === "yes" || needed === "RUN") {
      const sure = await askCard(ctx, approval({
        tone: "danger", lead: dial === WHEEL ? "Let DAVE take the wheel?" : `Let a model review calls under ${dial}?`, blocks: [],
        note: [dial === WHEEL ? WHEEL_WARNING : "", describeRisk(after), reviewerHint(view, dial)].filter(Boolean).join("\n\n"),
        options: [{ label: needed === "RUN" ? "Continue, then type RUN" : "Yes, I accept this", kind: "yes" }, BACK],
      }), { explain });
      if (!sure) return undefined;
      if (sure === "Back") return "back";
      if (needed === "RUN" && ((await ctx.ui.input("Type RUN to accept this setting. Anything else closes this card and keeps the current dial.", "")) || "").trim() !== "RUN") return undefined;
    }
    const scope = await askCard(ctx, approval({
      lead: `Set the dial to ${dial}?`,
      blocks: [],
      details: [["effect", DIAL_HELP[dial]]],
      options: [{ label: "This session", kind: "yes" }, { label: `Save in ${savedWhere(ctx.cwd)}`, kind: "always" }, BACK],
    }), { explain });
    if (!scope) return undefined;
    if (scope === "Back") return "back";
    if (scope.startsWith("Save in ")) {
      try { setDial(effectiveFile(ctx.cwd), dial); dialOverride = undefined; cache = undefined; }
      catch (err) { ctx.ui.notify(`guard: couldn't save the dial (${err instanceof Error ? err.message : String(err)}); using it for this session only.`, "warning"); dialOverride = dial; }
    } else dialOverride = dial;
    verdicts.clear();
    record(config, ctx, { event: "setting", what: "dial", from: config.dial, to: dial, scope: scope === "This session" ? "session" : "saved", level: after.level });
    ctx.ui.notify(`guard: dial is now ${dial}${scope === "This session" ? " for this session" : ` (saved in ${savedWhere(ctx.cwd)})`}.${dial === "dave-take-the-wheel" ? `\n${WHEEL_WARNING}` : ""}${reviewerHint(view, dial) ? `\n${reviewerHint(view, dial)}` : ""}`, dial === "dave-take-the-wheel" ? "warning" : "info");
    showDial(ctx);
    return "changed";
  }

  /** "Allow it for the rest of this session" for a step that can't be written as a pattern (a redirect, a substitution): cwd and its text. */
  const stepGrants = new Set<string>();

  /**
   * A shell line with several steps that aren't allowed is reviewed one step at a time: each gets its own card and its own
   * answer (once, this session, a saved pattern, a saved rule, or block), so what gets saved is tuned to single commands and
   * steps already covered by a rule or pattern pass silently. The line runs only when every step was approved.
   */
  async function reviewSteps(ctx: any, d: Decision, config: Config, trace: Trace, button?: ExplainButton): Promise<{ block: true; reason: string } | undefined> {
    const said = `Don't try another way; ask the user what to do instead.`;
    const all = d.steps ?? [];
    const pending = all.filter((s) => s.mode !== "allow" && !stepGrants.has(`${ctx.cwd}\n${s.text}`));
    const approved = new Set<StepDecision>();
    for (const [index, step] of pending.entries()) {
      const glob = exactGlob(step.text);
      const options: CardOption[] = [
        { label: "Allow this step once", kind: "yes" },
        { label: "Allow it for the rest of this session", kind: "yes" },
        ...(d.capped ? [] : [...(glob ? [{ label: "Allow a pattern…", kind: "more" as const }] : []), { label: ALWAYS_ALLOW, kind: "always" as const }]),
        { label: ALWAYS_BLOCK, kind: "always" },
        { label: "No, block the whole command", kind: "no" },
      ];
      for (;;) {
        const choice = await askCard(ctx, approval({
          tone: d.capped ? "danger" : "ask",
          lead: `Step ${index + 1} of ${pending.length} that needs an answer: DAVE wants to ${step.why}. Allow this step?`,
          blocks: [{ label: `this step · ${all.indexOf(step) + 1} of ${all.length} in the command`, text: step.text }],
          details: all.map((s, i) => [i ? "" : "all steps", `${s === step ? "▶" : approved.has(s) ? "✔" : STEP_ICON[s.mode]} ${brief(s.text)} · ${s === step ? "asking now" : approved.has(s) ? "approved just now" : stepVerdict(s)}`] as [string, string]),
          note: `Each step is answered on its own, and the command runs only if every step is approved.${index === 0 ? " (Set compoundCommands to \"whole\" in guard.jsonc for one question per command.)" : ""}`,
          options,
        }), { explain: button });
        if (choice) trace.answers.push(choice);
        if (choice === "Allow it for the rest of this session") {
          if (glob) sessionPatterns.unshift({ cwd: ctx.cwd, rule: { pattern: { tool: "bash", glob }, mode: "allow", access: "any", n: 0, why: `run ${brief(step.text)} (this session)` } });
          else stepGrants.add(`${ctx.cwd}\n${step.text}`);
        }
        if (choice === "Allow this step once" || choice === "Allow it for the rest of this session") { approved.add(step); break; }
        if (choice === "Allow a pattern…") {
          const saved = await promptPattern(ctx, "bash", { command: step.text }, "allow", button);
          if (saved === "back") continue;
          if (saved === "allow") { approved.add(step); break; }
          return { block: true, reason: `guard: the user closed the approval; this call was not approved. ${said}` };
        }
        if (choice === ALWAYS_ALLOW || choice === ALWAYS_BLOCK) {
          const saved = await saveRuleFromPrompt(ctx, { ...d, steps: [step] }, step.text, choice === ALWAYS_ALLOW ? "allow" : "never", button);
          if (saved === "back") continue;
          if (saved === "allow") { approved.add(step); break; }
          return { block: true, reason: saved === "never" ? `guard: the user blocked this for good. ${said}` : `guard: the user closed the approval; this call was not approved. ${said}` };
        }
        return { block: true, reason: `guard: you said no to "${step.why}". ${said}` };
      }
    }
    return undefined;
  }

  // `sensitive` names a built-in "always ask" file the call changes (AGENTS.md, CI): it can't be allowed silently.
  async function gate(event: any, ctx: any, trace: Trace, sensitive?: string) {
    const { config } = load(ctx.cwd, ctx);
    const input = (event.input ?? {}) as Record<string, unknown>;
    const first = decide(config, event.toolName, input, ctx.cwd);
    trace.first = { layer: layerOfRule(first.rule), says: first.mode, source: first.source, why: first.why };
    if (first.steps) trace.steps = first.steps.length;
    let d = await resolve(config, first, event.toolName, input, ctx.cwd, ctx, trace);
    if (sensitive && d.mode === "allow") d = { ...d, mode: "ask", why: `change ${sensitive}`, source: `built-in protection: ${sensitive} always asks` };
    const approvalKey = JSON.stringify([ctx.cwd, event.toolName, input]);
    let mode = d.mode;
    // DAVE never turns an approval requirement into implicit permission.
    if (mode === "ask" && allowed.has(approvalKey)) mode = "allow";
    // With nobody to answer (print mode, a crew worker), "ask" is blocked: no answer is never a yes.
    if (mode === "ask" && !ctx.hasUI) { mode = "never"; trace.nobodyThere = true; }
    if (mode === "allow") return undefined;
    if (mode === "never") {
      const reason = `guard: DAVE may not ${d.why} (${d.source}). Don't try another way; tell the user what you wanted to do so they can decide.${RULES_HINT}`;
      const { blocks, details } = explainDecision(config, d, event.toolName, input, ctx.cwd);
      if (d.mode === "ask") details.push(["because", "it needed your approval and no one was here to ask"]);
      details.push(["told DAVE", reason]);
      showBlocked(ctx, event.toolName, input, { title: "guard · blocked", lead: `DAVE tried to ${d.why}. The guard blocked it.`, blocks, details });
      return { block: true, reason };
    }
    const isShell = SHELLS.has(event.toolName);
    // Several steps that need an answer: one question per step (compoundCommands), so what is saved is tuned to single commands.
    if (isShell && config.compoundCommands === "each-step" && (d.steps?.filter((s) => s.mode !== "allow").length ?? 0) > 1) {
      return reviewSteps(ctx, d, config, trace, explainButton(ctx, config, event.toolName, input));
    }
    const choices: CardOption[] = [{ label: "Yes, once", kind: "yes" }, { label: "Yes, for the rest of this session", kind: "yes" }, { label: "No", kind: "no" }];
    const alwaysAllow: CardOption = { label: ALWAYS_ALLOW, kind: "always" }, alwaysBlock: CardOption = { label: ALWAYS_BLOCK, kind: "always" };
    // A call the judge flagged as dangerous can be allowed once or for the session, but not saved as "always".
    if (isShell) choices.push(...(d.capped ? [alwaysBlock] : [alwaysAllow, alwaysBlock]));
    choices.push({ label: TURN_DIAL, kind: "more" });
    // A pattern covers one simple command: for a shell line, the first risky step that is one.
    // Compound shell syntax can't be a pattern, so the option only shows when there's such a step.
    const command = String(input.command ?? "");
    const patternStep = event.toolName === "bash" ? (d.steps?.filter((s) => s.mode !== "allow") ?? [{ text: command }]).find((s) => simpleWords(s.text)) : undefined;
    if (patternStep || ["read", "edit", "write"].includes(event.toolName)) {
      choices.push(...(d.capped ? ["Deny a pattern…"] : ["Allow a pattern…", "Deny a pattern…"]).map(label => ({ label, kind: "more" as const })));
    }
    const patternInput = patternStep ? { command: patternStep.text } : input;
    const { blocks, details } = explainDecision(config, d, event.toolName, input, ctx.cwd);
    const button = explainButton(ctx, config, event.toolName, input);
    const said = `Don't try another way; ask the user what to do instead.`;
    // Back in a follow-up card (or a pattern that can't be saved) returns here; Esc anywhere blocks.
    for (;;) {
      const choice = await askCard(ctx, approval({ tone: d.capped ? "danger" : "ask", lead: `DAVE wants to ${d.why}. Allow it?`, blocks, details, options: choices }), { explain: button });
      if (choice) trace.answers.push(choice);
      if (choice === TURN_DIAL) {
        const turned = await turnDial(ctx, config, d, button);
        if (turned === "back") continue;
        // The call is decided again under the new dial, so the new setting answers this question too.
        if (turned === "changed") return gate(event, ctx, trace, sensitive);
        return { block: true, reason: `guard: the user closed the approval; this call was not approved. ${said}` };
      }
      if (choice === "Allow a pattern…" || choice === "Deny a pattern…") {
        const saved = await promptPattern(ctx, event.toolName, patternInput, choice === "Allow a pattern…" ? "allow" : "never", button);
        if (saved === "back") continue;
        if (saved === "allow") return undefined;
        return { block: true, reason: saved === "never" ? `guard: the user denied this pattern. ${said}` : `guard: the user closed the approval; this call was not approved. ${said}` };
      }
      if (choice === ALWAYS_ALLOW || choice === ALWAYS_BLOCK) {
        const saved = await saveRuleFromPrompt(ctx, d, command, choice === ALWAYS_ALLOW ? "allow" : "never", button);
        if (saved === "back") continue;
        if (saved === "allow") return undefined;
        if (saved === "never") return { block: true, reason: `guard: the user blocked this for good. ${said}` };
        return { block: true, reason: `guard: the user closed the approval; this call was not approved. ${said}` };
      }
      if (choice === "Yes, for the rest of this session") allowed.add(approvalKey);
      if (choice?.startsWith("Yes")) return undefined;
      return { block: true, reason: `guard: you said no to "${d.why}". ${said}` };
    }
  }

  // /guard judge [setup | off]: connect the decision model, separately from DAVE's own model.
  async function judgeCommand(action: string, ctx: any) {
    const say = (s: string, level: "info" | "warning" | "error" = "info") => ctx.ui.notify(s, level);
    const file = policyFiles(ctx.cwd).project ?? policyFiles(ctx.cwd).user ?? path.join(ctx.cwd, CONFIG);
    const sample = { tool: "bash", command: "ls -la", folder: ctx.cwd };
    const probe = async (link: JudgeLink) => {
      const started = Date.now();
      const judge = { ...JUDGE_DEFAULTS, ...link };
      const v = await activity.run(ctx, `judge ${link.model} · testing ${link.url}`, () => askJudge(judge, sample), judgeTimeout(judge).ms);
      return "error" in v ? `✗ ${v.error}` : `✓ answered in ${Date.now() - started} ms (ls -la → ${v.mode}; ${v.detail})`;
    };

    if (action === "off") {
      saveJudgeFile(undefined);
      const { config } = load(ctx.cwd);
      if (config.otherCommands === "check" && mtimeOf(file) >= 0) setOtherCommands(file, undefined);
      verdicts.clear();
      return show(ctx, noticeCard("guard · judge", "Judge disconnected.", "info", [{ badge: "OFF", tone: "muted", text: `Removed ${JUDGE_FILE}`, sub: "Commands no rule matches go back to the dial." }]));
    }

    if (action === "setup") {
      const current = readJudgeFile();
      const url = cleanUrl((await ctx.ui.input("Decision model address (Ollama, port 11434):", current?.url || "http://localhost:11434")) || current?.url || "http://localhost:11434");
      if (!/^https?:\/\//i.test(url)) return say("The address should start with http:// or https://", "error");
      const keyChoice = await ctx.ui.select("Does it need an API key?", [
        "No key (local Ollama)",
        "Read it from an environment variable",
        "Type it here (it shows on screen; ./setup.sh --judge hides it)",
      ]);
      if (!keyChoice) return;
      let apiKey = "";
      if (keyChoice.startsWith("Read")) {
        const name = ((await ctx.ui.input("Environment variable name:", "JUDGE_API_KEY")) || "JUDGE_API_KEY").trim().replace(/^\$/, "");
        apiKey = "$" + name;
      } else if (keyChoice.startsWith("Type")) {
        apiKey = ((await ctx.ui.input("API key:", "")) || "").trim();
      }
      const resolvedKey = apiKey.startsWith("$") ? process.env[apiKey.slice(1)] || "" : apiKey;
      say(`Looking for decision models at ${url} …`);
      const found = await decisionModels(url, resolvedKey);
      let model = "";
      if (found.length) {
        const pick = await ctx.ui.select("Which decision model?", [...found, "Another name…"]);
        if (!pick) return;
        model = pick === "Another name…" ? "" : pick;
      }
      if (!model) model = ((await ctx.ui.input("Model name:", current?.model || "clef:27b")) || current?.model || "clef:27b").trim();

      const link = { url, model, apiKey: resolvedKey, from: JUDGE_FILE };
      const result = await probe(link);
      const ctxWarning = contextWarning(await judgeContext(link));
      if (result.startsWith("✗")) {
        const keep = await ctx.ui.select(`The judge didn't answer: ${result.slice(2)}\n\nSave it anyway?`, ["Save anyway", "Cancel"]);
        if (keep !== "Save anyway") return say("Nothing saved.", "warning");
      }
      saveJudgeFile({ url, model, apiKey });
      verdicts.clear();
      const { config } = load(ctx.cwd);
      let routed = config.otherCommands === "check";
      if (!routed && mtimeOf(file) >= 0) {
        const yes = await ctx.ui.select("Send shell commands that no rule matches to the judge?", ["Yes, check them", "Not now (use mode \"check\" in rules yourself)"]);
        if (yes?.startsWith("Yes")) { setOtherCommands(file, "check"); routed = true; }
      }
      return show(ctx, noticeCard("guard · judge", `Judge connected: ${model} at ${url}${apiKey ? (apiKey.startsWith("$") ? ` (key from ${apiKey})` : " (with key)") : ""}`, result.startsWith("✗") ? "ask" : "info", [
        { badge: result.startsWith("✗") ? "FAIL" : "OK", tone: result.startsWith("✗") ? "bad" : "good", label: "check", text: result.slice(2) },
        ...(ctxWarning ? [{ badge: "NOTE", tone: "warn" as const, text: ctxWarning }] : []),
        { badge: "SAVED", tone: "good", text: `${JUDGE_FILE}, outside this repo`, sub: "DAVE's own model connection is unchanged" },
        { badge: routed ? "ON" : "OFF", tone: routed ? "good" as const : "muted" as const, text: routed ? `commands no rule matches now go to the judge ("otherCommands": "check")` : `the judge decides only where a rule says "mode": "check"` },
      ], `Try: /guard test python3 -c "import os; os.remove('notes.md')"`));
    }

    // /guard judge: status and a live check
    const { config } = load(ctx.cwd);
    if (!config.judge) return show(ctx, judgeCard({ connected: false }));
    say(`Checking ${config.judge.model} at ${config.judge.url} …`);
    const result = await probe(config.judge);
    return show(ctx, judgeCard({
      connected: true, model: config.judge.model, url: config.judge.url, withKey: !!config.judge.apiKey, from: config.judge.from,
      answered: result.slice(2), failed: result.startsWith("✗"),
      settings: `otherCommands: ${config.otherCommands ?? "not set (the dial decides)"} · allow only at ${Math.round(config.judge.allowAt * 100)}%+ · if unreachable: ${config.judge.ifUnavailable} · strictest verdict: ${config.judge.maxVerdict}`,
    }));
  }

  pi.registerCommand("guard", {
    description: "Safety interlock: show rules, /guard explain [cmd], /guard clear-patterns, /guard dial [setting [save]], /guard models [setting value], /guard audit [n], /guard test <cmd>, /guard test-read|test-file <path>, /guard judge [setup|off], /guard off|on",
    handler: async (args, ctx) => {
      const [sub, ...restWords] = (args || "").trim().split(/\s+/);
      const rest = (args || "").trim().slice(sub.length).trim();
      const { config, problems } = load(ctx.cwd);
      const say = (s: string, level: "info" | "warning" = "info") => ctx.ui.notify(s, level);

      if (sub === "explain") {
        // /guard explain <command> explains any command; bare, the last call the guard blocked.
        const target = rest ? { toolName: "bash", input: { command: rest } as Record<string, unknown> } : lastBlocked;
        if (!target) return say("guard: nothing has been blocked this session. /guard explain <command> explains any command.");
        const button = explainButton(ctx, config, target.toolName, target.input);
        if (!button) return say('guard: no model to explain with. Pick one with /model, or set one with /guard models explainer provider/model.', "warning");
        let text: string;
        try {
          text = await activity.run(ctx, `explaining with ${button.by}`, button.run, EXPLAIN_TIMEOUT_MS);
        } catch (error) {
          return say(`guard: couldn't explain: ${error instanceof Error ? error.message : String(error)}`, "warning");
        }
        appendCard(ctx, {
          tone: "info", title: "guard · explanation", lead: rest ? "What this command does:" : "What the last blocked call does:",
          blocks: [subject(target.toolName, target.input), { label: `explained by ${button.by} · AI-written, can be wrong`, text, prose: true }],
        });
        return;
      }
      if (sub === "dial") {
        const want = restWords[0];
        if (!want) return show(ctx, dialCard(config.dial, DIALS.map((x) => ({ name: x, help: DIAL_HELP[x as Dial] })), !!dialOverride));
        if (!DIALS.includes(want)) return show(ctx, noticeCard("guard · dial", `"${want}" isn't a dial setting.`, "ask", [], `Choose one of: ${DIALS.join(", ")}`));
        const view = modelsView(config, ctx);
        const after = riskFor(view, config.models, want);
        let needed = confirmNeeded(riskFor(view, config.models), after);
        if (want === WHEEL && (needed === "none" || needed === "enter")) needed = "yes";
        const word = restWords.find((w) => w === "yes" || w === "RUN");
        const hint = reviewerHint(view, want);
        const riskRows = [
          ...(want === WHEEL ? [{ badge: "RISK", tone: "bad" as const, text: WHEEL_WARNING }] : []),
          ...(after.level ? [{ badge: `LEVEL ${after.level}`, tone: (after.level >= 3 ? "bad" : "warn") as "bad" | "warn", text: after.notes.join(" ") }] : []),
          ...(hint ? [{ badge: "NOTE", tone: "info" as const, text: hint }] : []),
        ];
        if (!accepted(needed, word)) {
          const say2 = needed === "RUN" ? "RUN" : "yes";
          return show(ctx, noticeCard("guard · dial", `Not changed: ${want} needs your OK first.`, needed === "RUN" ? "danger" : "ask", riskRows, `To turn it on anyway, add "${say2}": /guard dial ${want} ${say2} [save]`));
        }
        const saving = restWords.includes("save");
        record(config, ctx, { event: "setting", what: "dial", from: config.dial, to: want, scope: saving ? "saved" : "session", level: after.level });
        const tone = want === WHEEL ? "danger" : "info";
        if (saving) {
          try { setDial(effectiveFile(ctx.cwd), want as Dial); dialOverride = undefined; cache = undefined; verdicts.clear(); showDial(ctx); return show(ctx, noticeCard("guard · dial", `Dial is now ${want} (saved in ${savedWhere(ctx.cwd)}).`, tone, riskRows)); }
          catch (err) { return say(`guard: couldn't save the dial (${err instanceof Error ? err.message : String(err)}).`, "warning"); }
        }
        dialOverride = want as Dial;
        verdicts.clear();
        showDial(ctx);
        return show(ctx, noticeCard("guard · dial", `Dial is now ${want} for this session.`, tone, riskRows, `Add "save" to keep it in ${savedWhere(ctx.cwd)}.`));
      }
      if (sub === "models") {
        const result = modelsCommand(restWords, modelsView(config, ctx));
        if (result.next) {
          try {
            saveModelSettings(MODELS_FILE, result.next);
            cache = undefined;
            verdicts.clear();
            if (config.models.audit || result.next.audit) appendAudit(AUDIT_FILE, { event: "setting", ...result.changed, scope: "saved" });
          } catch (err) { return say(`guard: couldn't save ${MODELS_FILE} (${err instanceof Error ? err.message : String(err)}); nothing changed.`, "warning"); }
        }
        return show(ctx, result.card);
      }
      if (sub === "audit") {
        const n = Math.min(50, Math.max(1, Number(restWords[0]) || 10));
        let raw: string[];
        try { raw = readFileSync(AUDIT_FILE, "utf8").trim().split("\n").slice(-n); }
        catch { return show(ctx, noticeCard("guard · audit", "No audit log yet.", "info", [{ ...(config.models.audit ? { badge: "ON", tone: "good" as const } : { badge: "OFF", tone: "muted" as const }), text: config.models.audit ? "It starts with the first model or judge decision." : "Auditing is off: /guard models audit on." }], AUDIT_FILE)); }
        const rows = raw.map((line) => {
          try {
            const e = JSON.parse(line);
            const when = String(e.ts ?? "").replace("T", " ").slice(5, 16);
            if (e.event === "setting") return { when, event: "setting", text: `${e.what}: ${e.from} → ${e.to}`, sub: `level ${e.level ?? 0} · ${e.scope ?? ""}` };
            if (e.event === "call") return { when, event: "call", badge: e.final === "block" ? "never" : "allow", text: `${e.tool}: ${e.text}`, sub: `decided by ${e.by}` };
            return { when, event: "decision", badge: String(e.final), text: `${e.tool}: ${e.text}`, sub: (e.checks ?? []).map((c: any) => `${c.by} said ${c.verdict}`).join(" · ") };
          } catch { return { when: "", event: "decision", badge: "ask", text: line.slice(0, 120), sub: "unreadable line" }; }
        });
        return show(ctx, auditCard(AUDIT_FILE, rows));
      }
      if (sub === "clear-patterns") {
        sessionPatterns.length = 0;
        return show(ctx, noticeCard("guard · patterns", "Session patterns cleared.", "info", [], "Project patterns remain in .pi/guard.jsonc."));
      }
      if (sub === "off") {
        on = false;
        return show(ctx, noticeCard("guard · OFF", `Rules in ${config.source} and the judge are skipped for this session.`, "danger", [{ badge: "RUN", tone: "warn", text: "The last look for catastrophic commands still runs, and so does the built-in protection of secrets." }], "/guard on turns the rules back on."));
      }
      if (sub === "on") {
        on = true;
        allowed.clear();
        sessionPatterns.length = 0;
        verdicts.clear();
        return show(ctx, noticeCard("guard · ON", `Rules from ${config.source} apply again.`, "info", [], "Session approvals and judge answers were cleared."));
      }
      if (sub === "judge") return judgeCommand(restWords[0] || "", ctx);
      if ((sub === "test" || sub === "test-file" || sub === "test-read") && restWords.length) {
        // The same path as a real call: built-in protection first, then the rules and the judge.
        const [toolName, input]: [string, Record<string, unknown>] = sub === "test" ? ["bash", { command: rest }] : [sub === "test-read" ? "read" : "write", { path: rest }];
        const label = sub === "test" ? rest : `${toolName} ${rest}`;
        const hits = protectedTouches(toolName, input, ctx.cwd);
        const secret = hits.find((h) => h.level === "secret");
        if (secret) return show(ctx, testCard({ label, verdict: "never", why: `use ${secret.what} (${secret.text})`, source: "built-in protection; guard.jsonc can't change it", off: !on }));
        const guarded = hits.find((h) => h.level === "guard" && h.access === "write");
        if (guarded) return show(ctx, testCard({ label, verdict: "run", why: `change ${guarded.what} (${guarded.text})`, source: "built-in protection: runs only if you type RUN; blocked when nobody is there", lastLook: catastropheIn(toolName, input, ctx.cwd), off: !on }));
        let d = await resolve(config, decide(config, toolName, input, ctx.cwd), toolName, input, ctx.cwd, ctx);
        const sensitive = hits.find((h) => h.level === "sensitive" && h.access === "write");
        if (sensitive && d.mode === "allow") d = { ...d, mode: "ask", why: `change ${sensitive.what} (${sensitive.text})`, source: "built-in protection: always asks" };
        return show(ctx, testCard({
          label, verdict: d.mode, why: d.why, source: d.source, off: !on, lastLook: catastropheIn(toolName, input, ctx.cwd),
          steps: d.steps && d.steps.length > 1 ? d.steps.map((st) => ({ mode: st.mode, text: brief(st.text), verdict: stepVerdict(st) })) : undefined,
        }));
      }
      show(ctx, statusCard({
        on, source: config.source, dial: config.dial, dialHelp: DIAL_HELP[config.dial], dialThisSessionOnly: !!dialOverride,
        rules: config.rules.map((r) => ({
          n: r.n, mode: r.mode,
          kind: r.command ? (r.exact ? "exact command" : "command") : r.file ? `file (${r.access === "write" ? "changes only" : r.access})` : r.pattern ? "pattern" : "tool",
          targets: (r.pattern ? [`${r.pattern.tool} ${r.pattern.glob}`] : (r.command || r.file || r.tool)!).join(", "), why: r.why,
        })),
        settings: [
          ["other commands", config.otherCommands ?? "decided by the dial"], ["changes outside this folder", config.outsideThisFolder], ["reads outside this folder", config.readOutsideThisFolder],
          ["installed skills (read, run)", config.installedSkills], ["read-only commands here", config.readOnlyCommands], ["destructive MCP tools", config.destructiveTools], ["when nobody can answer", config.noOneToAsk],
        ],
        builtin: PROTECTION_SUMMARY,
        judge: config.judge && { model: config.judge.model, url: config.judge.url, withKey: !!config.judge.apiKey, from: config.judge.from, allowAt: config.judge.allowAt, ifUnavailable: config.judge.ifUnavailable, maxVerdict: config.judge.maxVerdict },
        models: { modelCheck: config.models.modelCheck, judge: config.models.judge, first: config.models.first, audit: config.models.audit },
        sessionAllowed: [...allowed].map((k) => { const [, tool, input] = JSON.parse(k) as [string, string, Record<string, unknown>]; return subject(tool, input).text; }),
        sessionPatterns: sessionPatterns.filter((p) => p.cwd === ctx.cwd).map((p) => `${p.rule.mode}: ${p.rule.pattern!.tool} ${p.rule.pattern!.glob}`),
        problems,
      }));
    },
  });
}
