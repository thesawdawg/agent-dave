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
// with /guard judge setup. It's saved to ~/.pi/agent/guard-judge.json.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { registerDaveCommandGroup, type DaveCommandGroup } from "../lib/dave-command-groups.ts";
import { yieldToLoadedCopy } from "../lib/single-copy.ts";
import { chmodSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { askCard, hiddenCount, plainPrompt, type CardContext, type CardOption, type CodeBlock, type ExplainButton, type QuestionCard } from "../lib/question-card.ts";
import { baseWord, shellSteps, squash, withoutComments, type Step } from "../lib/guard-command.ts";
import { heredocLabel, heredocPreview, leadingHeredoc } from "../lib/guard-heredoc.ts";
import { arrayElementSource } from "../lib/jsonc-source.ts";
import { blockedCards, type BlockedCard } from "../lib/blocked-card.ts";
import { EXPLAIN_TIMEOUT_MS, explainCall } from "../lib/command-explainer.ts";
import { CHECK_COLD_MS, CHECK_TIMEOUT_MS, CHECK_WARM_FOR_MS, checkCall, warmUp } from "../lib/model-check.ts";
import { AUDIT_FILE_NAME, appendAudit, auditText, type AuditEntry } from "../lib/guard-audit.ts";
import { callEntry, layerOfRule, newTrace, type Trace } from "../lib/guard-trail.ts";
import { auditCard, dialCard, judgeCard, noticeCard, statusCard, testCard } from "../lib/guard-cards.ts";
import { accepted, confirmNeeded, describeRisk, modelsCommand, reviewerHint, riskFor, type ModelsView } from "../lib/guard-models-command.ts";
import { editTrust, trustsReads, updateGrants } from "../lib/guard-model-trust.ts";
import { outboundFolder, outboundInput, outboundText } from "../lib/guard-disclose.ts";
import { currentKey, keyLabel, withhold } from "../lib/guard-isolation.ts";
import { destination } from "../lib/net-scope.ts";
import type { ModelRef } from "../lib/guard-models.ts";
import { MODEL_DEFAULTS, WHEEL, checkersFor, combine, endpointOf, parseModelSettings, pickChecker, readModelSettings, saveModelSettings, type Checker } from "../lib/guard-models.ts";
import type { TSchema } from "typebox";
import { activityBoard } from "../lib/activity.ts";
import { notifyReadable, renderToolResult } from "../lib/terminal-text.ts";
import { TASK_ENV, TASK_FLAG, readTaskRules, withTaskRules, type TaskRules } from "../lib/guard-task.ts";
import { AGENT_EXTENSIONS_READONLY, PROTECTION_SUMMARY, agentFileAccess, globMayHitAgentExtensions, globMayHitSecret, inAgentSkills, inSkillRoot, insideProtection, protectTaskRules, protection, realish } from "../lib/guard-protect.ts";
import { cdTarget, expandHome, shellPaths, toolPaths, type TouchedPath } from "../lib/guard-paths.ts";
import {
  AGENT_DIR, CONFIG_NAME, DIALS, DIAL_HELP, JUDGE_DEFAULTS, JUDGE_FILE, MODELS_FILE, MODES, USER_CONFIG, USER_SOURCE,
  cleanUrl, effectiveFile, fileMatches, insertRule, isTrusting, linkFrom, mtimeOf, parseJsonc, policyFiles, readJudgeFile, ruleId,
  savedWhere, saveJudgeFile, setDial, setOtherCommands, stampOf, validate,
  type Config, type Decision, type Dial, type Judge, type JudgeLink, type JudgeRules, type Mode, type Rule, type StepDecision,
} from "../lib/guard-config.ts";
import { decide as decideCall, HARMLESS, READS, SHELLS, WRITES } from "../lib/guard-decide.ts";
import { fileURLToPath } from "node:url";
import { BASE_FILE, findBase, templateVersion } from "../lib/policy-base.ts";
import { setupDetails } from "../lib/setup-menu.ts";
import { guardMenu, registerGuardSetup, setupPolicy } from "../lib/guard-setup.ts";
import { applyUpgrade, describeKey, loosens, planUpgrade, previewLines, readPolicy, type Choice, type Item } from "../lib/policy-merge.ts";
import { writeUpgrade } from "../lib/policy-write.ts";
import { bypassCovers, LEVEL_HELP, onAgentEnd, onAgentStart, onModelChange, startBypass, type BypassLevel, type BypassScope, type BypassState } from "../lib/guard-bypass.ts";
import { startDrillServer, type DrillApp } from "../../docs/guard-review/drill/server.ts";
import { runDrillCommand } from "../lib/drill-command.ts";
import { openWorldUrl } from "../lib/world-launch.ts";
import {
  APPROVALS_FILE, addApproval, addEverywhere, approvalsFor, ladder, makeApproval, removeApproval,
  type Approval, type Rung,
} from "../lib/guard-approvals.ts";
import { personOnly, reviewerMayClear, type EffectFacts } from "../lib/guard-effects.ts";
import os from "node:os";
import path from "node:path";

/** What Esc does on every approval card: it closes the approval and blocks the call, with no way back. */
const ESC_BLOCKS = "block this call · nothing saved";
const AUDIT_FILE = path.join(AGENT_DIR, AUDIT_FILE_NAME);
/** This checkout's root: templates/guard.jsonc is the upgrade target for the user policy. */
const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const TEMPLATE_FILE = path.join(REPO_DIR, "templates", "guard.jsonc");
// How long Ollama keeps the judge model loaded after a call. Past this, the next call loads it again.
const KEEP_ALIVE_MIN = 30;
// The background warm-up's limit. Ollama drops a half-done load when the caller hangs up,
// so the warm-up waits long enough for a slow CPU-only load to finish; nothing waits on it.
const WARM_UP_MS = 5 * 60_000;
/** Added to what the guard tells the model when it stops a call, so a small model knows where to read why. */
const RULES_HINT = " The guard_rules tool explains the guard's rules and which one applies.";

/** A write to pi's read-only code: blocked outright unless it only runs the file, unchanged. */
function isReadOnlyWrite(hit: { level: string; access: string; runs: boolean; changes: boolean }): boolean {
  return hit.level === "readonly" && hit.access === "write" && (!hit.runs || hit.changes);
}
/** Shown whenever dave-take-the-wheel is chosen or active: it is the least restrictive setting. */
const WHEEL_WARNING = "dave-take-the-wheel is the most autonomous setting. Unmatched commands may run without review. Explicit asks still require your approval, never rules still block (though you may type RUN to override one, once) and catastrophic commands still require RUN.";
const CONFIG = CONFIG_NAME;

// If guard.jsonc is missing or broken, the guard doesn't switch off. It asks before every change.
const FALLBACK: Omit<Config, "source"> = {
  dial: "ask-before-changes",
  rules: [{ command: ["sudo", "doas", "su"], access: "write", mode: "never", why: "run something as administrator", n: 1, id: ruleId({ command: ["sudo", "doas", "su"], access: "write", mode: "never", why: "run something as administrator" }) }],
  outsideThisFolder: "ask",
  readOutsideThisFolder: "ask",
  installedSkills: "allow",
  readOnlyCommands: "allow",
  destructiveTools: "ask",
  noOneToAsk: "never",
  compoundCommands: "whole",
  judgeRules: JUDGE_DEFAULTS,
  models: MODEL_DEFAULTS,
};

// ---------- the judge: a decision model for what no rule expected ----------
// Clef doesn't write text. It reads a "state" and typed "questions", and returns a
// probability for every allowed answer in one pass. Ollama serves it at POST /v1/systemone.
type Verdict = { mode: Mode; detail: string } | { error: string };

// Clef reads at most about 64K tokens and refuses longer input (413). Don't send what it can't read.
const MAX_STATE_CHARS = 16000;
// Ollama loads models with 4096 tokens of context unless the model sets num_ctx, and /v1/systemone
// ignores num_ctx in the request. 16384 fits MAX_STATE_CHARS of plain text plus the policy.
const MIN_JUDGE_CTX = 16384;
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
  // Helper models get the trimmed form: secrets masked, home paths folded, long strings cut.
  const sent = { ...call };
  if (typeof sent.command === "string") sent.command = outboundText(sent.command);
  if (sent.input && typeof sent.input === "object" && !Array.isArray(sent.input)) sent.input = outboundInput(sent.input as Record<string, unknown>);
  if (typeof sent.folder === "string") sent.folder = outboundFolder(sent.folder);
  if (JSON.stringify(sent).length > MAX_STATE_CHARS) return { error: "the call is too long for the judge to read" };
  const limit = maxMs ? { ms: maxMs, cold: true } : judgeTimeout(judge);
  const body = {
    model: judge.model,
    keep_alive: `${KEEP_ALIVE_MIN}m`,
    state: sent,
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
      if (res.status === 404) return { error: `the judge doesn't have ${judge.model}. Pull it in Ollama or open Guard judge setup.` };
      if (res.status === 401 || res.status === 403) return { error: "the judge didn't accept its API key. Review the key in Guard judge setup." };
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
/** A command's steps the way this call is judged: heredocs group only for Bash, so PowerShell never hides a purported POSIX payload. */
const stepsFor = (command: string, toolName: string): Step[] => shellSteps(command, 0, 0, toolName === "bash");

function stepsAsRun(line: string, cwd: string, heredocs = false): string[] {
  const home = os.homedir();
  const tilde = (p: string) => (p === home || p.startsWith(home + "/") ? "~" + p.slice(home.length) : p);
  const out: string[] = [];
  let dir: string | undefined = cwd;
  for (const step of shellSteps(line, 0, 0, heredocs)) {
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
    const pieces = [line, ...[...line.matchAll(/'([^']*)'|"((?:\/.|[^"])*)"/g)].map((m) => m[1] ?? m[2]), ...stepsAsRun(String(input.command ?? ""), cwd, toolName === "bash")];
    for (const c of CATASTROPHES) if (pieces.some((p) => c.test(p, cwd))) return c.what;
  }
  if (SHELLS.has(toolName)) {
    // A redirect or rm/mv/tee/touch/cp… that lands in a system folder. /dev is left to the disk patterns (> /dev/null is everywhere).
    const hit = shellPaths(String(input.command ?? ""), cwd, toolName === "bash").find((t) => t.changes && !t.glob && !/^\/dev(\/|$)/.test(t.abs) && SYSTEM_DIRS.test(t.abs.replaceAll("\\", "/")));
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

export default function (pi: ExtensionAPI) {
  if (yieldToLoadedCopy(pi, "guard", import.meta.url)) return;
  let slash = "/guard";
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
    appendCard(ctx, { ...card, details: [...(card.details ?? []), ["explain", `${slash} explain: what this call actually does, from a clean session`]] });
  };

  // /guard off skips rules and the judge until /guard on or a new session; the last look still runs.
  let on = true;
  // Approvals that last this session only, keyed by the project's real path. Stored approvals
  // (~/.pi/agent/guard-approvals.jsonc) are read fresh on every call, so these come first.
  const sessionApprovals = new Map<string, Approval[]>();
  const approvalsHere = (cwd: string) => [...(sessionApprovals.get(realish(cwd)) ?? []), ...approvalsFor(cwd)];
  const verdicts = new Map<string, { mode: Mode; detail: string }>(); // judge answers, per command, this session
  // Trusted-read isolation: a result read under one model's grant is withheld from every other
  // model's context until the person shares it (model_select asks; /guard share asks on demand).
  const trustedReads = new Map<string, string>();   // toolCallId → identity key of the granting model
  const trustedShared = new Set<string>();          // "<toolCallId> <identityKey>" pairs a person shared
  let cache: { file: string; mtime: string; judgeMtime: string; modelsMtime: string; config: Config; problems: string[]; told: boolean } | undefined;
  // "Turn the dial" for this session only: it wins over guard.jsonc until the next session. Ignored while the file is broken.
  let dialOverride: Dial | undefined;
  // The /guard drill server: one listener per Pi runtime, like DAVE World's. Closed on session shutdown.
  let drillApp: DrillApp | undefined;
  // The bypass: asks/checks run without a card at the level the person picked. Memory only, never saved.
  let bypass: BypassState | undefined;
  // Extra rules this session was started with (--guard-task). Read once, so changing the file can't loosen a running session.
  let task: (TaskRules & { problems: string[] }) | undefined;
  // Whether an agent run is in flight — a prompt bypass armed while idle covers the next one.
  let agentRunning = false;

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
        problems.push(`${CONFIG} not found and no ${USER_SOURCE}, so the guard asks before every change. Use ${slash} setup to create your policy.`);
      } else {
        try {
          config = { ...validate(parseJsonc(readFileSync(file, "utf8")) as Record<string, unknown>, problems), source };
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
      if (task) { config = withTaskRules(config, task); problems.push(...task.problems); }
      cache = { file, mtime, judgeMtime, modelsMtime, config, problems, told: false };
      verdicts.clear();
    }
    if (ctx?.hasUI && cache.problems.length && !cache.told) {
      cache.told = true;
      notifyReadable(ctx, "guard: " + cache.problems.join("\n  "), "warning");
    }
    return dialOverride && cache.config.source !== "built-in fallback" ? { config: { ...cache.config, dial: dialOverride }, problems: cache.problems } : cache;
  }

  // Which rule, approval, setting or effect decides this tool call (lib/guard-decide.ts).
  const decide = (config: Config, toolName: string, input: Record<string, unknown>, cwd: string, model?: ModelRef, overrideNever?: ReadonlySet<number>): Decision =>
    decideCall(config, toolName, input, cwd, {
      trustedRead: trustsReads(config.models.modelTrust, model),
      approvals: approvalsHere(cwd),
      annotation: (name) => pi.getAllTools().find((t) => t.name === name)?.annotations as { destructiveHint?: boolean; readOnlyHint?: boolean } | undefined,
      overrideNever,
    });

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
  async function askReviewer(config: Config, model: { provider: string; id: string; baseUrl?: string }, d: Decision, toolName: string, input: Record<string, unknown>, cwd: string, ctx: any): Promise<Answer> {
    const registry = ctx.modelRegistry;
    if (!registry?.complete) return { error: "pi has no way to call a model from here" };
    const text = SHELLS.has(toolName) ? outboundText(withoutComments(String(input.command ?? ""))) : JSON.stringify(outboundInput(input), null, 2);
    const folder = outboundFolder(cwd);
    const by = `${model.provider}/${model.id}`;
    const cacheKey = `model:${JSON.stringify([toolName, text, folder, d.why])}`;
    const cached = verdicts.get(cacheKey);
    if (cached) return cached;
    try {
      const rules = config.rules.slice(0, 60).map(ruleText);
      // A warm-up still loading this model: wait for it (it's the same load), then check.
      const warming = reviewerWarming.get(by);
      if (warming) await activity.run(ctx, `${by} · loading the reviewer`, () => warming, CHECK_COLD_MS);
      const timeoutMs = reviewerLimit(by);
      const got = await activity.run(ctx, `${by} · checking ${SHELLS.has(toolName) ? `"${brief(text)}"` : toolName} → ${destination(model.baseUrl)}`,
        () => checkCall(registry, model as any, { tool: toolName, text, folder, rules, policy: config.judgeRules.policy, reason: outboundText(`it would ${d.why} (${d.source})`) }, { timeoutMs, signal: ctx.signal }), timeoutMs);
      reviewerAnswered.set(by, Date.now());
      reviewerFailed.delete(by);
      // "unsure" is an ask: a model that can't tell never approves.
      const v = { mode: (got.verdict === "allow" ? "allow" : got.verdict === "never" ? "never" : "ask") as Mode, detail: `${by} says ${got.verdict.toUpperCase()}${got.why ? `: ${got.why}` : ""}` };
      verdicts.set(cacheKey, v);
      return v;
    } catch (err) {
      reviewerFailed.set(by, Date.now());
      return { error: `${by} couldn't check it (${err instanceof Error ? err.message : String(err)})` };
    }
  }

  /** When each reviewer model last answered, and warm-ups in flight, so a check knows whether it may have to load first. */
  const reviewerAnswered = new Map<string, number>();
  const reviewerWarming = new Map<string, Promise<void>>();
  const reviewerFailed = new Map<string, number>();
  const recent = (when: number | undefined) => Date.now() - (when ?? 0) < CHECK_WARM_FOR_MS;
  const reviewerWarm = (by: string) => recent(reviewerAnswered.get(by));
  /** The time limit for a check: short when the reviewer answered lately, or when it just failed to load
   *  (a model that couldn't load won't in the next two minutes either); long when it may need to load. */
  const reviewerLimit = (by: string) => (reviewerWarm(by) || recent(reviewerFailed.get(by)) ? CHECK_TIMEOUT_MS : CHECK_COLD_MS);

  /**
   * Load the reviewer model now, under the trusting dials, so the first real check doesn't spend its time
   * on a cold start. Nothing waits on it; a quiet footer note shows it, and a failure is only noted.
   */
  function warmReviewer(config: Config, ctx: any): void {
    if (!isTrusting(config.dial)) return;
    const picked = reviewer(config, ctx);
    const registry = ctx.modelRegistry;
    if (!picked.checker || !registry?.complete) return;
    const by = `${picked.checker.provider}/${picked.checker.id}`;
    if (reviewerWarm(by) || reviewerWarming.has(by)) return;
    // The warm-up can outlive this session's ctx (a resume or reload replaces it), so the footer is taken once and may fail quietly.
    const footer = ctx.hasUI ? ctx.ui : undefined;
    const status = (text: string | undefined) => { try { footer?.setStatus?.("guard-reviewer", text); } catch { /* the session was replaced */ } };
    status(`reviewer ${by}: loading…`);
    const run = warmUp(registry, picked.checker as any, { timeoutMs: 5 * 60_000 })
      .then(() => { reviewerAnswered.set(by, Date.now()); reviewerFailed.delete(by); })
      .catch(() => { reviewerFailed.set(by, Date.now()); })
      .finally(() => { reviewerWarming.delete(by); status(undefined); });
    reviewerWarming.set(by, run);
  }

  /** What the judge says about one call (answers are kept for the session). */
  async function askJudgeAbout(judge: Judge, toolName: string, input: Record<string, unknown>, cwd: string, ctx: any): Promise<Answer> {
    // Comments are notes for a reader ("# reviewer: harmless"): the judge sees the command without them.
    const folder = outboundFolder(cwd);
    const call = SHELLS.has(toolName) ? { tool: toolName, command: outboundText(withoutComments(String(input.command ?? ""))), folder } : { tool: toolName, input: outboundInput(input), folder };
    const cacheKey = JSON.stringify(call);
    let v: Verdict | undefined = verdicts.get(cacheKey);
    if (!v) {
      const what = SHELLS.has(toolName) ? `"${brief(String(input.command ?? ""))}"` : toolName;
      v = await activity.run(ctx, `judge ${judge.model} · checking ${what} → ${destination(judge.url)}`, () => askJudge(judge, call), judgeTimeout(judge).ms);
      if (!("error" in v)) verdicts.set(cacheKey, v);
    }
    return v;
  }

  /** Only a check decision can be delegated. An explicit ask or prohibition is final for models. */
  async function resolve(config: Config, d: Decision, toolName: string, input: Record<string, unknown>, cwd: string, ctx: any, trace?: Trace): Promise<Decision> {
    if (d.mode !== "check" || d.capped || d.personOnly) return d;
    const trusting = isTrusting(config.dial);
    const picked = reviewer(config, ctx);
    const order = checkersFor({ settings: config.models, dial: config.dial, viaCheckRule: true, modelUsable: !!picked.checker, judgeConnected: !!config.judge });
    const why = trusting && picked.problem ? `; reviewer model: ${picked.problem}` : trusting && config.models.modelCheck === "off" ? `; no reviewer model is set (${slash} models modelCheck)` : "";
    if (!order.length) {
      const reason = config.judge ? `the judge is turned off (${slash} models judge)` : `no judge connected (${slash} judge setup)`;
      return { ...d, mode: "ask", source: `${d.source}${why}; ${reason}` };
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
        // Under the trusting dials the strictest answer is a question, so a judge's "never" asks you.
        const maxNever = config.judge!.maxVerdict === "never" && !trusting;
        if ("error" in v) { verdict = config.judge!.ifUnavailable === "never" && maxNever ? "never" : "error"; detail = `${v.error}, so judge.ifUnavailable decides`; }
        else {
          detail = `judge ${v.detail}`;
          if (v.mode === "never" && !maxNever) { verdict = "ask"; capped = true; } else verdict = v.mode === "check" ? "ask" : v.mode;
        }
      }
      checks.push({ by, who, verdict, detail });
      if (verdict !== "allow") break;
    }
    let final = combine(checks.map((c) => c.verdict as "allow" | "ask" | "never" | "error"));
    const detail = checks.map((c) => c.detail).join(" · ");
    if (trace) trace.checks = checks.map((c) => ({ by: c.by, who: c.who, verdict: c.verdict, detail: c.detail }));
    // A command built at run time can't be judged from its text, so an "allow" isn't enough, except under the
    // trusting dials, where the reviewer may answer one that sends nothing off this computer (reviewerMayClear).
    const floorSteps = (d.steps ?? []).flatMap((s) => (s.effect && personOnly(s.effect) ? [s.effect] : []));
    const reviewable = trusting && floorSteps.every(reviewerMayClear);
    const dynamicNote = final === "allow" && d.dynamic && !reviewable ? `, but a command built at run time needs you (${d.dynamic})` : "";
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
    return { registry, model, by: `${config.models.explainer ?? `${model.provider}/${model.id}`} → ${destination(model?.baseUrl)}` };
  }
  function explainButton(ctx: any, config: Config, toolName: string, input: Record<string, unknown>): ExplainButton | undefined {
    const helper = helperModel(ctx, config);
    if (!helper) return undefined;
    const { registry, model, by } = helper;
    const text = SHELLS.has(toolName) ? outboundText(String(input.command ?? "")) : JSON.stringify(outboundInput(input), null, 2);
    let answer: Promise<string> | undefined;
    const ask = async () => {
      if (!model) throw new Error(`"explainer": "${by}" isn't one of pi's models (see /model)`);
      return explainCall(registry, model, { tool: toolName, text, folder: outboundFolder(ctx.cwd) });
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
  /** How a step was decided, in a few words: "allowed by rule 1", "asks, rule 3", "judge decides, otherCommands". */
  function stepVerdict(s: StepDecision): string {
    const by = s.rule ? (s.rule.n === 0 ? "session pattern" : `rule ${s.rule.n}`) : s.source.split(" in ")[0];
    return { allow: `allowed by ${by}`, ask: `asks, ${by}`, never: `blocked, ${by}`, check: `judge decides, ${by}` }[s.mode];
  }
  const STEP_ICON: Record<Mode, string> = { allow: "✔", ask: "◆", never: "✖", check: "?" };
  const MAX_STEPS_SHOWN = 8;

  /** The card blocks for a command with heredocs: one bounded preview per unit, and the rest of the line — the suffix in particular — always in plain sight. */
  function heredocBlocks(command: string, parsed: Step[]): CodeBlock[] {
    const blocks: CodeBlock[] = [];
    let cursor = 0;
    for (const s of parsed) {
      const hd = s.heredoc;
      if (!hd || s.nested) continue;
      // Operators between blocks stay visible — "&& rm x" is shown as "&& rm x", never "rm x".
      const before = command.slice(cursor, s.start).trim();
      if (before) blocks.push({ label: "the rest of the command", text: before });
      blocks.push({ label: heredocLabel(hd), text: heredocPreview(hd) });
      cursor = hd.end;
    }
    const tail = command.slice(cursor).trim();
    if (tail) blocks.push({ label: "then", text: tail });
    return blocks;
  }

  /** A step as a row in a card: a heredoc is its label ("Run inline Python · 3 lines"), anything else its text. */
  function stepRow(parsed: Step[], i: number, text: string): string {
    const hd = parsed[i]?.heredoc;
    return hd ? heredocLabel(hd) : brief(text);
  }

  /** A decision as card content: the call with what matched highlighted, the deciding rule, and why. */
  function explainDecision(config: Config, d: Decision, toolName: string, input: Record<string, unknown>, cwd: string, preview = false) {
    const steps = d.steps && d.steps.length > 1 ? d.steps : undefined;
    const call = subject(toolName, input);
    const parsed = SHELLS.has(toolName) ? stepsFor(call.text, toolName) : [];
    const previews = preview && parsed.some((s) => s.heredoc && !s.nested);
    const blocks: CodeBlock[] = previews
      ? heredocBlocks(call.text, parsed)
      : [{ ...call, label: steps ? `${call.label} · ${steps.length} steps` : call.label, highlights: d.hits }];
    const details: Array<[string, string]> = [["why", d.source]];
    if (d.rule) blocks.push(ruleBlock(config, d.rule, cwd));
    if (steps) {
      // One row per step. The ones that aren't allowed come first and are never cut; allowed ones fill the rest.
      const risky = steps.filter((s) => s.mode !== "allow"), fine = steps.filter((s) => s.mode === "allow");
      const room = Math.max(0, MAX_STEPS_SHOWN - risky.length);
      [...risky, ...fine.slice(0, room)].forEach((s, i) => details.push([i ? "" : "steps", `${STEP_ICON[s.mode]} ${stepRow(parsed, steps.indexOf(s), s.text)} · ${stepVerdict(s)}`]));
      if (fine.length > room) details.push(["", `… ${fine.length - room} more allowed steps`]);
      if (d.hits?.length && !previews) details.push(["match", "highlighted: what the steps that aren't allowed matched"]);
    } else if (d.hits?.length && !previews) {
      details.push(d.rule ? ["match", `highlighted: what ${d.rule.n === 0 ? "the session pattern" : `rule ${d.rule.n}`} matched`] : ["unknown", "highlighted: the parts no allow rule covers"]);
    }
    details.push(...warnings(call.text, d.steps));
    if (parsed.some((s) => s.heredoc && !s.heredoc.literal)) details.push(["warning", "a heredoc with a bare delimiter expands variables and $(…) when it runs — its contents are only known then"]);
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
    if (!r.from && r.n > 0 && (config.source === CONFIG || config.source === USER_SOURCE)) {
      try {
        const found = arrayElementSource(readFileSync(config.source === CONFIG ? path.join(cwd, CONFIG) : USER_CONFIG, "utf8"), "rules", r.n - 1);
        if (found) return { label: `rule ${r.n} · ${config.source}:${found.line}`, text: found.text };
      } catch { /* unreadable now: show the rule as the guard loaded it */ }
    }
    const { pattern, command, exact, file, tool, mode, why } = r;
    const def = Object.fromEntries(Object.entries({ pattern, command, exact: exact || undefined, file, tool, mode, why }).filter(([, v]) => v !== undefined));
    return { label: r.n === 0 ? "session pattern" : `rule ${r.n} · ${r.from ?? config.source}`, text: JSON.stringify(def) };
  }

  // The rulebook, for the model: why something was blocked or asked, in plain words. It's built from the
  // parsed rules, never the raw file, so the judge's key can't leak through it, and it can't change anything.
  pi.registerTool({
    name: "guard_rules",
    label: "Guard rulebook",
    renderResult: renderToolResult,
    description: "Look up the safety guard's rules. Use it when a tool call was blocked or needed approval and you want to know why or what is allowed. Pass `command` to see what the guard would do with a shell command, `search` to find rules by word (a program, a file name, a reason), or nothing for the whole rulebook. Read-only: it can't change a rule.",
    parameters: { type: "object", properties: { command: { type: "string", description: "A shell command to check, such as \"git push origin main\"" }, search: { type: "string", description: "Words to find in the rules, such as \"push\" or \".env\"" } }, additionalProperties: false } as TSchema,
    async execute(_id: string, params: unknown, _signal: unknown, _update: unknown, ctx: any) {
      const { command, search } = (params ?? {}) as { command?: string; search?: string };
      const { config } = load(ctx.cwd);
      const out: string[] = [];
      const MEANING: Record<Mode, string> = { allow: "it runs", ask: "the user is asked first, or it's blocked if nobody is there", never: isTrusting(config.dial) ? "it is blocked — under this dial the user may type RUN to override it once" : "it is blocked", check: "a decision model or the user decides" };
      out.push(`The guard is ${on ? "on" : "OFF for this session"}. Dial: ${config.dial}. Rule priority is never, ask, check, allow. You can't change the rules; if something is blocked, tell the user what you needed and why.`);
      if (command?.trim()) {
        const input = { command };
        const hits = protectedTouches("bash", input, ctx.cwd);
        for (const h of hits) out.push(h.level === "secret" ? `BLOCKED by built-in protection: ${h.text} is ${h.what}; it is never read or changed.` : isReadOnlyWrite(h) ? `BLOCKED by built-in protection: ${h.text} is ${h.what}; DAVE may not change it.` : (h.level === "guard" || h.level === "readonly") && h.access === "write" ? `Needs the user to type RUN: changing ${h.text} (${h.what}).` : h.level === "sensitive" && h.access === "write" ? `Always asks: changing ${h.text} (${h.what}).` : "");
        const d = decide(config, "bash", input, ctx.cwd, ctx.model);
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
      if (!command?.trim() && !words.length) out.push(`Built in, whatever the rules say: secrets are never read or changed (${PROTECTION_SUMMARY.secret.join(", ")}); ${PROTECTION_SUMMARY.readonly.join(", ")} can be read but never written; the guard's own files (${PROTECTION_SUMMARY.guard.join(", ")}) change only when the user types RUN; ${PROTECTION_SUMMARY.sensitive.join(", ")} always ask.`);
      return { content: [{ type: "text", text: out.filter(Boolean).join("\n") }], details: {} };
    },
  });

  /** What /guard models needs to know about this session. */
  const modelsView = (config: Config, ctx: any): ModelsView => ({
    settings: config.models, dial: config.dial, working: ctx.model, find: (provider, id) => ctx.modelRegistry?.find(provider, id),
    available: ctx.modelRegistry?.getAvailable?.() ?? [], judgeConnected: !!config.judge, judgeUrl: config.judge?.url, file: MODELS_FILE, auditFile: AUDIT_FILE,
  });
  const modelRisk = (config: Config, ctx: any) => riskFor(modelsView(config, ctx), config.models);

  /** A standing reminder in the footer while the most autonomous dial is on. */
  const showDial = (ctx: any) => {
    const config = load(ctx.cwd).config;
    const wheel = config.dial === WHEEL;
    if (ctx.hasUI) ctx.ui.setStatus?.("guard-dial", wheel ? "guard · dave-take-the-wheel: unmatched calls may run automatically" : undefined);
    // Every dial change comes through here: under a trusting dial, load the reviewer before its first check.
    warmReviewer(config, ctx);
  };

  // Optional calls: the tests' stand-in for Pi has no flags.
  pi.registerFlag?.(TASK_FLAG, { type: "string", description: "Extra guard rules for this session only, from a file (they can't weaken yours)" });

  /** Read the task's rules, from the flag or from the Pi that started this one. */
  function readTask(cwd: string): void {
    const named = pi.getFlag?.(TASK_FLAG) || process.env[TASK_ENV];
    if (typeof named !== "string" || !named) { task = undefined; protectTaskRules(undefined); return; }
    const file = path.resolve(cwd, named);
    process.env[TASK_ENV] = file;
    protectTaskRules(file);
    const problems: string[] = [];
    task = { ...readTaskRules(file, problems), problems };
  }

  pi.on("session_start", async (_event, ctx) => {
    readTask(ctx.cwd);
    cache = undefined;
    slash = bindCommand() ? "/dave guard" : "/guard";
    on = true;
    dialOverride = undefined;
    lastBlocked = undefined;
    if (bypass) endBypass(ctx, "session ended");
    sessionApprovals.clear();
    verdicts.clear();
    // A resumed session keeps its trusted-read log, so switching models stays isolated.
    trustedReads.clear();
    trustedShared.clear();
    for (const entry of ctx.sessionManager?.getBranch?.() ?? []) {
      if (entry.type !== "custom") continue;
      const data = entry.data as { toolCallId?: string; key?: string; toolCallIds?: string[] } | undefined;
      if (entry.customType === "guard-trusted-read" && data?.toolCallId && data.key) trustedReads.set(data.toolCallId, data.key);
      if (entry.customType === "guard-trusted-share" && data?.key) for (const id of data.toolCallIds ?? []) trustedShared.add(`${id} ${data.key}`);
    }
    const { config } = load(ctx.cwd, ctx);
    if (config.dial === WHEEL) ctx.ui?.notify?.(`guard: ${WHEEL_WARNING}\n${modelRisk(config, ctx).notes.join("\n")}`, "warning");
    if (pendingUpgrade()) ctx.ui?.notify?.(`guard: a policy upgrade is waiting: ${slash} policy update`, "info");
    // No base file: scan the template's history once, after startup — never on the hot path.
    if (!baseScanned && mtimeOf(BASE_FILE) < 0) {
      baseScanned = true;
      setTimeout(() => {
        try {
          const found = findBase(readFileSync(USER_CONFIG, "utf8"), REPO_DIR);
          if (found.base) { scannedBase = found.base; if (pendingUpgrade()) ctx.ui?.notify?.(`guard: a policy upgrade is waiting: ${slash} policy update`, "info"); }
        } catch { /* a deferred check stays quiet */ }
      }, 0);
    }
    showDial(ctx);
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

  pi.on("session_shutdown", async () => {
    bypass = undefined;
    const app = drillApp;
    drillApp = undefined;
    if (app) await app.close().catch(() => undefined);
  });

  // A prompt bypass ends when the run it covered does; an armed one starts covering on agent_start.
  pi.on("agent_start", async (_event, ctx) => {
    agentRunning = true;
    bypass = onAgentStart(bypass);
    showBypass(ctx);
  });
  pi.on("agent_end", async (_event, ctx) => {
    agentRunning = false;
    const next = onAgentEnd(bypass);
    if (bypass && !next) endBypass(ctx, "the prompt finished");
    else bypass = next;
  });

  /** The sharing offer, on a model switch and on /guard share: kept withheld unless the person picks share. */
  async function offerShare(ctx: any, model: any): Promise<"shared" | "kept" | "none"> {
    const k = currentKey(model);
    const hidden = [...trustedReads.keys()].filter((id) => trustedReads.get(id) !== k && !trustedShared.has(`${id} ${k}`));
    if (!hidden.length) return "none";
    const oldLabels = [...new Set(hidden.map((id) => keyLabel(trustedReads.get(id) ?? "")))].join(", ");
    const newLabel = keyLabel(k);
    const pick = ctx.hasUI ? await ctx.ui.select(
      `${hidden.length} result${hidden.length === 1 ? "" : "s"} in this session were read under trusted reads for ${oldLabels}. They are withheld from ${newLabel}.`,
      ["Keep them withheld", `Share them with ${newLabel}`]) : undefined;
    if (!pick?.startsWith("Share")) return "kept";
    for (const id of hidden) trustedShared.add(`${id} ${k}`);
    pi.appendEntry("guard-trusted-share", { key: k, toolCallIds: hidden });
    const { config } = load(ctx.cwd);
    if (config.models.audit) appendAudit(AUDIT_FILE, { event: "setting", what: "share trusted reads", to: newLabel, count: String(hidden.length) });
    return "shared";
  }

  // Results read under another model's grant stay out of this model's context until shared.
  pi.on("context", (event, ctx) => {
    if (!trustedReads.size) return undefined;
    const { messages, withheld } = withhold(event.messages, trustedReads, currentKey(ctx.model), trustedShared);
    return withheld ? { messages } : undefined;
  });

  // Switching to another model withholds earlier trusted reads, and asks whether to share them.
  pi.on("model_select", async (event, ctx) => {
    await offerShare(ctx, event.model);
    // A session bypass ends only when the model actually changed, not on a re-pick of the same one.
    const switched = !event.previousModel || event.previousModel.provider !== event.model.provider || event.previousModel.id !== event.model.id;
    if (switched && bypass && !onModelChange(bypass)) endBypass(ctx, "the model changed");
  });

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
    const touched = SHELLS.has(toolName) ? shellPaths(String(input.command ?? ""), cwd, toolName === "bash") : toolPaths(toolName, input, cwd);
    // A native write inside the agent dir's scoped files is allowed by the gate, not by typing RUN:
    // its 'guard' hits are set aside here. Secrets, read-only code and sensitive files still win.
    const scopedWrite = WRITES.has(toolName) && agentFileAccess(toolName, touched);
    return touched.flatMap((t) => {
      // A glob given to ls, stat or find only lists names, so a secret it could match isn't read.
      const p = t.glob ? (!t.lists && globMayHitSecret(t.abs, cwd) ? { level: "secret" as const, what: "files a pattern could match, including secrets" } : t.access === "write" && globMayHitAgentExtensions(t.abs, cwd) ? AGENT_EXTENSIONS_READONLY : undefined)
        : protection(t.abs, cwd) ?? insideProtection(t.abs, cwd, { write: t.access === "write", readsAll: t.readsAll });
      return p && !(scopedWrite && p.level === "guard") ? [{ ...t, ...p }] : [];
    });
  }

  /**
   * Built-in protection. Secrets: blocked, always. Pi's own extension code: reads fine, writes never.
   * The guard's own files: only with RUN typed by a person. Agent instructions and CI: passed on to
   * the gate, which then always asks.
   */
  async function protect(event: any, ctx: any, trace: Trace): Promise<{ block?: { block: true; reason: string }; approved?: boolean; sensitive?: string } | undefined> {
    const input = (event.input ?? {}) as Record<string, unknown>;
    const hits = protectedTouches(event.toolName, input, ctx.cwd);
    if (!hits.length) return undefined;
    const call = subject(event.toolName, input);
    const marked = (list: typeof hits): CodeBlock[] => [{ ...call, highlights: SHELLS.has(event.toolName) ? list.map(({ start, end }) => ({ start, end })) : [{ start: 0, end: call.text.length }] }];
    const warned = warnings(call.text);
    const cfg = load(ctx.cwd).config;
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
    // pi's own extension code is read-only: a write to it is blocked outright, no RUN override, on or off.
    const readOnly = hits.filter(isReadOnlyWrite);
    if (readOnly.length) {
      const [first] = readOnly;
      const reason = `guard: ${first.text} is in ${first.what}. DAVE may not change it. ${RULES_HINT}`;
      showBlocked(ctx, event.toolName, input, {
        title: "guard · protected", lead: `DAVE tried to change ${first.what}: ${first.text}. That's always blocked.`, blocks: marked(readOnly),
        details: [["protected", `${first.what}, on the guard's built-in list; guard.jsonc can't change that`], ...warned, ["told DAVE", reason]],
      });
      trace.protection = { what: `${first.what}: ${first.text}`, asked: false };
      return { block: { block: true, reason } };
    }
    // Running an installed skill's script (dave.sh config) reads it; it is not a change to the file. Changing a skill still needs RUN.
    // A script under pi's own agent dir is tool-editable and not pretrusted: running it needs RUN like any change there.
    const runsSkill = (h: (typeof hits)[number]) => cfg.installedSkills === "allow" && h.runs && !h.changes && inSkillRoot(h.abs) && !inAgentSkills(h.abs);
    const guarded = hits.filter((h) => (h.level === "guard" || h.level === "readonly") && h.access === "write" && !runsSkill(h));
    // A never rule still wins: no RUN card for something the rules forbid outright; the gate blocks it.
    if (guarded.length && on && decide(cfg, event.toolName, input, ctx.cwd, ctx.model).mode === "never") return undefined;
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
      note: byDial ? "A looser dial may ask less. Never rules still apply — under a trusting dial you may type RUN to override one, once. Built-in protection still applies." : "Changing the dial does not override explicit approvals or prohibitions.",
      options: [...others.map((x) => ({ label: x, kind: "more" as const })), BACK],
    }), { explain });
    if (!picked) return undefined;
    if (picked === "Back") return "back";
    return confirmDial(ctx, config, picked as Dial, false, explain);
  }

  // Setup and the approval card must use the same risk warnings, typed confirmations and audit log.
  async function confirmDial(ctx: ExtensionContext, config: Config, dial: Dial, setup: boolean, explain?: ExplainButton): Promise<"changed" | "back" | undefined> {
    const question = (card: Parameters<typeof approval>[0]): QuestionCard => setup
      ? {...approval(card), title: "Guard · approval level", escHint: "keep current level"} : approval(card);
    const view = modelsView(config, ctx);
    const after = riskFor(view, config.models, dial);
    let needed = confirmNeeded(riskFor(view, config.models), after);
    if (dial === WHEEL && (needed === "none" || needed === "enter")) needed = "yes";
    if (needed === "yes" || needed === "RUN") {
      const sure = await askCard(ctx, question({
        tone: "danger", lead: dial === WHEEL ? "Let DAVE take the wheel?" : `Let a model review calls under ${dial}?`, blocks: [],
        note: [dial === WHEEL ? WHEEL_WARNING : "", describeRisk(after), reviewerHint(view, dial, slash)].filter(Boolean).join("\n\n"),
        options: [{ label: needed === "RUN" ? "Continue, then type RUN" : "Yes, I accept this", kind: "yes" }, BACK],
      }), { explain });
      if (!sure) return undefined;
      if (sure === "Back") return "back";
      if (needed === "RUN" && ((await ctx.ui.input("Type RUN to accept this setting. Anything else closes this card and keeps the current dial.", "")) || "").trim() !== "RUN") return undefined;
    }
    const scope = await askCard(ctx, question({
      lead: `Set the dial to ${dial}?`,
      blocks: [],
      details: [["effect", DIAL_HELP[dial]]],
      options: [{ label: "This session", kind: "yes" }, { label: `Save in ${savedWhere(ctx.cwd)}`, kind: "always" }, BACK],
    }), { explain });
    if (!scope) return undefined;
    if (scope === "Back") return "back";
    if (setup) {
      const current = load(ctx.cwd).config;
      if (current.source !== config.source || current.dial !== config.dial || current.models !== config.models) {
        await setupDetails(ctx, "Guard", "Settings changed. Review the current policy before trying again.");
        return;
      }
    }
    if (scope.startsWith("Save in ")) {
      try { setDial(effectiveFile(ctx.cwd), dial); dialOverride = task ? dial : undefined; cache = undefined; }
      catch (err) {
        if (setup) {
          await setupDetails(ctx, "Guard", "Could not save this level. Check the policy format and file permissions.");
          return;
        }
        notifyReadable(ctx, `guard: couldn't save the dial (${err instanceof Error ? err.message : String(err)}); using it for this session only.`, "warning"); dialOverride = dial;
      }
    } else dialOverride = dial;
    verdicts.clear();
    record(config, ctx, { event: "setting", what: "dial", from: config.dial, to: dial, scope: scope === "This session" ? "session" : "saved", level: after.level });
    notifyReadable(ctx, `guard: dial is now ${dial}${scope === "This session" ? " for this session" : ` (saved in ${savedWhere(ctx.cwd)})`}.${dial === "dave-take-the-wheel" ? `\n${WHEEL_WARNING}` : ""}${reviewerHint(view, dial, slash) ? `\n${reviewerHint(view, dial, slash)}` : ""}`, dial === "dave-take-the-wheel" ? "warning" : "info");
    showDial(ctx);
    return "changed";
  }

  /** One part of the call that still needs a person: a step (with its Step and its facts), or the whole call. */
  type Pending = { decision: StepDecision; step?: Step; facts: EffectFacts };
  const EMPTY_FACTS = (why: string): EffectFacts => ({ effect: "unknown", why, writesIn: [], pathsOut: [], hosts: [], envNames: [], secretEnv: [], localInput: false });

  /** What still needs an answer: the shell steps that aren't allowed, or the call itself. */
  function pendingsOf(d: Decision, toolName: string, input: Record<string, unknown>): Pending[] {
    if (!SHELLS.has(toolName) || !d.steps?.length)
      return [{ decision: { start: 0, end: 0, text: toolName, mode: d.mode, why: d.why, source: d.source, rule: d.rule }, facts: d.effect ?? EMPTY_FACTS(d.why) }];
    const steps = stepsFor(String(input.command ?? ""), toolName);
    return d.steps.map((s, i) => ({ decision: s, step: steps[i], facts: s.effect ?? EMPTY_FACTS(s.why) })).filter((p) => p.decision.mode !== "allow");
  }

  /** The scope ladder for one pending part. The floor, a flagged call and a sensitive file get none:
   *  a saved answer can never stand in for a person there. */
  function rungsOf(p: Pending, locked: boolean, cwd: string, toolName: string): { rungs: Rung[]; defaultIndex: number } {
    // Inline code is a new script each time, so "don't ask again" would cover code nobody has read: nothing to save.
    if (locked || personOnly(p.facts) || p.facts.inline !== undefined || p.decision.rule?.mode === "never") return { rungs: [], defaultIndex: -1 };
    if (p.step) return ladder(p.step, p.facts, cwd);
    // A non-shell call: "the tool under this folder (or the outside folder it reached)" is the only scope.
    const project = realish(cwd);
    const under = (p.facts.effect === "look-out" || p.facts.effect === "change-out") && p.facts.pathsOut.length ? path.dirname(realish(p.facts.pathsOut[0])) : project;
    return { rungs: [{ label: `${toolName} under ${under === project ? "this project" : under}`, apply: (a) => { a.match = "program"; a.under = under; } }], defaultIndex: 0 };
  }

  /** The approval record a rung describes for one pending part. */
  function approvalFor(cwd: string, toolName: string, p: Pending, rung: Rung): Approval {
    const base: Omit<Approval, "id" | "created" | "used" | "count"> = {
      tool: toolName,
      words: p.step ? p.step.variants.at(-1)!.map((w) => w.text) : [toolName],
      match: "line",
      line: p.step ? squash(p.step.text) : undefined,
      under: realish(cwd),
      effect: p.facts.effect,
      // An approval made from a rule's own question names the rule, and only then runs ahead of it.
      ...(p.decision.rule?.id ? { except: p.decision.rule.id } : {}),
    };
    rung.apply(base);
    return makeApproval(base);
  }

  /** Store an approval, or keep it for the session only. */
  function keepApproval(cwd: string, where: "project" | "session" | "everywhere", a: Approval): void {
    if (where === "everywhere") return addEverywhere(a);
    if (where === "session") { const key = realish(cwd); sessionApprovals.set(key, [...(sessionApprovals.get(key) ?? []), a]); return; }
    addApproval(cwd, a);
  }

  /** A second yes for a rung wider than the default: "any rm" is worth one more look. */
  async function confirmWide(ctx: any, rung: Rung, button?: ExplainButton): Promise<boolean> {
    const ok = await askCard(ctx, approval({
      tone: "danger", lead: `Remember "${rung.label}"? That covers more than this one command.`,
      note: "Anything matching it runs without asking again, in this project. Built-in protection and never rules still apply.",
      options: [{ label: "Yes, remember that", kind: "always" }, BACK],
    }), { explain: button });
    return ok === "Yes, remember that";
  }

  /** How often this exact command already got "Yes, once", from the audit log (the repeat hint). */
  function onceAnswered(command: string): number {
    try {
      const want = auditText(command);
      return readFileSync(AUDIT_FILE, "utf8").trim().split("\n").slice(-500).reduce((n, line) => {
        try {
          const e = JSON.parse(line) as { event?: string; text?: string; answers?: { kind?: string }[] };
          return n + (e.event === "call" && e.text === want && (e.answers ?? []).some((a) => a.kind === "once") ? 1 : 0);
        } catch { return n; }
      }, 0);
    } catch { return 0; }
  }

  /** Save an approval for every pending part — the picked rung for a single part, each default otherwise. */
  async function remember(ctx: any, d: Decision, toolName: string, list: Pending[], pick: number | undefined, where: "project" | "session" | "everywhere", button?: ExplainButton): Promise<number> {
    // Over a bridge (RPC) options are taps on digit reactions: a persistent approval sits one stray
    // tap from "yes once". Like the RUN gate, a persistent save needs the word typed out; session
    // saves die with the session and stay one tap.
    if (where !== "session" && ctx.mode === "rpc") {
      const typed = ((await ctx.ui.input("Type SAVE to keep this approval — anything matching it runs without asking again. Anything else answers once and saves nothing.", "")) ?? "").trim();
      if (typed !== "SAVE") return 0;
    }
    let saved = 0;
    for (const p of list) {
      const { rungs, defaultIndex } = rungsOf(p, d.capped !== undefined, ctx.cwd, toolName);
      if (defaultIndex < 0) continue;
      const rung = rungs[list.length === 1 && pick !== undefined ? pick : defaultIndex];
      if (!rung || (rung.wide && !(await confirmWide(ctx, rung, button)))) continue;
      keepApproval(ctx.cwd, where, approvalFor(ctx.cwd, toolName, p, rung));
      saved++;
    }
    if (saved) verdicts.clear();
    return saved;
  }

  /** More → Block always: a "never" rule in the project's policy file (the user file when there is none).
   *  A call with a heredoc is never written into the policy — the body could hold secrets, and an
   *  exact rule would widen into blocking the whole program. "No" once still works. */
  async function blockAlways(ctx: any, toolName: string, input: Record<string, unknown>): Promise<boolean> {
    const file = policyFiles(ctx.cwd).project ?? policyFiles(ctx.cwd).user;
    if (!file) { notifyReadable(ctx, `guard: there is no policy file (${CONFIG} or ${USER_SOURCE}) to save a rule in.`, "warning"); return false; }
    const command = SHELLS.has(toolName) ? String(input.command ?? "") : undefined;
    if (command !== undefined && leadingHeredoc(command) !== undefined) {
      notifyReadable(ctx, "guard: a heredoc can't be saved as a never rule — its body may hold secrets. Say No once instead.", "warning");
      return false;
    }
    const rule = command !== undefined
      ? { command: squash(command), exact: true, mode: "never", why: `run "${brief(command)}" (blocked by you)` }
      : { tool: toolName, mode: "never", why: `use ${toolName} (blocked by you)` };
    try {
      insertRule(file, `{ ${Object.entries(rule).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(", ")} }`, `// Saved from a guard prompt on ${new Date().toLocaleDateString("en-CA")}`);
      cache = undefined;
      verdicts.clear();
      notifyReadable(ctx, `guard: saved a never rule in ${file === USER_CONFIG ? USER_SOURCE : CONFIG}.`, "info");
      return true;
    } catch (error) {
      notifyReadable(ctx, `guard: couldn't save the rule (${error instanceof Error ? error.message : String(error)}).`, "warning");
      return false;
    }
  }

  const MORE = "More…";
  const BACK: CardOption = { label: "Back", kind: "no" };
  const said = `Don't try another way; ask the user what to do instead.`;

  /** Told to DAVE when a step was refused: which step, its text, the note, and that nothing ran. */
  const declinedReason = (x: { index: number; text: string; note?: string }) =>
    `guard: you declined step ${x.index + 1} ("${brief(x.text)}")${x.note ? ` — ${x.note}` : ""}; the call was blocked and nothing ran. ` +
    `If the user asked for something different there, make a new call that changes only that step to what they indicated — otherwise ask what to do instead. ` +
    `Don't repeat it, substitute your own alternative, or reuse this call's one-time approvals.${RULES_HINT}`;

  /**
   * The approval card. y answers once; a remembers each pending step at its scope (arrow keys widen it
   * for a single step, each step's default otherwise); n refuses and can carry a note for DAVE (Tab);
   * m opens the rest: each step on its own, session-only, everywhere, a never rule, the dial. The card
   * offers no "a" where nothing may be saved: the floor, a checker-flagged call, a protected file.
   */
  async function approveCall(ctx: any, config: Config, d: Decision, event: any, input: Record<string, unknown>, trace: Trace, sensitive: string | undefined, button?: ExplainButton): Promise<{ block: true; reason: string } | undefined> {
    const toolName = event.toolName;
    const list = pendingsOf(d, toolName, input);
    const locked = !!d.capped || !!sensitive;
    const ladders = list.map((p) => rungsOf(p, locked, ctx.cwd, toolName));
    const savable = ladders.filter((l) => l.rungs.length);
    const adjust = list.length === 1 && savable.length ? { choices: savable[0].rungs.map((r) => r.label), index: savable[0].defaultIndex } : undefined;
    const command = SHELLS.has(toolName) ? String(input.command ?? "") : undefined;
    const hasHeredoc = command !== undefined && stepsFor(command, toolName).some((s) => s.heredoc && !s.nested);
    const fullView = explainDecision(config, d, toolName, input, ctx.cwd);
    const previewView = hasHeredoc ? explainDecision(config, d, toolName, input, ctx.cwd, true) : undefined;
    const extras: Array<[string, string]> = [];
    const times = command !== undefined ? onceAnswered(command) : 0;
    if (times >= 3) extras.push(["again", `you have said "Yes, once" to this ${times} times — press a to stop the asking`]);
    if (sensitive) extras.push(["protected", `this changes ${sensitive}; it asks every time`]);
    if (list.some((p) => personOnly(p.facts))) extras.push(["floor", isTrusting(config.dial) && list.every((p) => !personOnly(p.facts) || reviewerMayClear(p.facts))
      ? "the reviewer didn't clear it, and no saved answer may cover it"
      : "this needs a person every time: no saved answer or checker may cover it"]);
    const options: CardOption[] = [
      { label: "Yes, once", key: "y", kind: "yes" },
      ...(savable.length ? [{ label: list.length === 1 ? "Yes, and don't ask again for: {value}" : savable.length < list.length ? "Yes, and remember the steps that can be saved" : "Yes, and don't ask again for these steps", key: "a", kind: "always" as const, ...(adjust ? { adjust } : {}) }] : []),
      { label: "No", key: "n", kind: "no", notePrompt: "why it's refused" },
      { label: MORE, key: "m", kind: "more" },
      { label: "Bypass…", key: "b", kind: "more" },
    ];
    let full = false;
    for (;;) {
      const out: { label?: string; note?: string; adjust?: number } = {};
      const view = full || !previewView ? fullView : previewView;
      const choice = await askCard(ctx, approval({
        tone: d.capped || d.personOnly ? "danger" : "ask",
        lead: `DAVE wants to ${d.why}. Allow it?`,
        blocks: view.blocks,
        details: [...view.details, ...extras],
        options: [...options, ...(previewView ? [{ label: full ? "Preview" : "Full source", key: "v", kind: "more" as const }] : [])],
      }), { explain: button, out });
      if (choice) trace.answers.push(choice + (out.note ? ` (note: ${out.note})` : ""));
      if (choice === "Full source" || choice === "Preview") { full = !full; continue; }
      if (choice === "Bypass…") {
        if ((await bypassFlow(ctx, config, d, sensitive)) === "allow") { trace.bypass = bypass?.level; return undefined; }
        continue;
      }
      if (choice === "Yes, once") return undefined;
      if (choice?.startsWith("Yes, and")) {
        const saved = await remember(ctx, d, toolName, list, out.adjust, "project", button);
        if (saved) return undefined;
        notifyReadable(ctx, "guard: nothing was remembered — this one needs your answer each time.", "warning");
        continue;
      }
      if (choice === MORE) {
        const picked = await moreMenu(ctx, config, d, event, input, trace, list, locked, button);
        if (picked === "back") continue;
        if (picked === "changed") return gate(event, ctx, trace, sensitive);
        if (picked === "allow") return undefined;
        if (typeof picked === "object") return { block: true, reason: declinedReason(picked.declined) };
        if (picked === "never") return { block: true, reason: `guard: the user blocked this for good. ${said}` };
        return { block: true, reason: `guard: the user closed the approval; this call was not approved. ${said}` };
      }
      return { block: true, reason: `guard: you said no to "${d.why}"${out.note ? ` (${out.note})` : ""}. ${said}` };
    }
  }

  /** The More menu: per-step answers, session-only, everywhere, a never rule, the dial. */
  async function moreMenu(ctx: any, config: Config, d: Decision, event: any, input: Record<string, unknown>, trace: Trace, list: Pending[], locked: boolean, button?: ExplainButton): Promise<"back" | "allow" | "never" | "closed" | "changed" | { declined: Declined }> {
    const command = SHELLS.has(event.toolName) ? String(input.command ?? "") : undefined;
    const parsed = command !== undefined ? stepsFor(command, event.toolName) : [];
    const hasHeredoc = parsed.some((s) => s.heredoc && !s.nested);
    // Never write heredoc text into the policy: the body could hold secrets. "No" once still works.
    const hdLike = command !== undefined && leadingHeredoc(command) !== undefined;
    const options: CardOption[] = [
      ...(list.length > 1 ? [{ label: "Answer each step separately", kind: "more" as const }] : []),
      ...(list.some((p, i) => rungsOf(p, locked, ctx.cwd, event.toolName).rungs.length)
        ? [{ label: "This session only", kind: "yes" as const }, { label: "Everywhere (all projects)", kind: "always" as const }] : []),
      ...(hdLike ? [] : [{ label: "Block always (save a never rule)", kind: "no" as const }]),
      // The dial is offered only where the dial itself asked the question (a rule's ask stands).
      ...(d.source.startsWith("dial ") ? [{ label: TURN_DIAL, kind: "more" as const }] : []),
      BACK,
    ];
    const picked = await askCard(ctx, approval({
      lead: "More for this call:",
      // A heredoc stays a bounded preview here too — the full source is one `v` away on the main card.
      blocks: hasHeredoc && command !== undefined ? heredocBlocks(command, parsed) : [subject(event.toolName, input)],
      options,
    }), { explain: button });
    if (!picked) return "closed";
    if (picked === "Back") return "back";
    if (picked === "Answer each step separately") return reviewSteps(ctx, config, d, event.toolName, input, trace, list, true, locked, button);
    if (picked === TURN_DIAL) {
      const turned = await turnDial(ctx, config, d, button);
      return turned === "changed" ? "changed" : turned === "back" ? "back" : "closed";
    }
    if (picked.startsWith("Block always")) return (await blockAlways(ctx, event.toolName, input)) ? "never" : "back";
    // Session-only or everywhere: each pending part at its default rung.
    const where = picked.startsWith("Everywhere") ? "everywhere" as const : "session" as const;
    const saved = await remember(ctx, d, event.toolName, list, undefined, where, button);
    notifyReadable(ctx, saved ? `guard: remembered ${saved} approval${saved === 1 ? "" : "s"} ${where === "everywhere" ? "for every folder" : "for this session"}.` : "guard: nothing could be saved for this call.", saved ? "info" : "warning");
    return saved ? "allow" : "back";
  }

  /** What a refused step reports back: which pending step it was, its short text, and the user's note. */
  type Declined = { index: number; text: string; note?: string };

  /**
   * One card per step that still needs an answer (More → each step, or compoundCommands "each-step").
   * The line runs only when every step was approved; "a" on a step saves that step's approval.
   */
  async function reviewSteps(ctx: any, config: Config, d: Decision, toolName: string, input: Record<string, unknown>, trace: Trace, list: Pending[], canBack: boolean, locked: boolean, button?: ExplainButton): Promise<"back" | "allow" | "closed" | { declined: Declined }> {
    const all = d.steps ?? [];
    const parsed = SHELLS.has(toolName) ? stepsFor(String(input.command ?? ""), toolName) : [];
    const approved = new Set<Pending>();
    for (const [index, p] of list.entries()) {
      const { rungs, defaultIndex } = rungsOf(p, locked, ctx.cwd, toolName);
      const hd = p.step?.heredoc;
      let full = false;
      const baseOptions: CardOption[] = [
        { label: "Yes, once", key: "y", kind: "yes" },
        ...(rungs.length ? [{ label: "Yes, and don't ask again for: {value}", key: "a", kind: "always" as const, adjust: { choices: rungs.map((r) => r.label), index: defaultIndex } }] : []),
        { label: "No", key: "n", kind: "no", notePrompt: "why it's refused" },
        ...(hd ? [{ label: "Full source", key: "v", kind: "more" as const }] : []),
        ...(canBack ? [BACK] : []),
      ];
      for (;;) {
        const out: { label?: string; note?: string; adjust?: number } = {};
        const choice = await askCard(ctx, approval({
          tone: d.capped || p.decision.personOnly ? "danger" : "ask",
          lead: `Step ${index + 1} of ${list.length} that needs an answer: DAVE wants to ${p.decision.why}. Allow this step?`,
          blocks: [{ label: `${hd ? `${heredocLabel(hd)} · ` : ""}step ${all.indexOf(p.decision) + 1} of ${all.length} in the command`, text: hd && !full ? heredocPreview(hd) : p.decision.text }],
          details: all.map((s, i) => {
            const ok = [...approved].some((q) => q.decision === s);
            return [i ? "" : "all steps", `${s === p.decision ? "▶" : ok || s.mode === "allow" ? "✔" : STEP_ICON[s.mode]} ${stepRow(parsed, all.indexOf(s), s.text)} · ${s === p.decision ? "asking now" : ok ? "approved just now" : stepVerdict(s)}`] as [string, string];
          }),
          note: "Each step is answered on its own; the command runs only if every step is approved.",
          options: baseOptions.map((o) => (o.key === "v" ? { ...o, label: full ? "Preview" : "Full source" } : o)),
        }), { explain: button, out });
        if (choice) trace.answers.push(choice + (out.note ? ` (note: ${out.note})` : ""));
        if (choice === "Full source" || choice === "Preview") { full = !full; continue; }
        if (choice === "Back") return "back";
        if (choice === "Yes, once") { approved.add(p); break; }
        if (choice?.startsWith("Yes, and")) {
          const saved = await remember(ctx, d, toolName, [p], out.adjust, "project", button);
          if (saved) { approved.add(p); break; }
          notifyReadable(ctx, "guard: nothing was remembered — this step needs your answer each time.", "warning");
          continue;
        }
        return choice === "No" ? { declined: { index: all.indexOf(p.decision), text: p.decision.text, note: out.note } } : "closed";
      }
    }
    return "allow";
  }

  /** A call that ran under the current model's read grant: log it so other models don't get its result. */
  function noteTrustedRead(ctx: any, event: any, d: Decision) {
    if (d.source !== "trusted model read" || typeof event?.toolCallId !== "string" || !event.toolCallId) return;
    const k = currentKey(ctx.model);
    if (!k) return;
    trustedReads.set(event.toolCallId, k);
    pi.appendEntry("guard-trusted-read", { toolCallId: event.toolCallId, key: k });
  }

  // `sensitive` names a built-in "always ask" file the call changes (AGENTS.md, CI): it can't be allowed silently.
  async function gate(event: any, ctx: any, trace: Trace, sensitive?: string): Promise<{ block: true; reason: string } | undefined> {
    const { config } = load(ctx.cwd, ctx);
    const input = (event.input ?? {}) as Record<string, unknown>;
    const first = decide(config, event.toolName, input, ctx.cwd, ctx.model);
    trace.first = { layer: layerOfRule(first.rule), says: first.mode, source: first.source, why: first.why };
    if (first.steps) trace.steps = first.steps.length;
    // A bypass runs covered ask/check calls before the card AND before the checkers — the rules
    // alone decide what a bypass may cover, so a covered call never reaches resolve, the judge or
    // the reviewer. The sensitive upgrade applies to `first` too, so routine/asks still stop at
    // protected files; a never anywhere is never covered.
    const pre = sensitive && first.mode === "allow" ? { ...first, mode: "ask" as const, why: `change ${sensitive}`, source: `built-in protection: ${sensitive} always asks` } : first;
    if (bypass && bypassCovers(bypass.level, pre, !!sensitive)) { trace.bypass = bypass.level; noteTrustedRead(ctx, event, pre); return undefined; }
    let d = await resolve(config, first, event.toolName, input, ctx.cwd, ctx, trace);
    if (sensitive && d.mode === "allow") d = { ...d, mode: "ask", why: `change ${sensitive}`, source: `built-in protection: ${sensitive} always asks` };
    let mode = d.mode;
    // With nobody to answer (print mode, a crew worker), "ask" is blocked: no answer is never a yes.
    if (mode === "ask" && !ctx.hasUI) { mode = "never"; trace.nobodyThere = true; }
    if (mode === "allow") { noteTrustedRead(ctx, event, d); return undefined; }
    if (mode === "never") {
      // A never *rule* — one a person wrote, not built-in protection or the secret-env block — can be
      // overridden once under the trusting dials: the person types RUN, for this call, never saved.
      if (isTrusting(config.dial) && ctx.hasUI && d.nevers?.length) {
        const ns = d.nevers;
        const ok = await confirmRun(ctx, {
          lead: `DAVE wants to ${d.why}. ${ns.length > 1 ? "Rules" : "Rule"} ${ns.join(" and ")} in ${config.source} says never.`,
          blocks: [{ ...subject(event.toolName, input), highlights: d.hits }],
          note: `Dial "${config.dial}" lets you override a never rule for this one call by typing RUN. No model can do this, and nothing is saved.`,
        }, event.toolName, input);
        if (ok) {
          trace.override = `RUN override of never ${ns.length > 1 ? "rules" : "rule"} ${ns.join(" and ")}`;
          d = await resolve(config, decide(config, event.toolName, input, ctx.cwd, ctx.model, new Set(ns)), event.toolName, input, ctx.cwd, ctx, trace);
          if (sensitive && d.mode === "allow") d = { ...d, mode: "ask", why: `change ${sensitive}`, source: `built-in protection: ${sensitive} always asks` };
          mode = d.mode;
          if (mode === "allow") { noteTrustedRead(ctx, event, d); return undefined; }
        }
      }
      if (mode === "never") {
        const reason = `guard: DAVE may not ${d.why} (${d.source}). Don't try another way; tell the user what you wanted to do so they can decide.${RULES_HINT}`;
        const { blocks, details } = explainDecision(config, d, event.toolName, input, ctx.cwd);
        if (d.mode === "ask") details.push(["because", "it needed your approval and no one was here to ask"]);
        details.push(["told DAVE", reason]);
        showBlocked(ctx, event.toolName, input, { title: "guard · blocked", lead: `DAVE tried to ${d.why}. The guard blocked it.`, blocks, details });
        return { block: true, reason };
      }
    }
    const isShell = SHELLS.has(event.toolName);
    const button = explainButton(ctx, config, event.toolName, input);
    const list = pendingsOf(d, event.toolName, input);
    // One card per step for "each-step" users; otherwise one card asks about the whole call.
    if (isShell && config.compoundCommands === "each-step" && list.length > 1) {
      const r = await reviewSteps(ctx, config, d, event.toolName, input, trace, list, false, !!d.capped || !!sensitive, button);
      if (r === "allow") return undefined;
      if (typeof r === "object") return { block: true, reason: declinedReason(r.declined) };
      return { block: true, reason: `guard: the user closed the approval; this call was not approved. ${said}` };
    }
    return approveCall(ctx, config, d, event, input, trace, sensitive, button);
  }

  // /guard judge [setup | off]: connect the decision model, separately from DAVE's own model.
  async function judgeCommand(action: string, ctx: any) {
    const say = (s: string, level: "info" | "warning" | "error" = "info") => notifyReadable(ctx, s, level);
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
        "Type it here (visible on screen)",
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
      ], `Try: ${slash} test python3 -c "import os; os.remove('notes.md')"`));
    }

    // /guard judge: status and a live check
    const { config } = load(ctx.cwd);
    if (!config.judge) return show(ctx, judgeCard({ connected: false }, slash));
    say(`Checking ${config.judge.model} at ${config.judge.url} …`);
    const result = await probe(config.judge);
    return show(ctx, judgeCard({
      connected: true, model: config.judge.model, url: config.judge.url, withKey: !!config.judge.apiKey, from: config.judge.from,
      answered: result.slice(2), failed: result.startsWith("✗"),
      settings: `otherCommands: ${config.otherCommands ?? "not set (the dial decides)"} · allow only at ${Math.round(config.judge.allowAt * 100)}%+ · if unreachable: ${config.judge.ifUnavailable} · strictest verdict: ${config.judge.maxVerdict}`,
    }, slash));
  }

  // Installs without a guard.base.jsonc get one chance at a history match, deferred off session
  // start; the result feeds pendingUpgrade like a file-base would.
  let scannedBase: ReturnType<typeof readPolicy> | undefined;
  let baseScanned = false;
  /** Is a template upgrade waiting for the user policy? File-base first, scanned base second. */
  function pendingUpgrade(): boolean {
    try {
      if (mtimeOf(USER_CONFIG) < 0) return false;
      const base = mtimeOf(BASE_FILE) >= 0 ? readPolicy(readFileSync(BASE_FILE, "utf8")) : scannedBase;
      if (!base) return false;
      const mine = readPolicy(readFileSync(USER_CONFIG, "utf8"));
      const next = readPolicy(readFileSync(TEMPLATE_FILE, "utf8"));
      return planUpgrade(base, mine, next).items.some((i) => i.kind !== "keep");
    } catch { return false; }
  }

  /** /guard policy update: merge the user policy onto the newest template, all confirmed first. */
  async function policyUpdate(ctx: ExtensionContext, setup = false): Promise<void> {
    const say = (s: string, level: "info" | "warning" = "info") =>
      setup ? setupDetails(ctx, "Guard · policy update", s) : notifyReadable(ctx, s, level);
    if (!ctx.hasUI) return say(`guard: run ${slash} policy update interactively in Pi.`, "warning");
    if (mtimeOf(USER_CONFIG) < 0) return say(`guard: there is no ${USER_SOURCE} to update.`, "warning");
    const mine = readPolicy(readFileSync(USER_CONFIG, "utf8"));
    const next = readPolicy(readFileSync(TEMPLATE_FILE, "utf8"));
    const found = findBase(mine.text, REPO_DIR);
    const plan = planUpgrade(found.base, mine, next);
    if (!plan.items.length) return say("guard: your policy is up to date with the template.");
    const cleans = plan.items.filter((i) => i.kind === "clean").length;
    const conflicts = plan.items.filter((i): i is Extract<Item, { kind: "conflict" }> => i.kind === "conflict");
    const baseNote = found.from === "history" ? `Matched your template at commit ${found.commit?.slice(0, 10)}.`
      : found.from === "file" ? "Matched your template from guard.base.jsonc."
      : "No base found: every difference between your file and the template is a conflict.";
    const scope = policyFiles(ctx.cwd).project ? ` This updates ${USER_SOURCE} — this folder's own ${CONFIG_NAME} is unchanged.` : "";
    const loose = plan.items.filter((i) => loosens(i, plan.items)).length;
    const choices = new Map<string, Choice>();
    const summary = await askCard(ctx, {
      title: "guard · policy update", tone: "ask", escHint: "cancel the update",
      lead: `${cleans} upgrade${cleans === 1 ? "" : "s"} apply cleanly · ${conflicts.length} conflict${conflicts.length === 1 ? "" : "s"} with rules or settings you changed`,
      note: [baseNote + scope, loose ? `${loose} of these loosen your policy` : ""].filter(Boolean).join("\n"),
      options: [
        ...(conflicts.length ? [{ label: "Review conflicts one by one", kind: "more" as const }] : []),
        { label: "Accept all upgrades (mine are overridden where they conflict)", kind: "yes" as const },
        { label: "Keep all mine where they conflict", kind: "more" as const },
        { label: "Cancel", kind: "no" as const },
      ],
    });
    if (!summary || summary === "Cancel") return say("guard: policy update cancelled — nothing was written.");
    if (summary.startsWith("Accept all")) for (const c of conflicts) choices.set(`${c.area}:${c.key}`, "next");
    else if (summary.startsWith("Keep all")) for (const c of conflicts) choices.set(`${c.area}:${c.key}`, "mine");
    else {
      // Review each conflict; a bulk answer resolves the rest.
      const value = (doc: { rules: { key: string; source: string }[]; settings: Record<string, unknown> }, c: Extract<Item, { kind: "conflict" }>): string =>
        c.area === "rule" ? doc.rules.find((r) => r.key === c.key)?.source ?? "(absent)" : JSON.stringify(doc.settings[c.key] ?? "(absent)");
      let bulk: Choice | undefined;
      for (const c of conflicts) {
        if (bulk) { choices.set(`${c.area}:${c.key}`, bulk); continue; }
        const pick = await askCard(ctx, {
          title: "guard · policy update — conflict", tone: "ask", escHint: "cancel the update",
          lead: `${describeKey(c.area, c.key)}: ${c.why}`,
          details: [
            ["yours", value(mine, c)],
            ["upgrade", value(next, c)],
            ...(found.base ? [["the version you installed", value(found.base, c)] as const] : []),
          ],
          note: loosens(c, plan.items) ? "Taking the upgrade loosens this." : undefined,
          options: [
            { label: "Keep mine", kind: "no" as const },
            { label: "Take upgrade", kind: "yes" as const },
            { label: "Accept upgrades for all remaining", kind: "more" as const },
            { label: "Keep mine for all remaining", kind: "more" as const },
          ],
        });
        if (!pick) return say("guard: policy update cancelled — nothing was written.");
        if (pick === "Keep mine") choices.set(`${c.area}:${c.key}`, "mine");
        else if (pick === "Take upgrade") choices.set(`${c.area}:${c.key}`, "next");
        else if (pick.startsWith("Accept")) { choices.set(`${c.area}:${c.key}`, "next"); bulk = "next"; }
        else { choices.set(`${c.area}:${c.key}`, "mine"); bulk = "mine"; }
      }
    }
    const merged = applyUpgrade(mine, next, plan, choices);
    const lines = previewLines(plan, found.base, choices);
    const write = await askCard(ctx, {
      title: "guard · policy update — preview", tone: "ask", escHint: "cancel the update",
      lead: `Write ${USER_SOURCE}? A backup is saved first.`,
      sections: [{ heading: `${plan.items.length} item${plan.items.length === 1 ? "" : "s"}`, rows: lines.map((text) => ({ text })) }],
      options: [{ label: "Write it", kind: "yes" as const }, { label: "Cancel", kind: "no" as const }],
    });
    if (write !== "Write it") return say("guard: policy update cancelled — nothing was written.");
    try {
      const backup = writeUpgrade(USER_CONFIG, merged, BASE_FILE, next.text);
      cache = undefined;
      verdicts.clear();
      const { config } = load(ctx.cwd);
      record(config, ctx, {
        event: "setting", what: "policy update", to: templateVersion(REPO_DIR),
        clean: String(cleans), conflicts: String(conflicts.length),
        upgrades: String(cleans + [...choices.values()].filter((v) => v === "next").length),
      });
      return say(`guard: policy updated to template ${templateVersion(REPO_DIR)}. The old file is at ${backup}`);
    } catch (err) {
      return say(`guard: couldn't write the policy (${err instanceof Error ? err.message : String(err)}).`, "warning");
    }
  }

  /** One line for the footer and the overview card. */
  const bypassText = (b: BypassState): string => `bypass: ${b.level} · ${b.scope === "session" ? "this session" : b.armed ? "next prompt" : "this prompt"}`;
  /** The bypass's footer line, like the dial's; a stale ctx (replaced session) is allowed to fail. */
  function showBypass(ctx: any): void {
    try { ctx.ui?.setStatus?.("guard-bypass", bypass ? bypassText(bypass) : undefined); } catch { /* the session was replaced */ }
  }
  /** Turn bypass off, with an audit line and a reason in the notice. */
  function endBypass(ctx: any, reason: string): void {
    if (!bypass) return;
    bypass = undefined;
    showBypass(ctx);
    try { const { config } = load(ctx.cwd); record(config, ctx, { event: "setting", what: "bypass", to: "off", reason }); } catch { /* the notice still stands */ }
    notifyReadable(ctx, `guard: bypass off — ${reason}.`, "info");
  }
  /** Turn bypass on. Session scope needs the word BYPASS typed, like other risky settings; anything else cancels. */
  async function armBypass(ctx: any, config: Config, level: BypassLevel, scope: BypassScope): Promise<boolean> {
    if (scope === "session") {
      const typed = await ctx.ui.input(`Type BYPASS to let ${level} calls run without asking until the session ends or the model changes. Anything else cancels.`, "");
      if ((typed ?? "").trim() !== "BYPASS") return false;
    }
    bypass = startBypass(level, scope, agentRunning);
    showBypass(ctx);
    record(config, ctx, { event: "setting", what: "bypass", to: level, scope });
    notifyReadable(ctx, `guard: bypass on — ${level}, ${bypass.armed ? "the next prompt" : scope === "prompt" ? "this prompt" : "this session"}. ${LEVEL_HELP[level]}.`, "warning");
    return true;
  }

  const BYPASS_LEVEL_NAMES: readonly BypassLevel[] = ["routine", "asks", "all"];
  const BYPASS_SCOPES: readonly { label: string; scope: BypassScope; help: string }[] = [
    { label: "This prompt", scope: "prompt", help: "ends when the current agent run does" },
    { label: "This session (type BYPASS)", scope: "session", help: "until /reload, a model switch, or you turn bypass off" },
  ];

  /** The two bypass cards — level, then scope — used by the ask card's Bypass… and /guard bypass. */
  async function pickBypass(ctx: any, level: BypassLevel | undefined, scope: BypassScope | undefined): Promise<{ level: BypassLevel; scope: BypassScope } | undefined> {
    if (!level) {
      const picked = await askCard(ctx, approval({
        lead: "Let which asks run without a card?", blocks: [],
        details: BYPASS_LEVEL_NAMES.map((l) => [l, LEVEL_HELP[l]]),
        options: [...BYPASS_LEVEL_NAMES.map((l) => ({ label: l, kind: "more" as const })), BACK],
      }));
      if (!picked || picked === "Back") return undefined;
      level = picked as BypassLevel;
    }
    if (!scope) {
      const picked = await askCard(ctx, approval({
        lead: `Bypass ${level} for how long?`, blocks: [],
        details: BYPASS_SCOPES.map((s) => [s.label, s.help]),
        options: [...BYPASS_SCOPES.map((s) => ({ label: s.label, kind: s.scope === "session" ? "always" as const : "yes" as const })), BACK],
      }));
      if (!picked || picked === "Back") return undefined;
      scope = BYPASS_SCOPES.find((s) => s.label === picked)?.scope;
    }
    return scope ? { level, scope } : undefined;
  }

  /** The Bypass… follow-up inside the approval card: pick, confirm, arm. "allow" when the new bypass covers this call. */
  async function bypassFlow(ctx: any, config: Config, d: Decision, sensitive: string | undefined): Promise<"allow" | "back"> {
    const picked = await pickBypass(ctx, undefined, undefined);
    if (!picked || !(await armBypass(ctx, config, picked.level, picked.scope))) return "back";
    if (bypassCovers(picked.level, d, !!sensitive)) return "allow";
    notifyReadable(ctx, `guard: bypass is on (${picked.level}), but it doesn't cover this call — answer it as usual.`, "info");
    return "back";
  }

  /** The /guard subcommands, for tab completion and one-line help. */
  const GUARD_SUBS: readonly { name: string; help: string }[] = [
    { name: "setup", help: "create your user policy or show how to configure it" },
    { name: "on", help: "apply the rules again" },
    { name: "off", help: "ask nothing (built-in protection stays)" },
    { name: "approvals", help: "saved approvals: list · remove <n|id> · import <file>" },
    { name: "clear-approvals", help: "forget this session's approvals" },
    { name: "dial", help: "how freely calls run without asking" },
    { name: "models", help: "reviewer, judge and explainer settings" },
    { name: "audit", help: "recent decisions · audit [n]" },
    { name: "explain", help: "explain the last blocked call, or a command" },
    { name: "judge", help: "connect a decision model · judge setup | off" },
    { name: "test", help: "what would this shell command do?" },
    { name: "test-read", help: "what would reading this path do?" },
    { name: "test-file", help: "what would writing this path do?" },
    { name: "share", help: "share trusted-read results with the current model" },
    { name: "bypass", help: "run asks without cards · bypass [routine|asks|all] [prompt|session] | off" },
    { name: "policy", help: "update your policy to the newest template" },
    { name: "drill", help: "the verdict-labeling drill · drill [lan|stop]" },
  ];

  /** Tab completion for /guard: the subcommand first, then the fixed words each one takes.
   *  `value` replaces the whole argument text, so each item carries the words typed so far. */
  function guardCompletions(argumentPrefix: string): { value: string; label: string; description?: string }[] | null {
    const open = argumentPrefix === "" || /\s$/.test(argumentPrefix);
    const words = argumentPrefix.split(/\s+/).filter(Boolean);
    const done = open ? words : words.slice(0, -1);
    const typed = open ? "" : words[words.length - 1] ?? "";
    const offer = (list: readonly { name: string; help: string }[]) => {
      const items = list
        .filter((w) => w.name.startsWith(typed))
        .map((w) => ({ value: `${done.join(" ")}${done.length ? " " : ""}${w.name}`, label: w.name, description: w.help }));
      return items.length ? items : null;
    };
    if (!done.length) return offer(GUARD_SUBS);
    if (done.length === 1) {
      if (done[0] === "dial") return offer(DIALS.map((name) => ({ name, help: DIAL_HELP[name as Dial] })));
      if (done[0] === "approvals") return offer([
        { name: "list", help: "show saved approvals" },
        { name: "remove", help: "delete one by number or id" },
        { name: "import", help: "import from a JSONC file" },
      ]);
      if (done[0] === "models") return offer([
        { name: "trust", help: "grant or revoke read access for a model and endpoint" },
        { name: "modelCheck", help: "reviewer model: off or provider/model" },
        { name: "judge", help: "off · check-rules-only · on" },
        { name: "first", help: "who is asked first: model · judge" },
        { name: "audit", help: "on · off" },
        { name: "explainer", help: "provider/model or off" },
      ]);
      if (done[0] === "judge") return offer([{ name: "setup", help: "connect a decision model" }, { name: "off", help: "disconnect it" }]);
      if (done[0] === "policy") return offer([{ name: "update", help: "merge template upgrades into your policy" }]);
      if (done[0] === "bypass") return offer([
        { name: "routine", help: LEVEL_HELP.routine },
        { name: "asks", help: LEVEL_HELP.asks },
        { name: "all", help: LEVEL_HELP.all },
        { name: "off", help: "turn the bypass off" },
      ]);
      if (done[0] === "drill") return offer([{ name: "lan", help: "serve on the LAN so other devices can play" }, { name: "stop", help: "stop the drill server" }]);
      return null;
    }
    const pair = `${done[0]} ${done[1]}`;
    if (done.length === 2) {
      if (pair === "models judge") return offer([{ name: "off", help: "" }, { name: "check-rules-only", help: "only where a rule says check" }, { name: "on", help: "legacy alias for check-rules-only" }]);
      if (pair === "models first") return offer([{ name: "model", help: "the reviewer answers first" }, { name: "judge", help: "the judge answers first" }]);
      if (pair === "models audit") return offer([{ name: "on", help: "" }, { name: "off", help: "" }]);
      if (pair === "models modelCheck" || pair === "models explainer") return offer([{ name: "off", help: "" }]);
      if (done[0] === "dial" && (DIALS as readonly string[]).includes(done[1])) return offer([{ name: "save", help: "keep it in the policy file" }]);
      if (done[0] === "bypass" && (BYPASS_LEVEL_NAMES as readonly string[]).includes(done[1])) return offer([
        { name: "prompt", help: "until the current run ends" },
        { name: "session", help: "until /reload or a model switch" },
      ]);
      if (pair === "approvals remove") {
        try {
          return offer(approvalsFor(process.cwd()).flatMap((a, i) => {
            const help = a.line ?? a.words.join(" ");
            return [{ name: String(i + 1), help }, { name: a.id, help }];
          }));
        } catch { return null; }
      }
    }
    return null;
  }

  registerGuardSetup(pi, ctx => guardMenu(ctx, REPO_DIR, {
    current() {
      const { config, problems } = load(ctx.cwd);
      return {config, session: !!dialOverride, active: !on ? "off" : bypass ? bypassText(bypass) : "on", warnings: problems.length};
    },
    async change(config, dial) { await confirmDial(ctx, config, dial, true); },
    update: () => policyUpdate(ctx, true),
    slash,
  }));

  const command: DaveCommandGroup = {
    description: "Guard rules, approvals, models and audit",
    getArgumentCompletions: guardCompletions,
    handler: async (args, ctx) => {
      const [sub, ...restWords] = (args || "").trim().split(/\s+/);
      const rest = (args || "").trim().slice(sub.length).trim();
      const { config, problems } = load(ctx.cwd);
      const say = (s: string, level: "info" | "warning" = "info") => notifyReadable(ctx, s, level);

      if (sub === "setup") {
        try {
          const result = await setupPolicy(REPO_DIR, ctx, slash);
          say(result);
          showDial(ctx);
        } catch (error) { say(`Guard setup failed. ${String(error)}`, "warning"); }
        return;
      }
      if (sub === "explain") {
        // /guard explain <command> explains any command; bare, the last call the guard blocked.
        const target = rest ? { toolName: "bash", input: { command: rest } as Record<string, unknown> } : lastBlocked;
        if (!target) return say(`guard: nothing has been blocked this session. ${slash} explain <command> explains any command.`);
        const button = explainButton(ctx, config, target.toolName, target.input);
        if (!button) return say(`guard: no model to explain with. Pick one with /model, or set one with ${slash} models explainer provider/model.`, "warning");
        let text: string;
        try {
          text = await activity.run(ctx, `explaining with ${button.by}`, button.run, EXPLAIN_TIMEOUT_MS);
        } catch (error) {
          return say(`guard: couldn't explain: ${error instanceof Error ? error.message : String(error)}`, "warning");
        }
        appendCard(ctx, {
          tone: "info", title: "guard · explanation", lead: rest ? "What this command does:" : "What the last blocked call does:",
          blocks: [subject(target.toolName, target.input), { label: `explained by ${button.by} · AI-written, can be wrong`, text }],
        });
        return;
      }
      if (sub === "share") {
        const done = await offerShare(ctx, ctx.model);
        return say(done === "shared" ? `guard: shared with ${keyLabel(currentKey(ctx.model))}.` : done === "kept" ? "guard: kept withheld." : "guard: nothing is withheld from this model.");
      }
      if (sub === "bypass") {
        const word = restWords[0];
        if (word === "off") {
          if (bypass) endBypass(ctx, "turned off");
          else say("guard: no bypass is on.");
          return;
        }
        const level = (BYPASS_LEVEL_NAMES as readonly string[]).includes(word) ? word as BypassLevel : undefined;
        if (word && !level) return say(`guard: "${word}" isn't a bypass level: ${BYPASS_LEVEL_NAMES.join(", ")}, or off.`, "warning");
        const scope = (restWords[1] === "prompt" || restWords[1] === "session") ? restWords[1] as BypassScope : undefined;
        if (restWords[1] && !scope) return say(`guard: "${restWords[1]}" isn't a scope: prompt or session.`, "warning");
        if (!ctx.hasUI) return say(`guard: ${slash} bypass needs Pi's UI.`, "warning");
        if (!word && bypass) {
          const choice = await askCard(ctx as CardContext, approval({
            lead: `Bypass is on — ${bypassText(bypass)}.`, blocks: [],
            details: [["level", LEVEL_HELP[bypass.level]], ["still applies", "never rules block; built-in protection and the RUN check still hold"]],
            options: [{ label: "Leave it on", kind: "yes" }, { label: "Off", kind: "no" }],
          }));
          if (choice === "Off") endBypass(ctx, "turned off");
          return;
        }
        const picked = await pickBypass(ctx, level, scope);
        if (picked) await armBypass(ctx, config, picked.level, picked.scope);
        return;
      }
      if (sub === "policy") {
        if (restWords[0] === "update") return policyUpdate(ctx);
        return show(ctx, noticeCard("guard · policy", "The policy subcommand.", "info", [], `Try: ${slash} policy update — merge template upgrades into your user policy.`));
      }
      if (sub === "dial") {
        const want = restWords[0];
        if (!want) return show(ctx, dialCard(config.dial, DIALS.map((x) => ({ name: x, help: DIAL_HELP[x as Dial] })), !!dialOverride, slash));
        if (!DIALS.includes(want)) return show(ctx, noticeCard("guard · dial", `"${want}" isn't a dial setting.`, "ask", [], `Choose one of: ${DIALS.join(", ")}`));
        const view = modelsView(config, ctx);
        const after = riskFor(view, config.models, want);
        let needed = confirmNeeded(riskFor(view, config.models), after);
        if (want === WHEEL && (needed === "none" || needed === "enter")) needed = "yes";
        const word = restWords.find((w) => w === "yes" || w === "RUN");
        const hint = reviewerHint(view, want, slash);
        const riskRows = [
          ...(want === WHEEL ? [{ badge: "RISK", tone: "bad" as const, text: WHEEL_WARNING }] : []),
          ...(after.level ? [{ badge: `LEVEL ${after.level}`, tone: (after.level >= 3 ? "bad" : "warn") as "bad" | "warn", text: after.notes.join(" ") }] : []),
          ...(hint ? [{ badge: "NOTE", tone: "info" as const, text: hint }] : []),
        ];
        if (!accepted(needed, word)) {
          const say2 = needed === "RUN" ? "RUN" : "yes";
          return show(ctx, noticeCard("guard · dial", `Not changed: ${want} needs your OK first.`, needed === "RUN" ? "danger" : "ask", riskRows, `To turn it on anyway, add "${say2}": ${slash} dial ${want} ${say2} [save]`));
        }
        const saving = restWords.includes("save");
        record(config, ctx, { event: "setting", what: "dial", from: config.dial, to: want, scope: saving ? "saved" : "session", level: after.level });
        const tone = want === WHEEL ? "danger" : "info";
        if (saving) {
          try { setDial(effectiveFile(ctx.cwd), want as Dial); dialOverride = task ? want as Dial : undefined; cache = undefined; verdicts.clear(); showDial(ctx); return show(ctx, noticeCard("guard · dial", `Dial is now ${want} (saved in ${savedWhere(ctx.cwd)}).`, tone, riskRows)); }
          catch (err) { return say(`guard: couldn't save the dial (${err instanceof Error ? err.message : String(err)}).`, "warning"); }
        }
        dialOverride = want as Dial;
        verdicts.clear();
        showDial(ctx);
        return show(ctx, noticeCard("guard · dial", `Dial is now ${want} for this session.`, tone, riskRows, `Add "save" to keep it in ${savedWhere(ctx.cwd)}.`));
      }
      if (sub === "models") {
        if (restWords[0] === "trust") {
          if (!ctx.hasUI || restWords.length !== 1) return say(`Use ${slash} models trust interactively in Pi.`, "warning");
          const stamp = stampOf(MODELS_FILE);
          const { settings, problems } = readModelSettings(MODELS_FILE);
          if (problems.length) return say("Fix guard-models.json before editing trust. " + problems.join(" "), "warning");
          try {
            const models = [...(ctx.model ? [ctx.model] : []), ...modelsView(config, ctx).available];
            const change = await editTrust(ctx.ui, models, settings.modelTrust ?? []);
            if (!change) return say("Read trust unchanged.");
            if (stamp !== stampOf(MODELS_FILE)) return say(`Model settings changed. Reopen ${slash} models trust.`, "warning");
            const modelTrust = updateGrants(settings.modelTrust ?? [], change);
            saveModelSettings(MODELS_FILE, { ...settings, modelTrust });
            cache = undefined;
            verdicts.clear();
            const label = change.provider + "/" + change.modelId;
            if (settings.audit) appendAudit(AUDIT_FILE, { event: "setting", what: "trustedModel " + label, from: String(!change.trustedModel), to: String(change.trustedModel), scope: "saved" });
            return say("Read trust " + (change.trustedModel ? "enabled" : "revoked") + " for " + label + " @ " + change.baseUrl);
          } catch (error) {
            return say("Could not update read trust. " + (error instanceof Error ? error.message : String(error)), "warning");
          }
        }
        const result = modelsCommand(restWords, modelsView(config, ctx), slash);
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
        catch { return show(ctx, noticeCard("guard · audit", "No audit log yet.", "info", [{ ...(config.models.audit ? { badge: "ON", tone: "good" as const } : { badge: "OFF", tone: "muted" as const }), text: config.models.audit ? "It starts with the first model or judge decision." : `Auditing is off: ${slash} models audit on.` }], AUDIT_FILE)); }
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
      if (sub === "clear-patterns" || sub === "clear-approvals") {
        sessionApprovals.clear();
        return show(ctx, noticeCard("guard · approvals", "Session approvals cleared.", "info", [], `Saved approvals remain in ${APPROVALS_FILE} (${slash} approvals).`));
      }
      if (sub === "off") {
        on = false;
        return show(ctx, noticeCard("guard · OFF", `Rules in ${config.source} and the judge are skipped for this session.`, "danger", [{ badge: "RUN", tone: "warn", text: "The last look for catastrophic commands still runs, and so does the built-in protection of secrets." }], `${slash} on turns the rules back on.`));
      }
      if (sub === "on") {
        on = true;
        sessionApprovals.clear();
        verdicts.clear();
        return show(ctx, noticeCard("guard · ON", `Rules from ${config.source} apply again.`, "info", [], "Session approvals and judge answers were cleared."));
      }
      if (sub === "approvals") {
        const word = restWords[0] || "list";
        if (word === "remove") {
          const gone = restWords[1] ? removeApproval(ctx.cwd, restWords[1]) : undefined;
          if (!gone) return show(ctx, noticeCard("guard · approvals", `No approval numbered or named "${restWords[1] ?? ""}".`, "ask", [], `${slash} approvals lists them with their numbers.`));
          return show(ctx, noticeCard("guard · approvals", `Removed approval ${gone.id}.`, "info", [{ badge: "GONE", tone: "warn", text: gone.line ?? gone.words.join(" "), sub: `${gone.match} · ${gone.effect}` }]));
        }
        if (word === "import" && restWords[1]) {
          // Import approvals from another file's "approvals" or "projects" export, or a flat list.
          const file = path.resolve(ctx.cwd, restWords.slice(1).join(" "));
          try {
            const parsed = parseJsonc(readFileSync(file, "utf8")) as { approvals?: Approval[]; projects?: Record<string, Approval[]> } | Approval[];
            const list = Array.isArray(parsed) ? parsed : parsed.projects?.[realish(ctx.cwd)] ?? parsed.approvals ?? [];
            let added = 0;
            for (const raw of list) {
              const { id: _a, created, used: _u, count, ...rest } = raw;
              addApproval(ctx.cwd, makeApproval({ ...rest, created, count }));
              added++;
            }
            verdicts.clear();
            return show(ctx, noticeCard("guard · approvals", `Imported ${added} approval${added === 1 ? "" : "s"} from ${file}.`, "info", [], `They apply from now on (${slash} approvals to list them).`));
          } catch (error) {
            return show(ctx, noticeCard("guard · approvals", `Couldn't import ${file}: ${error instanceof Error ? error.message : String(error)}`, "ask", [], 'Expected a JSON/JSONC file with an "approvals" list.' ));
          }
        }
        const mine = approvalsFor(ctx.cwd);
        const here = sessionApprovals.get(realish(ctx.cwd)) ?? [];
        return show(ctx, noticeCard("guard · approvals", `${mine.length} saved approval${mine.length === 1 ? "" : "s"}${here.length ? ` (+ ${here.length} session-only)` : ""}.`, "info", [
          ...mine.map((a, i) => ({ badge: `${i + 1}`, tone: "info" as const, text: a.line ?? a.words.join(" "), sub: `${a.match} · ${a.effect}${a.host ? ` · ${a.host}` : ""}${a.runs ? " · asks if the script changes" : ""} · used ${a.count}× · id ${a.id}` })),
          ...here.map((a) => ({ badge: "SESS", tone: "muted" as const, text: a.line ?? a.words.join(" "), sub: `${a.match} · ${a.effect} · this session only` })),
        ], `Kept in ${APPROVALS_FILE}, outside this repo. ${slash} approvals remove <number|id> · ${slash} approvals import <file>.`));
      }
      if (sub === "judge") return judgeCommand(restWords[0] || "", ctx);
      if (sub === "try" && restWords.length) {
        // For another program that shows what the guard would do (over RPC): one line of JSON. Asks no model and runs nothing.
        const input = { command: rest };
        const hits = protectedTouches("bash", input, ctx.cwd);
        const blocked = hits.find((h) => h.level === "secret" || isReadOnlyWrite(h));
        const guarded = hits.find((h) => (h.level === "guard" || h.level === "readonly") && h.access === "write");
        const sensitive = hits.find((h) => h.level === "sensitive" && h.access === "write");
        const bad = catastropheIn("bash", input, ctx.cwd);
        const d = decide(config, "bash", input, ctx.cwd, ctx.model);
        const builtIn = "built-in protection";
        const [mode, why, by] = blocked ? ["never", `use ${blocked.what}`, builtIn]
          : d.mode === "never" && !(d.nevers?.length && isTrusting(config.dial)) ? ["never", d.why, d.source]
          : guarded ? ["run", `change ${guarded.what}`, builtIn]
          : bad ? ["run", bad, builtIn]
          : d.mode === "never" ? ["run", d.why, d.source]
          : sensitive && d.mode === "allow" ? ["ask", `change ${sensitive.what}`, builtIn] : [d.mode, d.why, d.source];
        return ctx.ui.notify(JSON.stringify({ guardTry: { mode, why, by, rule: by === d.source && d.rule ? ruleBlock(config, d.rule, ctx.cwd).text : "", dial: config.dial, problems } }), "info");
      }
      if ((sub === "test" || sub === "test-file" || sub === "test-read") && restWords.length) {
        // The same path as a real call: built-in protection first, then the rules and the judge.
        const [toolName, input]: [string, Record<string, unknown>] = sub === "test" ? ["bash", { command: rest }] : [sub === "test-read" ? "read" : "write", { path: rest }];
        const label = sub === "test" ? rest : `${toolName} ${rest}`;
        const hits = protectedTouches(toolName, input, ctx.cwd);
        const secret = hits.find((h) => h.level === "secret");
        if (secret) return show(ctx, testCard({ label, verdict: "never", why: `use ${secret.what} (${secret.text})`, source: "built-in protection; guard.jsonc can't change it", off: !on }, slash));
        const readOnly = hits.find(isReadOnlyWrite);
        if (readOnly) return show(ctx, testCard({ label, verdict: "never", why: `change ${readOnly.what} (${readOnly.text})`, source: "built-in protection: read-only code is never written", off: !on }, slash));
        const guarded = hits.find((h) => (h.level === "guard" || h.level === "readonly") && h.access === "write");
        const initial = decide(config, toolName, input, ctx.cwd, ctx.model);
        if (guarded && initial.mode !== "never") return show(ctx, testCard({ label, verdict: "run", why: `change ${guarded.what} (${guarded.text})`, source: "built-in protection: runs only if you type RUN; blocked when nobody is there", lastLook: catastropheIn(toolName, input, ctx.cwd), off: !on }, slash));
        let d = await resolve(config, initial, toolName, input, ctx.cwd, ctx);
        const sensitive = hits.find((h) => h.level === "sensitive" && h.access === "write");
        if (sensitive && d.mode === "allow") d = { ...d, mode: "ask", why: `change ${sensitive.what} (${sensitive.text})`, source: "built-in protection: always asks" };
        const facts = d.effect;
        // A never rule under a trusting dial is overridable once by typing RUN, so it's a "run", not a "never".
        const runOverride = d.mode === "never" && !!d.nevers?.length && isTrusting(config.dial);
        return show(ctx, testCard({
          label, verdict: runOverride ? "run" : d.mode, why: d.why, source: runOverride ? `never rule; dial ${config.dial} lets you type RUN once` : d.source, off: !on, lastLook: catastropheIn(toolName, input, ctx.cwd),
          effect: facts && { name: facts.effect, facts: [
            facts.writesIn.length ? `writes in project: ${facts.writesIn.slice(0, 3).join(", ")}` : "",
            facts.pathsOut.length ? `outside paths: ${facts.pathsOut.slice(0, 3).join(", ")}` : "",
            facts.hosts.length ? `hosts: ${facts.hosts.join(", ")}` : "",
            facts.envNames.length ? `env: ${facts.envNames.join(", ")}` : "",
            facts.runs ? `runs: ${facts.runs}` : "",
            facts.localInput ? "feeds local data to it" : "",
            d.personOnly ? "the floor: only you may allow it" : "",
            bypass && bypassCovers(bypass.level, d, !!sensitive) ? `bypass ${bypass.level} would run this without asking` : "",
          ].filter(Boolean) },
          steps: d.steps && d.steps.length > 1 ? d.steps.map((st) => ({ mode: st.mode, text: brief(st.text), verdict: `${stepVerdict(st)}${st.effect ? ` · ${st.effect.effect}` : ""}` })) : undefined,
        }, slash));
      }
      if (sub === "drill") {
        return runDrillCommand(restWords.join(" "), {
          local: ctx.hasUI && ctx.mode === "tui",
          start: async (mode) => {
            // One listener per runtime: a mode change restarts it, like /dave world.
            if (drillApp) await drillApp.close();
            const app = await startDrillServer({
              host: mode === "lan" ? "lan" : "loopback", cwd: ctx.cwd,
              feedback: path.join(AGENT_DIR, "guard-drill.jsonl"),
            });
            drillApp = app;
            return { localUrl: app.url, lanUrls: app.lanUrls };
          },
          close: async () => {
            if (!drillApp) return false;
            const app = drillApp;
            drillApp = undefined;
            await app.close();
            return true;
          },
          open: openWorldUrl,
          notify: (text, level) => ctx.ui.notify(text, level),
        }, slash);
      }
      show(ctx, statusCard({
        on, source: config.source, dial: config.dial, dialHelp: DIAL_HELP[config.dial], dialThisSessionOnly: !!dialOverride,
        rules: config.rules.map((r) => ({
          n: r.n, mode: r.mode,
          kind: r.command ? (r.exact ? "exact command" : "command") : r.file ? `file (${r.access === "write" ? "changes only" : r.access})` : r.pattern ? "pattern" : "tool",
          targets: (r.pattern ? [`${r.pattern.tool} ${r.pattern.glob}`] : (r.command || r.file || r.tool)!).join(", "), why: r.why,
        })),
        settings: [
          ...(task ? [["this task's rules", `${task.rules.length} added${task.dial ? `; dial at least as strict as ${task.dial}` : ""}`] as [string, string]] : []),
          ["other commands", config.otherCommands ?? "decided by the dial"], ["changes outside this folder", config.outsideThisFolder], ["reads outside this folder", config.readOutsideThisFolder],
          ["the project's own code (tests, builds, scripts)", config.projectCode ?? "decided by the dial"],
          ["installed skills (read, run)", config.installedSkills], ["read-only commands here", config.readOnlyCommands], ["destructive MCP tools", config.destructiveTools], ["when nobody can answer", config.noOneToAsk],
        ],
        builtin: PROTECTION_SUMMARY,
        judge: config.judge && { model: config.judge.model, url: config.judge.url, withKey: !!config.judge.apiKey, from: config.judge.from, allowAt: config.judge.allowAt, ifUnavailable: config.judge.ifUnavailable, maxVerdict: config.judge.maxVerdict },
        models: { modelCheck: config.models.modelCheck, judge: config.models.judge, first: config.models.first, audit: config.models.audit },
        sessionAllowed: (sessionApprovals.get(realish(ctx.cwd)) ?? []).map((a) => a.line ?? a.words.join(" ")),
        sessionPatterns: approvalsFor(ctx.cwd).map((a) => `${a.id}: ${a.line ?? a.words.join(" ")}`),
        upgrade: pendingUpgrade(),
        bypass: bypass ? bypassText(bypass) : undefined,
        problems,
      }, slash));
    },
  };
  const bindCommand = registerDaveCommandGroup(pi, "guard", command, () => pi.registerCommand("guard", command));
}
