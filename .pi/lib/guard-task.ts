// Extra rules for one session: `pi --guard-task FILE`. Whoever starts Pi for a task (a dashboard, a script) can make
// that session stricter, or allow a command by name, without touching the user's own policy.
//
// They are laid over the policy, never merged into its file:
//   - the stricter of the two dials applies;
//   - rules are added. The strictest matching rule wins, so a task can't weaken an "ask" or "never" of the user's;
//   - an "allow" must name a command, so a task can't wave through everything.
// Rules that can't be read never mean "no rules": the session then asks before everything.
import { readFileSync } from "node:fs";
import { DIALS, parseJsonc, ruleHash, validate, type Config, type Dial, type Rule } from "./guard-config.ts";

export const TASK_FLAG = "guard-task";
/** Set for the programs this session starts, so a Pi started by a helper or a command keeps the same rules. */
export const TASK_ENV = "PI_GUARD_TASK";
export const TASK_SOURCE = "this task's rules";

export type TaskRules = { dial?: Dial; rules: Rule[] };

/** An allow rule that names its command: a program without wildcards, and nothing but commands. */
const namesACommand = (r: Rule): boolean => !!r.command?.length && r.command.every((c) => /^[^\s*?]+(\s|$)/.test(c.trim()));

/** Read a task's rules. Anything wrong is added to `problems`, and makes the session ask before everything. */
export function readTaskRules(file: string, problems: string[]): TaskRules {
  const wrong: string[] = [];
  let rules: Rule[] = [];
  let dial: Dial | undefined;
  try {
    const raw = parseJsonc(readFileSync(file, "utf8")) as Record<string, unknown>;
    const read = validate({ dial: raw?.dial, rules: raw?.rules ?? [] }, wrong);
    if (raw.dial !== undefined) dial = read.dial;
    rules = read.rules.filter((r) => {
      if (r.mode !== "allow" || namesACommand(r)) return true;
      wrong.push(`rule ${r.n}: an allow rule must name a command`);
      return false;
    // "check" could let a model answer what the user's dial asks a person, so it asks.
    }).map((r) => ({ ...r, mode: r.mode === "check" ? "ask" : r.mode, id: ruleHash(`task:${r.id}`), from: TASK_SOURCE }));
  } catch (error) {
    wrong.push(error instanceof Error ? error.message : String(error));
  }
  if (!wrong.length) return { dial, rules };
  problems.push(`${TASK_SOURCE} have a mistake (${wrong.join("; ")}), so the guard asks before everything in this session`);
  return { dial: "ask-before-everything", rules: rules.filter((r) => r.mode !== "allow") };
}

/** The policy with a task's rules laid over it. The policy itself is not changed. */
export function withTaskRules(config: Config, task: TaskRules): Config {
  const last = config.rules.reduce((n, r) => Math.max(n, r.n), 0);
  const tighter = task.dial !== undefined && DIALS.indexOf(task.dial) < DIALS.indexOf(config.dial);
  return {
    ...config,
    dial: tighter ? task.dial! : config.dial,
    // "Allow every other command" would answer before the dial, and undo the stricter one.
    otherCommands: tighter && config.otherCommands === "allow" ? undefined : config.otherCommands,
    rules: [...config.rules, ...task.rules.map((r, i) => ({ ...r, n: last + i + 1 }))],
  };
}
