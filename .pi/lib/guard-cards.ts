/**
 * The cards behind /guard's output: its status, the dial, a test of one call, the judge, the audit log, and short notices.
 *
 * Each builder takes plain data and returns a card (see question-card.ts). Colour is never the only signal: every badge
 * is a word (ALLOW, ASK, NEVER, RUN, ON, OFF) with its own glyph. guard.ts gathers the data and shows the card.
 */
import type { BlockedCard } from "./blocked-card.ts";
import type { BadgeTone, CardRow, CardSection } from "./question-card.ts";

export type Mode = "allow" | "ask" | "never" | "check";
const MODE_TONE: Record<string, BadgeTone> = { allow: "good", ask: "warn", never: "bad", check: "info", run: "warn" };
/** A badge for a mode (or any word that is one): ALLOW green, ASK amber, NEVER red, CHECK accent. */
export const modeBadge = (mode: string): Pick<CardRow, "badge" | "tone"> => ({ badge: mode.toUpperCase(), tone: MODE_TONE[mode.toLowerCase()] ?? "muted" });

/** How risky each dial is, for its badge. */
const DIAL_TONE: Record<string, BadgeTone> = {
  "ask-before-everything": "good", "ask-before-changes": "good", "ask-before-anything-leaves": "info", "trust-the-model": "warn", "dave-take-the-wheel": "bad",
};

export interface RuleLine { n: number; mode: Mode; kind: string; targets: string; why: string }
export interface StatusView {
  on: boolean;
  source: string;
  dial: string;
  dialHelp: string;
  dialThisSessionOnly: boolean;
  rules: RuleLine[];
  /** "When no rule matches" settings: [what, value]. A value that is not a mode (for example "the dial decides") shows as DIAL. */
  settings: [string, string][];
  builtin: { secret: string[]; readonly: string[]; guard: string[]; sensitive: string[] };
  judge?: { model: string; url: string; withKey: boolean; from: string; allowAt: number; ifUnavailable: string; maxVerdict: string };
  models: { modelCheck: string; judge: string; first: string; audit: boolean };
  sessionAllowed: string[];
  sessionPatterns: string[];
  /** A template upgrade is waiting for the user policy. */
  upgrade?: boolean;
  /** A bypass is on, rendered as "bypass: asks · this prompt". */
  bypass?: string;
  problems: string[];
}

const onOff = (on: boolean): Pick<CardRow, "badge" | "tone"> => (on ? { badge: "ON", tone: "good" } : { badge: "OFF", tone: "muted" });

/** `${slash}`: everything the guard is doing, grouped and badged. */
export function statusCard(v: StatusView, slash = "/guard"): BlockedCard {
  const settingRows: CardRow[] = v.settings.map(([what, value]) => (["allow", "ask", "never", "check"].includes(value) ? { ...modeBadge(value), text: what } : { badge: "DIAL", tone: "muted" as const, text: what, sub: value }));
  const sections: CardSection[] = [];
  if (v.problems.length) sections.push({ heading: "Fix these", rows: v.problems.map((p) => ({ badge: "FIX", tone: "warn", text: p })) });
  if (v.upgrade) sections.push({ heading: "Policy", rows: [{ badge: "NEW", tone: "warn", text: "a template upgrade is waiting", sub: `${slash} policy update` }] });
  if (v.bypass) sections.push({ heading: "Bypass", rows: [{ badge: "ON", tone: "warn", text: v.bypass, sub: "asks run without a card; never rules, protection and RUN still hold" }] });
  sections.push({ heading: "Dial", rows: [{ badge: "DIAL", tone: DIAL_TONE[v.dial] ?? "info", text: v.dial, sub: `${v.dialHelp}${v.dialThisSessionOnly ? " (this session only)" : ""}` }] });
  sections.push({
    heading: `Your rules (${v.rules.length}) · first match wins, a never always wins`,
    rows: v.rules.length ? v.rules.map((r) => ({ ...modeBadge(r.mode), label: String(r.n).padStart(2), text: `${r.kind}: ${r.targets}`, sub: r.why })) : [{ text: "No rules. The dial decides everything." }],
  });
  sections.push({ heading: "When no rule matches", rows: settingRows });
  sections.push({
    heading: "Always on (built in; guard.jsonc can't change these)",
    rows: [
      { badge: "NEVER", tone: "bad", text: "never read or changed", sub: v.builtin.secret.join(", ") },
      { badge: "READ", tone: "bad", text: "read-only code: writes always blocked", sub: v.builtin.readonly.join(", ") },
      { badge: "RUN", tone: "warn", text: "changes need you to type RUN", sub: v.builtin.guard.join(", ") },
      { badge: "ASK", tone: "warn", text: "changes always ask", sub: v.builtin.sensitive.join(", ") },
    ],
  });
  const j = v.judge;
  sections.push({
    heading: "Models that look at calls",
    rows: [
      j
        ? { ...onOff(true), label: "judge", text: `${j.model} at ${j.url}${j.withKey ? " (with key)" : ""}`, sub: `allow only at ${Math.round(j.allowAt * 100)}%+ · if unreachable: ${j.ifUnavailable} · strictest verdict: ${j.maxVerdict} · from ${j.from}` }
        : { ...onOff(false), label: "judge", text: "not connected", sub: `${slash} judge setup connects one` },
      v.models.modelCheck === "off"
        ? { ...onOff(false), label: "reviewer", text: "no reviewer model", sub: `${slash} models modelCheck <provider/model> chooses one` }
        : { ...onOff(true), label: "reviewer", text: v.models.modelCheck },
      { badge: "SET", tone: "muted", label: "settings", text: `judge ${v.models.judge} · first asked: ${v.models.first} · audit ${v.models.audit ? "on" : "off"}`, sub: `per user: ${slash} models` },
    ],
  });
  const session: CardRow[] = [
    ...v.sessionAllowed.map((text) => ({ badge: "ALLOW", tone: "good" as const, text, sub: "allowed for this session" })),
    ...v.sessionPatterns.map((text) => ({ badge: "RULE", tone: "info" as const, text, sub: "session pattern" })),
  ];
  if (session.length) sections.push({ heading: "This session only", rows: session });
  return {
    title: `guard · ${v.on ? "ON" : "OFF"}`,
    tone: !v.on ? "danger" : v.problems.length ? "ask" : "info",
    lead: v.on ? `Rules from ${v.source}` : `Paused for this session: only the last look for catastrophic commands applies. ${slash} on turns the rules back on.`,
    sections,
    note: `Try: ${slash} test git push · ${slash} dial · ${slash} models · ${slash} judge · ${slash} audit`,
  };
}

/** `${slash} dial` with no setting: the choices, the current one marked. */
export function dialCard(current: string, dials: { name: string; help: string }[], thisSessionOnly: boolean, slash = "/guard"): BlockedCard {
  return {
    title: "guard · dial", tone: "info",
    lead: `The dial decides what no rule covers. It's on ${current}${thisSessionOnly ? " (this session only)" : ""}.`,
    sections: [{ heading: "Settings", rows: dials.map((d) => ({ badge: d.name === current ? "NOW" : undefined, tone: DIAL_TONE[d.name] ?? "info", text: d.name, sub: d.help })) }],
    note: `Change it: ${slash} dial <setting> [save]. A looser dial asks for a typed yes, or RUN for the riskiest.`,
  };
}

export interface TestView {
  label: string;
  /** What the guard would do. "run" means: only if the user types RUN. */
  verdict: Mode | "run";
  why: string;
  source: string;
  /** The effect class the call landed in, and the facts behind it (guard-effects.ts). */
  effect?: { name: string; facts: string[] };
  steps?: { mode: Mode; text: string; verdict: string }[];
  lastLook?: string;
  off: boolean;
}

/** `${slash} test <command>`: what would happen to one call, and which rule decided. */
export function testCard(v: TestView, slash = "/guard"): BlockedCard {
  const sections: CardSection[] = [{ heading: "Decision", rows: [{ ...modeBadge(v.verdict), text: v.why, sub: `decided by ${v.source}` }] }];
  if (v.effect) sections.push({ heading: "Its effect", rows: [{ badge: v.effect.name.toUpperCase().slice(0, 10), tone: "info", text: v.effect.name, sub: v.effect.facts.join(" · ") }] });
  if (v.steps?.length) sections.push({ heading: "Step by step (the strictest step decides)", rows: v.steps.map((s) => ({ ...modeBadge(s.mode), text: s.text, sub: s.verdict })) });
  if (v.lastLook && v.verdict !== "never") sections.push({ heading: "Then the last look", rows: [{ badge: "RUN", tone: "warn", text: `it could ${v.lastLook}`, sub: "it runs only if you type RUN" }] });
  return {
    title: "guard · test", tone: v.verdict === "never" ? "never" : v.verdict === "allow" ? "info" : v.verdict === "run" ? "danger" : "ask",
    lead: "What the guard would do with this call:", blocks: [{ label: "call", text: v.label }], sections,
    note: v.off ? `The guard is OFF, so only the last look applies right now. ${slash} on turns the rules back on.` : undefined,
  };
}

/** `${slash} audit`: the last decisions and setting changes. */
export function auditCard(file: string, rows: { when: string; event: string; badge?: string; text: string; sub: string }[]): BlockedCard {
  return {
    title: "guard · audit", tone: "info", lead: `The last ${rows.length} entries of ${file}`,
    sections: [{ heading: "Newest last", rows: rows.map((r) => ({ ...(r.event === "setting" ? { badge: "SET", tone: "info" as const } : modeBadge(r.badge ?? "ask")), label: r.when, text: r.text, sub: r.sub })) }],
  };
}

/** A short result with an optional list of facts. `tone` colours the frame: ask for a caution, never for a refusal. */
export function noticeCard(title: string, lead: string, tone: BlockedCard["tone"] = "info", rows: CardRow[] = [], note?: string): BlockedCard {
  return { title, tone, lead, sections: rows.length ? [{ heading: "Details", rows }] : undefined, note };
}

/** `${slash} judge`: the connection and a live check. */
export function judgeCard(v: { connected: boolean; model?: string; url?: string; withKey?: boolean; from?: string; answered?: string; failed?: boolean; settings?: string }, slash = "/guard"): BlockedCard {
  if (!v.connected) {
    return noticeCard("guard · judge", "No judge is connected.", "info", [{ ...onOff(false), text: "Commands no rule matches go to the dial" }], `${slash} judge setup connects a decision model: an Ollama address, an optional key, and a model.`);
  }
  return {
    title: "guard · judge", tone: v.failed ? "ask" : "info", lead: `${v.model} at ${v.url}${v.withKey ? " (with key)" : ""}`,
    sections: [{ heading: "Live check", rows: [{ badge: v.failed ? "FAIL" : "OK", tone: v.failed ? "bad" : "good", text: v.answered ?? "", sub: v.settings }] }, ...(v.from ? [{ heading: "Saved in", rows: [{ text: v.from }] }] : [])],
    note: `${slash} judge setup changes it · ${slash} judge off disconnects it`,
  };
}
