// Shell commands that only look, and look only at this project: the guard lets them through without asking
// ("readOnlyCommands" in guard.jsonc). Deliberately stricter than readOnlyStep (guard-command.ts), which only means
// "doesn't write the files it names" and so also lists git add, git commit and git branch.
import { existsSync } from "node:fs";
import path from "node:path";
import { NOWHERE, readOnlyStep, type Step } from "./guard-command.ts";
import type { TouchedPath } from "./guard-paths.ts";
import { inSkillRoot, realish } from "./guard-protect.ts";

/** Programs that only print or search what they are given. Not yq, xxd -r, tee, sed or awk, which can write. */
const PROGRAMS = new Set(["cat", "head", "tail", "wc", "ls", "stat", "grep", "egrep", "fgrep", "rg", "diff", "cmp", "md5sum", "sha1sum", "sha256sum", "sha512sum",
  "du", "tree", "realpath", "readlink", "basename", "dirname", "jq", "nl", "od", "hexdump", "strings", "find", "pwd", "echo", "printf"]);
/** git subcommands that only report. Not add, commit, branch, remote, checkout… */
const GIT_SUBCOMMANDS = new Set(["status", "diff", "log", "show", "ls-files", "blame", "grep", "rev-parse", "describe"]);
/** Flags that make a looking command write a file or run another program (git diff --output=f, git grep -O, rg --pre=cmd). */
const RISKY_FLAGS = /^(--output|--ext-diff|--textconv|--open-files-in-pager|-O|--pre|--pre-glob|--hostname-bin)(=|$)/;

/** A bare name, or the same program from a standard system folder. "./cat" is a file in the project, not cat. */
const standardPath = (word: string) => !word.includes("/") || /^\/(usr\/)?(local\/)?bin\/[^/]+$/.test(word);

/** Is this one step a known looking-only command, run as itself (no sudo, env or VAR=x in front), with no risky flag? */
export function plainReadOnly(step: Step): boolean {
  if (step.dynamic || !readOnlyStep(step)) return false;
  const words = step.variants.at(-1)!;
  if (!words.length || step.variants[0][0]?.text !== words[0].text || !standardPath(words[0].text)) return false;
  if (words.slice(1).some(w => RISKY_FLAGS.test(w.text))) return false;
  if (step.program === "git") return GIT_SUBCOMMANDS.has(words[1]?.text ?? "");
  return PROGRAMS.has(step.program);
}

/**
 * Does a step name nothing but files in this project and in the installed-skill folders? Words that are not real files
 * (the pattern in grep -n "x" f, a flag's value) don't count. A path that leads outside, a glob into another folder,
 * or one the guard could not place (after a cd it could not follow) means "no".
 */
export function namesOnlyHere(touched: TouchedPath[], cwd: string): boolean {
  const here = realish(cwd);
  const outside = (p: string) => { const rel = path.relative(here, realish(p)); return rel.startsWith("..") || path.isAbsolute(rel); };
  return !touched.some(t => {
    // 2>/dev/null is the usual way to quiet a command; /dev/null is not a file anyone could be reading or changing.
    if (inSkillRoot(t.abs) || NOWHERE.test(t.abs)) return false;
    if (t.nameOnly) return true;
    const real = t.glob ? path.dirname(t.abs) : t.abs;
    return existsSync(real) && outside(real);
  });
}
