// When is a shell step "an installed skill at work"? Two cases, both only about files in the user's
// installed-skill folders (guard-protect.ts, inSkillRoot):
//   run   the step runs a script from a skill (dave.sh config, bash dave.sh config, python3 x.py);
//   read  the step only reads a skill's files (cat, grep, ls, head …) and names no other file outside the project.
// Editing a skill is neither: it never gets here, and needs RUN. Secrets are caught before this runs.
import { existsSync } from "node:fs";
import path from "node:path";
import type { TouchedPath } from "./guard-paths.ts";
import { inSkillRoot, realish } from "./guard-protect.ts";

export type SkillUse = "run" | "read";

/**
 * `touched` is what one step names; `readOnly` is whether the step is a known read-only command.
 * Anything this doesn't recognize returns undefined and is decided as usual.
 */
export function skillUse(touched: TouchedPath[], readOnly: boolean, cwd: string): SkillUse | undefined {
  const inSkills = touched.filter(t => inSkillRoot(t.abs));
  if (!inSkills.length || inSkills.some(t => t.changes || t.glob)) return undefined;
  if (inSkills.some(t => t.runs)) return "run";
  if (!readOnly) return undefined;
  // A read-only step is fine if every other path it names is in the project, in a skill folder, or isn't a real
  // file at all (the pattern in grep -n "/dave" file is not a path). Another real file elsewhere: decided as usual.
  const home = realish(cwd);
  const elsewhere = touched.some(t => !inSkillRoot(t.abs) && existsSync(t.abs) && (() => {
    const rel = path.relative(home, realish(t.abs));
    return rel.startsWith("..") || path.isAbsolute(rel);
  })());
  return elsewhere ? undefined : "read";
}
