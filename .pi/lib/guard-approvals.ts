// Saved approvals, kept outside the repository in ~/.pi/agent/guard-approvals.jsonc and keyed by
// the project's real path. One record answers "may this run again": the program (with a
// subcommand when one matters), how much of the command must match, the folder its file arguments
// must stay under, and the effect class it was approved for. An approval made from a rule's own
// question records that rule's id, and only then may it run ahead of the rule.
//
// Rules say what the guard should do. Approvals remember what the user already answered. The store
// is read again before every call (same stamps as the policy file), so /guard approvals and edits
// to the file take effect at once.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { baseWord, squash, type Step } from "./guard-command.ts";
import { expandHome, type TouchedPath } from "./guard-paths.ts";
import { realish } from "./guard-protect.ts";
import { parseJsonc, ruleHash, AGENT_DIR } from "./guard-config.ts";
import type { Effect, EffectFacts } from "./guard-effects.ts";

export const APPROVALS_FILE = path.join(AGENT_DIR, "guard-approvals.jsonc");

/** One saved answer. */
export interface Approval {
  /** Stable short hash of the identifying fields, for /guard approvals remove. */
  id: string;
  /** "bash"/"powershell" for shell steps, or the tool's name for a non-shell call. */
  tool: string;
  /** The leading words that must match, e.g. ["npm","test"] or ["git","push"]; program alone when words is one. */
  words: string[];
  /** "line": the whole step text must be this. "words": the leading words match, the rest may differ. "program": only words[0]. "target": a literal heredoc write to this file, whatever its contents. */
  match: "line" | "words" | "program" | "target";
  /** The approved step text, for match "line" and for showing. For a literal heredoc write this is the header plus a content fingerprint — the body itself is never saved. */
  line?: string;
  /** For match "target": the write destination (real path) the approval covers. */
  target?: string;
  /** A send/fetch approval counts only toward this host. */
  host?: string;
  /** Every real path the call touches must sit under this folder (the project, or the outside folder named). */
  under?: string;
  /** The effect class this was approved for; a call that classifies differently asks again. */
  effect: Effect;
  /** The id of the ask rule this approval was created from; only then may it run ahead of that rule. */
  except?: string;
  /** For "run": the file whose change should ask again (script file, or the package.json script line). */
  runs?: { file: string; sha: string };
  created: string;
  used?: string;
  count: number;
  /** A note the user left on the card. */
  note?: string;
}

/** The file's shape: one list of approvals per project, by its real path. */
interface Store { projects: Record<string, Approval[]> }

/** A short stable id from the identifying fields. */
function approvalId(a: Omit<Approval, "id" | "created" | "used" | "count">): string {
  return ruleHash(JSON.stringify({ t: a.tool, w: a.words, m: a.match, l: a.line, h: a.host, u: a.under, e: a.effect, x: a.except, g: a.target }));
}

/** Build a complete approval record. */
export function makeApproval(a: Omit<Approval, "id" | "created" | "used" | "count"> & Partial<Pick<Approval, "created" | "count">>): Approval {
  const id = approvalId(a);
  return { ...a, id, created: a.created ?? new Date().toISOString(), count: a.count ?? 1 };
}

export function readApprovals(): Store {
  try {
    const raw = parseJsonc(readFileSync(APPROVALS_FILE, "utf8")) as Partial<Store>;
    const projects = raw && typeof raw === "object" && raw.projects && typeof raw.projects === "object" ? raw.projects : {};
    for (const list of Object.values(projects)) if (!Array.isArray(list)) return { projects };
    return { projects };
  } catch {
    return { projects: {} };
  }
}

export function writeApprovals(store: Store): void {
  mkdirSync(path.dirname(APPROVALS_FILE), { recursive: true });
  writeFileSync(APPROVALS_FILE, JSON.stringify(store, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
}

/** The store key for approvals that apply in every folder. */
const EVERYWHERE = "*";

/** The approvals for this project (keyed by its real path, so a symlinked name shares them). */
export function approvalsFor(cwd: string): Approval[] {
  const projects = readApprovals().projects;
  return [...(projects[EVERYWHERE] ?? []), ...(projects[realish(cwd)] ?? [])];
}

/** Add an approval under one store key; an identical one just bumps its count. */
function addUnder(key: string, approval: Approval): void {
  const store = readApprovals();
  const list = store.projects[key] ??= [];
  const same = list.findIndex((a) => a.id === approval.id);
  if (same >= 0) list[same] = { ...list[same], count: list[same].count + 1, used: new Date().toISOString() };
  else list.push(approval);
  writeApprovals(store);
}

/** Add an approval for this project (keyed by its real path). */
export function addApproval(cwd: string, approval: Approval): void {
  addUnder(realish(cwd), approval);
}

/** Add an approval that applies in every folder. */
export function addEverywhere(approval: Approval): void {
  addUnder(EVERYWHERE, approval);
}

/** Remove one approval by id (or by 1-based number in the project's list). Returns what was removed. */
export function removeApproval(cwd: string, idOrNumber: string): Approval | undefined {
  const store = readApprovals();
  const key = realish(cwd);
  const list = store.projects[key] ?? [];
  const n = Number(idOrNumber);
  const at = Number.isInteger(n) && n >= 1 ? n - 1 : list.findIndex((a) => a.id === idOrNumber || a.id.startsWith(idOrNumber));
  if (at < 0 || at >= list.length) return undefined;
  const [gone] = list.splice(at, 1);
  if (!list.length) delete store.projects[key];
  writeApprovals(store);
  return gone;
}

/** Mark an approval as just used (best effort; a write failure never blocks a call). */
export function touchApproval(cwd: string, id: string): void {
  try {
    const store = readApprovals();
    const a = store.projects[realish(cwd)]?.find((x) => x.id === id);
    if (a) { a.used = new Date().toISOString(); a.count++; writeApprovals(store); }
  } catch { /* the store is a convenience, not a gate */ }
}

/** sha256 of what an E4 approval runs: the script file, or the one script line in package.json. */
export function runFingerprint(file: string, scriptName?: string): string | undefined {
  try {
    const text = readFileSync(file, "utf8");
    if (path.basename(file) === "package.json" && scriptName) {
      const line = new RegExp(`"${scriptName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"\\s*:\\s*"([^"]*)"`).exec(text);
      return createHash("sha256").update(line?.[1] ?? text).digest("hex").slice(0, 16);
    }
    return createHash("sha256").update(text).digest("hex").slice(0, 16);
  } catch {
    return undefined;
  }
}

/**
 * Does this approval cover the call? The words must match at the saved width, every path it touches
 * must stay under the saved folder, the effect must be the one approved, and for "run" the file it
 * executes must be unchanged.
 */
export function covers(a: Approval, step: Step | undefined, toolName: string, touched: TouchedPath[], facts: EffectFacts, cwd: string): boolean {
  if (a.effect !== facts.effect) return false;
  // Inline code is a new script every time: a saved answer never covers it (projectCode decides it, or a person does).
  if (facts.inline !== undefined) return false;
  if (a.tool !== toolName) return false;
  if (a.runs && runFingerprint(a.runs.file) !== a.runs.sha) return false;
  if (a.host && !facts.hosts.includes(a.host)) return false;
  if (a.under) {
    const under = realish(a.under);
    for (const t of touched) {
      if (t.glob || !existsSync(t.abs)) continue;
      const rel = path.relative(under, realish(t.abs));
      if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) return false;
    }
  }
  if (!step) return a.match === "program" && a.words[0] === toolName;
  if (a.match === "target") {
    const hd = step.heredoc;
    return hd?.kind === "write" && !!hd.literal && !!hd.target && realish(path.resolve(cwd, expandHome(hd.target))) === a.target;
  }
  const words = step.variants.at(-1)!.map((w) => w.text);
  if (a.match === "line") return stepLineKey(step) === squash(a.line ?? "");
  if (a.match === "program") return !!words.length && baseWord(words[0]) === a.words[0];
  return words.length >= a.words.length && a.words.every((w, i) => w === words[i]);
}

/**
 * What a "line" approval compares: for a literal heredoc write, the header plus a fingerprint of
 * the body — the body itself is never stored, so "this exact command" can't silently cover
 * different file contents.
 */
function stepLineKey(step: Step): string {
  const hd = step.heredoc;
  if (hd?.kind === "write" && hd.literal) return `${squash(hd.header)} #sha256:${createHash("sha256").update(hd.body).digest("hex").slice(0, 16)}`;
  return squash(step.text);
}

/** The scope rungs the card offers for "don't ask again", narrowest first, with the default marked. */
export interface Rung {
  /** What the approval covers, in words ("this exact command", "npm test · any arguments"). */
  label: string;
  /** The record fields this rung contributes. */
  apply: (a: Omit<Approval, "id" | "created" | "used" | "count">) => void;
  /** Wider than the default for this effect: the spec asks for a second confirmation. */
  wide?: boolean;
}

/**
 * The ladder for one step: this exact command → the command with any arguments → the program in
 * this project. The default rung depends on the effect (E4: runner + script; E5: program + host;
 * E3/E6/E7: exact only, wider rungs confirmed again). Effects on the floor get no ladder at all.
 */
export function ladder(step: Step, facts: EffectFacts, cwd: string): { rungs: Rung[]; defaultIndex: number } {
  const words = step.variants.at(-1)!.map((w) => w.text);
  const line = squash(step.text);
  const project = realish(cwd);
  const under = facts.effect === "look-out" && facts.pathsOut.length ? path.dirname(realish(facts.pathsOut[0])) : project;
  const exact: Rung = { label: `this exact command`, apply: (a) => { a.match = "line"; a.line = line; a.under = under; } };
  const anyArgs: Rung = {
    label: `${words.slice(0, 2).join(" ")} · any arguments`,
    apply: (a) => { a.match = "words"; a.words = words.slice(0, Math.min(2, words.length)); a.under = under; },
  };
  const program: Rung = {
    label: `${baseWord(words[0] ?? "")} under ${under === project ? "this project" : under}`,
    apply: (a) => { a.match = "program"; a.words = [baseWord(words[0] ?? "")]; a.under = under; },
  };
  const hostRung: Rung | undefined = facts.hosts.length
    ? { label: `${baseWord(words[0] ?? "")} to ${facts.hosts[0]}`, apply: (a) => { a.match = "program"; a.words = [baseWord(words[0] ?? "")]; a.host = facts.hosts[0]; a.under = under; } }
    : undefined;

  // A literal heredoc write: exact means same contents (header + fingerprint), or explicitly
  // any contents to that file — never a bare "this exact command" that ignores the body.
  const hd = step.heredoc;
  if (hd?.kind === "write" && hd.literal && hd.target) {
    const targetAbs = realish(path.resolve(cwd, expandHome(hd.target)));
    const rel = path.relative(project, targetAbs);
    const targetUnder = rel === "" || rel.startsWith("..") || path.isAbsolute(rel) ? path.dirname(targetAbs) : project;
    const exactBody: Rung = { label: "this exact command and contents", apply: (a) => { a.match = "line"; a.line = stepLineKey(step); a.under = targetUnder; } };
    const targetRung: Rung = { label: `writes to or appends to ${hd.target}, any contents`, apply: (a) => { a.match = "target"; a.target = targetAbs; a.line = squash(hd.header); a.under = targetUnder; }, wide: true };
    return { rungs: [exactBody, targetRung], defaultIndex: 0 };
  }

  switch (facts.effect) {
    case "env-secret":
    case "opaque":
      return { rungs: [], defaultIndex: -1 };
    case "look":
      return { rungs: [exact, anyArgs, program], defaultIndex: 2 };
    case "look-out":
      // Reading outside the folder: the default remembers the program under that outside folder.
      return { rungs: [exact, anyArgs, program], defaultIndex: 2 };
    case "scratch":
    case "change":
      return { rungs: [exact, anyArgs, program], defaultIndex: 2 };
    case "run": {
      // E4 "ask once and remember": the approval is keyed to the script's fingerprint, so a change
      // to the script (or to the package.json line it names) asks again.
      const runNamed: Rung = facts.runs
        ? { label: `${words.slice(0, 2).join(" ")} · any arguments (${path.basename(facts.runs)} unchanged)`,
            apply: (a) => { a.match = "words"; a.words = words.slice(0, Math.min(2, words.length)); a.under = project; a.runs = { file: facts.runs!, sha: runFingerprint(facts.runs!) ?? "" }; } }
        : anyArgs;
      return { rungs: [exact, runNamed, program], defaultIndex: 1 };
    }
    case "fetch":
      return { rungs: [exact, ...(hostRung ? [hostRung] : []), program], defaultIndex: 1 };
    case "change-out":
    case "destroy":
    case "send":
    case "system":
      // High impact: exact command is the default; wider scopes ask again before they are saved.
      return { rungs: [exact, { ...anyArgs, wide: true }, { ...program, wide: true }], defaultIndex: 0 };
    default:
      return { rungs: [exact, anyArgs, program], defaultIndex: 0 };
  }
}
