// A bypass lets ask/check calls run without a card, at a level the person picked, for one prompt
// or one session. Memory only — it is never a saved setting and no file holds it.
// Always outside it: never rules, built-in protection, and the last-look RUN check.

import type { Decision, StepDecision } from "./guard-config.ts";
import { personOnly, type EffectFacts } from "./guard-effects.ts";

export type BypassLevel = "routine" | "asks" | "all";
export type BypassScope = "prompt" | "session";

/** `armed`: a prompt bypass turned on while the agent is idle — it covers the next run, not this lull. */
export type BypassState = { level: BypassLevel; scope: BypassScope; armed: boolean };

/** Turn bypass on; `running` is whether an agent run is in flight right now. */
export function startBypass(level: BypassLevel, scope: BypassScope, running: boolean): BypassState {
  return { level, scope, armed: scope === "prompt" && !running };
}

/** A new run picks up an armed prompt bypass. */
export function onAgentStart(state: BypassState | undefined): BypassState | undefined {
  return state ? { ...state, armed: false } : state;
}

/** The run a prompt bypass covered is over; armed and session bypasses carry on. */
export function onAgentEnd(state: BypassState | undefined): BypassState | undefined {
  return state?.scope === "prompt" && !state.armed ? undefined : state;
}

/** Switching the session model ends a session bypass; a prompt one doesn't care. */
export function onModelChange(state: BypassState | undefined): BypassState | undefined {
  return state?.scope === "session" ? undefined : state;
}

export const LEVEL_HELP: Record<BypassLevel, string> = {
  routine: "rule/effect asks and checks run without a card or a model check; your ask rules, the floor and protected files still ask",
  asks: "your ask rules run too; the floor and protected files still ask",
  all: "everything that would ask or check runs; never rules still block, protection and RUN still hold",
};

/** The floor, decided from the effect too: under the trusting dials `decide` hands reviewable floor
 *  calls to the checker as "check" without setting personOnly on the decision — a bypass still may not cover them. */
const isFloor = (x: { personOnly?: boolean; effect?: EffectFacts }): boolean =>
  !!x.personOnly || (!!x.effect && personOnly(x.effect));

const coversStep = (level: BypassLevel, s: StepDecision): boolean => {
  if (s.mode !== "ask" && s.mode !== "check") return true;
  if (isFloor(s) || s.rule?.mode === "never") return false;
  if (s.rule?.mode === "ask" && level === "routine") return false;
  return true;
};

/**
 * Does the level let this decision run? Only calls that would ask or check are in play — allows
 * need nothing, and a never (mode, or any step, or a never rule it named) is never covered. Under
 * `routine` and `asks` the floor and sensitive files stay out; `routine` also keeps explicit ask
 * rules asking. A compound line runs only when every asking or checking step is covered.
 */
export function bypassCovers(level: BypassLevel, d: Decision, sensitive: boolean): boolean {
  if (d.mode !== "ask" && d.mode !== "check") return false;
  if (d.nevers?.length || (d.steps ?? []).some((s) => s.mode === "never")) return false;
  if (level === "all") return true;
  if (sensitive || isFloor(d)) return false;
  if (d.rule?.mode === "ask" && level === "routine") return false;
  return (d.steps ?? []).every((s) => coversStep(level, s));
}
