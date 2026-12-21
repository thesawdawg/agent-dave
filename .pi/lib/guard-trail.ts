/**
 * The trail of one tool call through the guard, as one audit line (`event: "call"`).
 *
 * The guard's layers look at a call in order: built-in protection, then the rulebook (rules, settings, the dial) and the
 * pattern clerk (saved and session patterns), then the checkers that are switched on (a reviewer model, the judge), and last
 * the person. Whoever settled the call is `by`. `/dave world` replays these lines as a walk through the gates, so the line
 * says what each layer said, not only the outcome. Pure and typed; guard.ts fills a Trace as the call goes and writes the line.
 */
import { auditText, type AuditEntry } from "./guard-audit.ts";

export type Layer = "protection" | "rules" | "patterns" | "model" | "judge" | "you" | "nobody";
export type Verdict = "allow" | "ask" | "never" | "check";

/** What one switched-on checker said. */
export type CheckSaid = { by: "model" | "judge"; who: string; verdict: Verdict | "error"; detail: string };

/** What guard.ts learns about a call as it goes through. Every part is optional: a call may leave early. */
export type Trace = {
  /** Built-in protection or the last look stopped it or asked for RUN: what it names, and whether a person was asked. */
  protection?: { what: string; asked: boolean };
  /** The rulebook's or pattern clerk's own answer, before any checker. */
  first?: { layer: "rules" | "patterns"; says: Verdict; source: string; why: string };
  checks?: CheckSaid[];
  /** The label of each answer the person gave (a compound line can take several). */
  answers: string[];
  /** The call needed the person and no one was there. */
  nobodyThere?: boolean;
  /** The person typed RUN to override a never rule for this call ("RUN override of never rule 3"). */
  override?: string;
  /** How many steps a compound shell line had. */
  steps?: number;
  /** The call ran under a bypass instead of asking: the level that covered it ("asks"). */
  bypass?: string;
};

export const newTrace = (): Trace => ({ answers: [] });

/** Is this rule decision a pattern (the pattern clerk's) rather than a rule or setting (the rulebook's)? */
export function layerOfRule(rule: { pattern?: unknown } | undefined): "rules" | "patterns" {
  return rule?.pattern ? "patterns" : "rules";
}

/** What an answer label means for the record: once, this session, saved as a pattern or rule, or no. */
export function answerKind(label: string): "once" | "session" | "pattern" | "rule" | "no" {
  if (/^no\b/i.test(label) || /block/i.test(label) && !/allow/i.test(label)) return "no";
  if (/session/i.test(label)) return "session";
  if (/pattern/i.test(label)) return "pattern";
  if (/always|rule/i.test(label)) return "rule";
  return "once";
}

/** Who settled the call, given how it ended. */
export function deciderOf(trace: Trace): Layer {
  if (trace.protection) return trace.protection.asked ? "you" : "protection";
  if (trace.override || trace.answers.length) return "you";
  if (trace.nobodyThere) return "nobody";
  const consulted = trace.checks ?? [];
  const last = consulted[consulted.length - 1];
  if (last && last.verdict !== "error") return last.by;
  return trace.first?.layer ?? "rules";
}

export type CallFacts = { tool: string; input: Record<string, unknown>; cwd: string; dial: string; session: string; blocked: boolean };

/** The audit entry for one call. Command text is cut and masked by auditText, like every other line. */
export function callEntry(facts: CallFacts, trace: Trace): AuditEntry {
  const shell = typeof facts.input.command === "string";
  const text = auditText(shell ? String(facts.input.command) : typeof facts.input.path === "string" ? `${facts.tool} ${facts.input.path}` : JSON.stringify(facts.input));
  return {
    event: "call",
    session: facts.session,
    tool: facts.tool,
    text,
    cwd: facts.cwd,
    dial: facts.dial,
    final: facts.blocked ? "block" : "allow",
    by: trace.override ? `you (${trace.override})` : deciderOf(trace),
    ...(trace.override ? { override: trace.override } : {}),
    ...(trace.protection ? { protection: trace.protection } : {}),
    ...(trace.first ? { first: { ...trace.first, source: auditText(trace.first.source), why: auditText(trace.first.why) } } : {}),
    ...(trace.checks?.length ? { checks: trace.checks.map((c) => ({ ...c, detail: auditText(c.detail) })) } : {}),
    ...(trace.answers.length ? { answers: trace.answers.map((a) => ({ label: a, kind: answerKind(a) })) } : {}),
    ...(trace.nobodyThere ? { nobodyThere: true } : {}),
    ...(trace.steps && trace.steps > 1 ? { steps: trace.steps } : {}),
    ...(trace.bypass ? { bypass: trace.bypass } : {}),
  };
}
