// When is a shell step "an installed skill at work"? Two cases, both only about files in the user's
// installed-skill folders (guard-protect.ts, inSkillRoot):
//   run   the step runs a script from a skill (dave.sh config, bash dave.sh config, python3 x.py);
//   read  the step only reads a skill's files (cat, grep, ls, head …) and names no other file outside the project.
// Editing a skill is neither: it never gets here, and needs RUN. Secrets are caught before this runs.
import type { TouchedPath } from "./guard-paths.ts";
import { namesOnlyHere } from "./guard-readonly.ts";
import { inAgentSkills, inSkillRoot } from "./guard-protect.ts";

export type SkillUse = "run" | "read";

/**
 * `touched` is what one step names; `readOnly` is whether the step is a known read-only command.
 * Anything this doesn't recognize returns undefined and is decided as usual.
 */
export function skillUse(touched: TouchedPath[], readOnly: boolean, cwd: string): SkillUse | undefined {
  const inSkills = touched.filter(t => inSkillRoot(t.abs));
  if (!inSkills.length || inSkills.some(t => t.changes || t.glob)) return undefined;
  // Scripts under pi's own agent dir are editable by tools, so they are not pretrusted: running one is decided as usual.
  if (inSkills.some(t => t.runs)) return inSkills.some(t => t.runs && inAgentSkills(t.abs)) ? undefined : "run";
  if (!readOnly) return undefined;
  // A read-only step is fine if it names nothing real outside the project and the skill folders.
  return namesOnlyHere(touched, cwd) ? "read" : undefined;
}
