// Which rule, approval, setting or effect decides a tool call — the decide() extracted from
// .pi/extensions/guard.ts, with the old read-only fast path and the dial fall-through replaced by
// the effect classifier (guard-effects.ts).
//
// Order of evaluation: "never" rules, then "ask"/"check" rules (an approval may beat an ask rule
// only when it records that rule's id), then approvals, then "allow" rules, then the effect.
// The effect's own floor — environment values, opaque commands, sends and network steps fed by
// local input — asks a person and can't be cleared by a saved answer. Under the trusting dials the
// reviewer may answer the floor steps that send nothing off this computer (reviewerMayClear).
import { plainReadOnly } from "./guard-readonly.ts";
import { existsSync } from "node:fs";
import path from "node:path";
import { allowable, baseWord, commandRuleHits, globRe, readOnlyStep, shellSteps, stepRuleHits, type Span, type Step } from "./guard-command.ts";
import { cdTarget, shellPaths, toolPaths, type TouchedPath } from "./guard-paths.ts";
import { skillUse } from "./guard-skills.ts";
import { agentFileAccess, inAgentSkills, inSkillRoot, realish } from "./guard-protect.ts";
import { patternMatches } from "./guard-pattern.ts";
import { deployLike, effectsOf, personOnly, projectRun, reviewerMayClear, sendsOffMachine, tempRoots, type EffectFacts } from "./guard-effects.ts";
import { hostScope } from "./net-scope.ts";
import { covers, type Approval } from "./guard-approvals.ts";
import { fileMatches, isTrusting, toolMatches, STRICTNESS, type Config, type Decision, type Mode, type Rule, type StepDecision } from "./guard-config.ts";

export const SHELLS = new Set(["bash", "powershell"]);
export const WRITES = new Set(["write", "edit"]);
export const READS = new Set(["read", "grep", "find", "ls"]);
// Tools that never change anything themselves. codemode only runs other tools, and each of those is checked too.
export const HARMLESS = new Set([...READS, "codemode", "tool_search", "ask_user_question", "guard_rules"]);

export interface DecideDeps {
  trustedRead?: boolean;
  /** Approvals that may cover this call: the session's first, then the stored ones. */
  approvals?: Approval[];
  /** Rules saved for this session (prompt-saved patterns; the approvals store replaces them). */
  sessionRules?: Rule[];
  /** A tool's annotations, from pi.getAllTools(). */
  annotation?: (name: string) => { destructiveHint?: boolean; readOnlyHint?: boolean } | undefined;
  /** Rule numbers the person overrode with RUN for this one call: they match nothing here. */
  overrideNever?: ReadonlySet<number>;
}

const inside = (p: string, dir: string): boolean => { const rel = path.relative(dir, p); return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel)); };

/** The effect of a non-shell tool call, from its name and the paths it touches. */
export function toolEffect(toolName: string, touched: TouchedPath[], cwd: string, annotations?: { readOnlyHint?: boolean }): EffectFacts {
  const project = realish(cwd);
  const outside = touched.filter((t) => !t.glob && !inSkillRoot(t.abs) && !inside(realish(t.abs), project)).map((t) => t.abs);
  const insideOf = touched.filter((t) => !t.glob && inside(realish(t.abs), project)).map((t) => t.abs);
  const tmps = tempRoots();
  const scratch = touched.length > 0 && touched.every((t) => !inside(realish(t.abs), project) && tmps.some((tmp) => inside(realish(t.abs), tmp)));
  const base: EffectFacts = { effect: "unknown", why: `use ${toolName}`, writesIn: insideOf, pathsOut: outside, hosts: [], envNames: [], secretEnv: [], localInput: false };
  if (WRITES.has(toolName)) {
    if (scratch) return { ...base, effect: "scratch", why: `write ${touched.map((t) => t.text).join(", ") || "a file"} under the temp folder` };
    if (outside.length) return { ...base, effect: "change-out", why: `change ${outside[0].replace(/^.*[\\/]/, (m) => m)} outside this folder` };
    return { ...base, effect: "change", why: `change ${touched[0]?.text ?? "a file"} in this folder` };
  }
  if (READS.has(toolName)) {
    if (outside.length) return { ...base, effect: "look-out", why: `read ${outside[0]} outside this folder` };
    return { ...base, effect: "look", why: `look with ${toolName}` };
  }
  if (sendsOffMachine(toolName)) return { ...base, effect: "send", why: `use ${toolName}, which changes or sends something outside this computer` };
  if (annotations?.readOnlyHint === true) return { ...base, effect: "look", why: `use ${toolName} (it only reads)` };
  return base;
}

/** What a classified effect means under this config's dial and settings (spec D2's effect-by-dial table). */
function outcome(fx: EffectFacts, config: Config): { mode: Mode; why: string; source: string; personOnly?: boolean } {
  // The floor first: a saved answer never clears it. Under the trusting dials the reviewer may answer the part
  // that sends nothing off this computer (reviewerMayClear); everything else needs a person.
  if (personOnly(fx)) {
    if (isTrusting(config.dial) && reviewerMayClear(fx)) return { mode: "check", why: fx.why, source: `the floor, which dial "${config.dial}" lets the reviewer answer` };
    return { mode: "ask", personOnly: true, why: fx.why, source: `the floor: ${fx.why}, so only you can say yes` };
  }
  // dave-take-the-wheel skips the classifier outright; the built-in protection and the last look still run.
  if (config.dial === "dave-take-the-wheel") return { mode: "allow", why: fx.why, source: `dial "${config.dial}"` };
  if (config.dial === "ask-before-everything") return { mode: "ask", why: fx.why, source: `dial "ask-before-everything"` };
  // trust-the-model sends what would ask to the reviewer; ask-before-changes asks only for effects that change.
  const trusting = config.dial === "trust-the-model";
  const ask = (why: string): { mode: Mode; why: string; source: string } => ({ mode: trusting ? "check" : "ask", why, source: trusting ? `dial "${config.dial}"` : `its effect: ${fx.effect}` });
  const source = `its effect (${fx.effect})`;
  switch (fx.effect) {
    case "look": return config.readOnlyCommands === "ask"
      ? { mode: config.dial === "ask-before-changes" ? "ask" : "check", why: fx.why, source: `readOnlyCommands in ${config.source}` }
      : { mode: "allow", why: fx.why, source };
    case "look-out":
      // E1: the readOutsideThisFolder setting under balanced; a reviewer under trusting; ask when careful.
      if (config.dial === "ask-before-changes") return ask("look outside this folder");
      if (trusting) return { mode: "check", why: fx.why, source: `dial "${config.dial}"` };
      return { mode: config.readOutsideThisFolder, why: fx.why, source: `readOutsideThisFolder in ${config.source}` };
    case "scratch": return { mode: "allow", why: fx.why, source };
    case "change": return config.dial === "ask-before-changes" ? { mode: "ask", why: fx.why, source } : { mode: "allow", why: fx.why, source };
    case "change-out":
      if (config.dial === "ask-before-changes" || trusting) return ask("change a file outside this folder");
      return { mode: config.outsideThisFolder, why: fx.why, source: `outsideThisFolder in ${config.source}` };
    case "fetch":
      // A plain fetch — git fetch/ls-remote to the configured remote, or a read-only curl — runs
      // under the looser dials, but only to hosts the guard can see are public (a curl names its
      // host on the command line; git's remote is configured, so it names none and that's fine).
      if (fx.plainFetch && !fx.localInput && !fx.writesOut?.length && (config.dial === "ask-before-anything-leaves" || trusting)
        && fx.hosts.every((h) => hostScope(h) === "public"))
        return { mode: "allow", why: fx.why, source: "its effect (plain fetch)" };
      return { mode: "check", why: fx.why, source }; // ask, or the judge when connected
    case "destroy": case "send": case "run": case "system": return ask(fx.why);
    default: return { mode: "check", why: fx.why, source: `its effect (${fx.effect})` }; // unknown: the checkers, else it asks
  }
}

/** Which rule, approval, setting or effect decides this tool call. */
export function decide(config: Config, toolName: string, input: Record<string, unknown>, cwd: string, deps: DecideDeps = {}): Decision {
  const rule = (r: Rule, hits: Span[]): Decision => ({ mode: r.mode, why: r.why, source: r.n === 0 ? "session pattern" : `rule ${r.n} in ${r.from ?? config.source}`, key: `rule:${r.n}:${r.why}`, rule: r, hits });
  const command = SHELLS.has(toolName) ? String(input.command ?? "") : undefined;
  // Heredocs are grouped only for Bash: PowerShell must never hide purported POSIX literal payloads.
  const heredocs = toolName === "bash";
  // Every path the call names and what it does to it (guard-paths.ts), so a file rule also catches
  // "cat .env", a write through "echo x > f", a path after "cd dir", and MCP tools' file_path fields.
  const touched = command !== undefined ? shellPaths(command, cwd, heredocs) : toolPaths(toolName, input, cwd);
  const target = touched[0]?.abs;
  const verifiedTarget = (t: TouchedPath): boolean =>
    t.access === "read" && !t.changes && !t.runs && !t.nameOnly && !t.glob && !t.readsAll;
  // Trust exempts verified reads from ordinary dial prompts only. Never relax explicit rules.
  const trustedRead = (facts: EffectFacts): Decision | undefined => {
    if (!deps.trustedRead || (facts.effect !== "look" && facts.effect !== "look-out")) return;
    if (facts.effect === "look-out" && config.readOutsideThisFolder === "never") return;
    return { mode: "allow", why: facts.why, source: "trusted model read", key: "trusted-read" };
  };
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
  // A script under pi's own agent dir is tool-editable and not pretrusted: it doesn't get this exemption.
  const skillRun = (t: TouchedPath) => config.installedSkills === "allow" && t.runs && !t.changes && inSkillRoot(t.abs) && !inAgentSkills(t.abs);
  const fileHits = (r: Rule, within?: Span): TouchedPath[] => touched.filter((t) =>
    (!within || (t.start >= within.start && t.end <= within.end)) && (r.access !== "write" || (t.access === "write" && !skillRun(t)))
    && (r.access !== "read" || t.access === "read" || command !== undefined || !(WRITES.has(toolName) || READS.has(toolName)))
    && r.file!.some((p) => names(p, t)));
  // The subject in the approval card is the command or the path; a match on it highlights all of it.
  const whole = (): Span[] => [{ start: 0, end: (command ?? (typeof input.path === "string" ? input.path : "")).length }];
  const steps = command !== undefined ? shellSteps(command, 0, 0, heredocs) : [];

  /** The spans this rule matched in the whole call (empty if there's nothing to point at), or undefined. */
  const matches = (r: Rule): Span[] | undefined => {
    if (r.pattern) {
      if (patternMatches(r.pattern, toolName, input, cwd)) return whole();
      const hits = steps.flatMap((step) => stepMatches(r, step) ?? []);
      return hits.length ? hits : undefined;
    }
    const hits = r.command && command !== undefined ? commandRuleHits({ command: r.command, exact: r.exact, mode: r.mode }, command, heredocs) : undefined;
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
    if (r.command) return stepRuleHits({ command: r.command, exact: r.exact, mode: r.mode }, step, command!, heredocs);
    if (r.file) {
      const files = fileHits(r, step);
      return files.length ? files.map(({ start, end }) => ({ start, end })) : undefined;
    }
    return r.tool && r.tool.some((p) => toolMatches(p, toolName)) ? [] : undefined;
  };

  // "never" rules always win, wherever they sit, and look at the whole call. A never rule the person
  // overrode with RUN for this call (deps.overrideNever) is treated as not matching, everywhere.
  const rules = [...(deps.sessionRules ?? []), ...config.rules].filter((r) => !(r.mode === "never" && deps.overrideNever?.has(r.n)));
  const nevers: { r: Rule; hits: Span[] }[] = [];
  for (const r of rules) { const hits = r.mode === "never" ? matches(r) : undefined; if (hits) nevers.push({ r, hits }); }
  if (nevers.length) return { ...rule(nevers[0].r, nevers[0].hits), nevers: nevers.map((x) => x.r.n) };

  // A command built at run time can't be matched word for word. If the line still spells out a
  // never rule ("G=git; $G push", "g*t push", "echo push | xargs git"), it's blocked as that rule.
  const dynamic = steps.find((s) => s.dynamic);
  if (command !== undefined && dynamic) {
    const tokens = command.split(/[\s;|&()<>=`'"$\\{}]+/).filter(Boolean);
    const has = (want: string) => tokens.some((t) => globRe(want).test(baseWord(t)) || globRe(want).test(t) || (/[*?]/.test(t) && globRe(baseWord(t)).test(want)));
    const spelled = rules.filter((r) => r.mode === "never" && r.command && !r.exact && r.command.some((p) => p.trim().split(/\s+/).every(has)));
    if (spelled.length) {
      const near = rule(spelled[0], steps.filter((s) => s.dynamic).map(({ start, end }) => ({ start, end })));
      return { ...near, nevers: spelled.map((r) => r.n), source: `${near.source}; spelled out at run time (${dynamic.dynamic})`, dynamic: dynamic.dynamic };
    }
  }

  /** The first approval that covers this step (any rule it may except is handled by the caller). */
  const approvals = deps.approvals ?? [];
  const approved = (step: Step | undefined, facts: EffectFacts, except?: string): Approval | undefined =>
    approvals.find((a) => (except === undefined || a.except === except) && covers(a, step, toolName, touched.filter((t) => !step || (t.start >= step.start && t.end <= step.end)), facts, cwd));
  const allowBy = (a: Approval): Decision => ({ mode: "allow", why: `${a.line ?? a.words.join(" ")} (you approved it)`, source: `approval ${a.id}`, key: `approval:${a.id}` });

  // The folder each step runs in, following a literal cd the way shellPaths does (undefined after one it can't follow).
  // A nested step (bash -c '…', a shell heredoc's body) runs where its shell does, which a cd anywhere in the line makes unclear.
  const dirs = new Map<Step, string | undefined>();
  const anyCd = steps.some((s) => s.program === "cd");
  let dir: string | undefined = cwd;
  for (const s of steps) { dirs.set(s, s.nested ? (anyCd ? undefined : cwd) : dir); if (!s.nested && s.program === "cd") dir = cdTarget(s, dir); }

  if (command !== undefined && steps.length) {
    // A shell line is decided step by step ("a && b; if c; then d; fi"): never rules (above), then
    // ask/check rules, approvals, allow rules, and last the step's effect. The strictest step decides
    // the line, so an allowed step can't wave a risky one through.
    const decideStep = (step: Step): StepDecision & { hits: Span[] } => {
      const at = { start: step.start, end: step.end, text: step.text };
      const mine = touched.filter((t) => t.start >= step.start && t.end <= step.end);
      const facts = effectsOf(step, touched, cwd);
      // Rules by class: a first "never" (the whole-call check above already returned for one), then
      // the first "ask"/"check", then the first "allow" — remembered, not returned yet.
      let askRule: { r: Rule; hits: Span[] } | undefined, allowRule: { r: Rule; hits: Span[] } | undefined;
      for (const r of rules) {
        const hits = stepMatches(r, step);
        if (!hits) continue;
        if (r.mode === "never") return { ...at, ...rule(r, hits), hits };
        if ((r.mode === "ask" || r.mode === "check") && (!askRule || STRICTNESS[r.mode] > STRICTNESS[askRule.r.mode])) askRule = { r, hits };
        if (r.mode === "allow" && !allowRule) allowRule = { r, hits };
      }
      // Secret-named environment values are never printed: nothing may clear them — not a rule,
      // an approval, a dial (including dave-take-the-wheel), or any model.
      if (facts.secretEnv.length) return { ...at, mode: "never" as const, why: `print ${facts.secretEnv.map((n) => "$" + n).join(", ")} (a secret-looking environment value)`, source: "built-in: secret-named environment values are never printed", hits: [{ start: step.start, end: step.end }], effect: facts };
      // The floor: a person only. It stands ahead of approvals, allow rules, otherCommands and every
      // checker — a "check" rule or a saved answer can never clear an opaque or secret-bearing step.
      // Under the trusting dials the reviewer may answer floor steps that send nothing off this computer.
      if (personOnly(facts)) {
        const reviewable = isTrusting(config.dial) && reviewerMayClear(facts);
        if (askRule) return { ...at, ...rule(askRule.r, askRule.hits), personOnly: !reviewable || undefined, hits: askRule.hits, effect: facts };
        const o = outcome(facts, config);
        return { ...at, mode: o.mode, personOnly: o.personOnly, why: o.why, source: o.source, hits: [{ start: step.start, end: step.end }], effect: facts };
      }
      if (askRule) {
        const free = approved(step, facts, askRule.r.id);
        if (free) return { ...at, ...allowBy(free), hits: [], effect: facts };
        return { ...at, ...rule(askRule.r, askRule.hits), hits: askRule.hits, effect: facts };
      }
      const free = approved(step, facts);
      if (free) return { ...at, ...allowBy(free), hits: [], effect: facts };
      if (allowRule) return { ...at, ...rule(allowRule.r, allowRule.hits), hits: allowRule.hits, effect: facts };
      // No exemption for wrappers, substitutions, writes, scripts, or unresolved targets.
      if (deps.trustedRead && toolName === "bash" && !step.nested && plainReadOnly(step) &&
          mine.length && mine.every(verifiedTarget)) {
        const trusted = trustedRead(facts);
        if (trusted) return { ...at, ...trusted, hits: [], effect: facts };
      }
      // An installed skill at work: running its script, or only reading its files. Rules above still win, so an
      // "ask" or "never" rule for a skill's script holds. The strict dial asks about everything, so it skips this.
      const use = config.installedSkills === "allow" && config.dial !== "ask-before-everything" && !step.dynamic && allowable(step)
        ? skillUse(mine, readOnlyStep(step), cwd) : undefined;
      if (use) return { ...at, mode: "allow" as const, why: use === "run" ? "run an installed skill's script" : "read an installed skill's files", source: "installedSkills in " + config.source, hits: [{ start: step.start, end: step.end }], effect: facts };
      // The project's own code at work: its tests, builds, scripts and literal inline code (projectCode in guard.jsonc).
      // Rules above still win (an "ask" rule for git commit or npm install holds), and the careful dials keep asking.
      if (config.projectCode && (config.dial === "ask-before-anything-leaves" || config.dial === "trust-the-model") && projectRun(facts, cwd, dirs.get(step))) {
        // Trust in the project's code does not reach its deploy-like scripts: those still ask.
        const deploy = deployLike(facts);
        return { ...at, mode: deploy ? "ask" : config.projectCode, why: deploy ? `run ${deploy}, which looks like it deploys, releases or migrates` : facts.why, source: `projectCode in ${config.source}${deploy ? "; deploy-like name" : ""}`, hits: [{ start: step.start, end: step.end }], effect: facts };
      }
      // A command that only looks inside the project (or writes a scratch file) is harmless and runs:
      // as before, that fast answer stands ahead of otherCommands. A read outside is governed by the
      // explicit readOutsideThisFolder setting, which also stands ahead of otherCommands. Anything
      // riskier is governed by an explicit otherCommands policy where one is set, else by the dial.
      const o = outcome(facts, config);
      const fast = facts.effect === "look-out" || ((facts.effect === "look" || facts.effect === "scratch") && o.mode === "allow");
      if (config.otherCommands && !fast)
        return { ...at, mode: config.otherCommands, why: "run this command", source: `otherCommands in ${config.source}`, hits: [{ start: step.start, end: step.end }], effect: facts };
      return { ...at, mode: o.mode, why: o.why, source: o.source, personOnly: o.personOnly, effect: facts, hits: [{ start: step.start, end: step.end }] };
    };
    const decided = steps.map((step) => {
      const d = decideStep(step);
      // Built at run time: only a rule that names it exactly (or the whole shell tool) may allow it unasked.
      if (!step.dynamic || d.mode !== "allow" || d.rule?.exact || d.rule?.tool) return d;
      return { ...d, mode: "ask" as const, why: "run a command that's only decided when it runs", source: `${d.source}; ${step.dynamic}` };
    });
    const worst = decided.reduce((a, b) => (STRICTNESS[b.mode] > STRICTNESS[a.mode] ? b : a));
    const base: Decision = worst.rule ? rule(worst.rule, worst.hits) : { mode: worst.mode, why: worst.why, source: worst.source, key: `effect:${worst.effect?.effect ?? "steps"}` };
    const stepNevers = [...new Set(decided.flatMap((x) => (x.rule?.mode === "never" ? [x.rule.n] : [])))];
    return {
      ...base,
      ...(worst.rule ? {} : { mode: worst.mode, why: worst.why, source: worst.source }),
      personOnly: decided.some((x) => x.personOnly) || undefined,
      effect: worst.effect,
      hits: decided.filter((x) => x.mode !== "allow").flatMap((x) => x.hits),
      steps: decided.map(({ hits: _hits, ...step }) => step),
      dynamic: dynamic?.dynamic,
      nevers: stepNevers.length ? stepNevers : undefined,
    };
  }

  // A non-shell call (or a shell line with no steps): the same order on the whole call.
  const facts = toolEffect(toolName, touched, cwd, deps.annotation?.(toolName));
  let askRule: { r: Rule; hits: Span[] } | undefined, allowRule: { r: Rule; hits: Span[] } | undefined;
  for (const r of rules) {
    const hits = matches(r);
    if (!hits) continue;
    if ((r.mode === "ask" || r.mode === "check") && (!askRule || STRICTNESS[r.mode] > STRICTNESS[askRule.r.mode])) askRule = { r, hits };
    if (r.mode === "allow" && !allowRule) allowRule = { r, hits };
  }
  if (askRule) {
    const free = personOnly(facts) ? undefined : approved(undefined, facts, askRule.r.id);
    if (free) return { ...allowBy(free), effect: facts };
    return { ...rule(askRule.r, askRule.hits), personOnly: personOnly(facts) || undefined, effect: facts };
  }
  // The floor: a person only — no approval, allow rule or checker clears it.
  if (personOnly(facts)) return { mode: "ask", personOnly: true, why: facts.why, source: `the floor: ${facts.why}, so only you can say yes`, key: "floor", effect: facts };
  const free = approved(undefined, facts);
  if (free) return { ...allowBy(free), effect: facts };
  if (allowRule) return { ...rule(allowRule.r, allowRule.hits), effect: facts };
  if (deps.trustedRead && READS.has(toolName) && touched.length && touched.every(verifiedTarget)) {
    const trusted = trustedRead(facts);
    if (trusted) return { ...trusted, effect: facts };
  }
  return { ...otherwise(command !== undefined), hits: command ? whole() : undefined, effect: facts };

  /** What decides a call no rule or approval matched: the settings, then the dial. */
  function otherwise(shell: boolean): Decision {
    if (shell && config.otherCommands) return { mode: config.otherCommands, why: "run this command", source: `otherCommands in ${config.source}`, key: `cmd:${command}` };
    // Native tools may read/write the agent dir's skills and top-level notes, and read its extensions.
    // The strict dials still ask; nothing else inside the agent dir gets this scope.
    if (config.dial !== "ask-before-everything" && !(config.dial === "ask-before-changes" && WRITES.has(toolName)) && agentFileAccess(toolName, touched))
      return { mode: "allow", why: "use a scoped Pi agent file", source: "built-in Pi agent file scope", key: "agent-file-scope" };
    // Judged by where paths really lead, so a symlink in the folder can't point a write outside it.
    const outside = (t: string) => { const rel = path.relative(realish(cwd), realish(t)); return rel.startsWith("..") || path.isAbsolute(rel); };
    if (target && WRITES.has(toolName) && outside(target)) {
      // A scratch write lands under a temp root outside the project (the project may itself live under /tmp).
      if (tempRoots().some((tmp) => inside(realish(target), tmp))) {
        return config.dial === "ask-before-everything" ? { mode: "ask", why: "write a scratch file under the temp folder", source: `dial "ask-before-everything"`, key: "scratch" }
          : { mode: "allow", why: "write a scratch file under the temp folder", source: "its effect (scratch)", key: "scratch" };
      }
      return { mode: config.outsideThisFolder, why: "change a file outside this folder", source: `outsideThisFolder in ${config.source}`, key: "outside" };
    }
    // An installed skill's own files are read as part of using it (installedSkills in guard.jsonc).
    const skillRead = (t: TouchedPath) => config.installedSkills === "allow" && inSkillRoot(t.abs);
    if (READS.has(toolName) && touched.some((t) => outside(t.abs) && !skillRead(t))) {
      return { mode: config.readOutsideThisFolder, why: "read files outside this folder", source: `readOutsideThisFolder in ${config.source}`, key: "outside-read" };
    }
    const hints = deps.annotation?.(toolName);
    if (hints?.destructiveHint === true) return { mode: config.destructiveTools, why: `use ${toolName}`, source: `destructiveTools in ${config.source}`, key: `tool:${toolName}` };
    // An MCP tool whose name says it creates or sends: always asks (E6); the floor already kept
    // secret-bearing and opaque calls for a person only.
    if (facts.effect === "send") return { mode: "ask", why: facts.why, source: "its effect: it changes or sends something", key: `tool:${toolName}` };

    const dial = (mode: Mode, why: string): Decision => ({ mode, why, source: `dial "${config.dial}"`, key: `dial:${toolName}` });
    if (config.dial === "ask-before-everything" && toolName !== "codemode" && toolName !== "guard_rules") return dial("ask", `use ${toolName}`);
    if (config.dial === "ask-before-changes" && !HARMLESS.has(toolName) && hints?.readOnlyHint !== true) return dial("ask", `use ${toolName}`);
    if (!HARMLESS.has(toolName) && !WRITES.has(toolName) && !READS.has(toolName)) return dial("check", shell ? "run this command" : `use unknown tool ${toolName}`);
    return dial("allow", "do this");
  }
}
