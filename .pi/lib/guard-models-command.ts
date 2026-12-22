/**
 * The text behind `/guard models` and the warnings around the dial: show the per-user reviewer settings, check a change
 * against the rules (a reviewer may not be the session's own model; riskier settings need an explicit word), and say what
 * to do next. It decides and words things; guard.ts saves the file and writes the audit line.
 */
import { trustsReads } from "./guard-model-trust.ts";
import type { BlockedCard } from "./blocked-card.ts";
import type { CardRow } from "./question-card.ts";
import { endpointCount, endpointOf, pickChecker, riskOf, WHEEL, type Confirm, type ModelRef, type ModelSettings, type Risk } from "./guard-models.ts";
import { destination } from "./net-scope.ts";

export type ModelsView = {
  settings: ModelSettings;
  /** The dial in force for this session. */
  dial: string;
  /** The model this session is using. */
  working?: ModelRef;
  find: (provider: string, id: string) => ModelRef | undefined;
  /** Every model pi has working credentials for. */
  available: ModelRef[];
  judgeConnected: boolean;
  judgeUrl?: string;
  file: string;
  auditFile: string;
};
export type ModelsResult = { card: BlockedCard; next?: ModelSettings; changed?: { what: string; from: string; to: string; level: number } };

const LABELS = ["none", "notice", "caution", "warning", "danger"];
const KEYS = ["modelCheck", "judge", "first", "audit", "explainer"] as const;
const usage = (slash: string) => `${slash} models [trust | modelCheck <off|provider/model> | judge <off|check-rules-only|on> | first <model|judge> | audit <on|off> | explainer <provider/model|off>]`;

/** The risk of a set of settings under a dial, with why no reviewer model can be used when there isn't one. */
export function riskFor(view: ModelsView, settings: ModelSettings, dial: string = view.dial): Risk & { problem?: string } {
  const picked = pickChecker(settings.modelCheck, view.working, view.find);
  return { ...riskOf({ dial, independence: picked.independence, judgeActive: view.judgeConnected && settings.judge !== "off" }), problem: picked.problem };
}

/** What has to be typed to accept `after`, given where the user already is. Nothing when it is no riskier than before. */
export const confirmNeeded = (before: Risk, after: Risk): Confirm => (after.level > before.level ? after.confirm : "none");

/** Did the word the user typed meet what's needed? RUN covers a request for yes. */
export const accepted = (needed: Confirm, word: string | undefined): boolean =>
  needed === "none" || needed === "enter" || (needed === "yes" && (word === "yes" || word === "RUN")) || (needed === "RUN" && word === "RUN");

export const describeRisk = (risk: Risk): string => (risk.level ? `level ${risk.level} (${LABELS[risk.level]}): ${risk.notes.join(" ")}` : "");

/** Models on another address than the session's, then other models on its own server, for the user to pick from. */
function candidates(view: ModelsView): { other: string[]; sameServer: string[] } {
  const mine = view.working ? endpointOf(view.working) : "";
  const name = (m: ModelRef) => `${m.provider}/${m.id}`;
  const rest = view.available.filter((m) => !(view.working && name(m) === name(view.working)));
  return { other: rest.filter((m) => endpointOf(m) !== mine).map(name).slice(0, 6), sameServer: rest.filter((m) => endpointOf(m) === mine).map(name).slice(0, 6) };
}

/** Said when the dial would use a reviewer model and none is set, or none can be. Empty when nothing needs saying. */
export function reviewerHint(view: ModelsView, dial: string = view.dial, slash = "/guard"): string {
  if (dial !== "trust-the-model" && dial !== WHEEL) return "";
  const { settings } = view;
  const picked = pickChecker(settings.modelCheck, view.working, view.find);
  if (settings.modelCheck !== "off" && !picked.problem) return "";
  const lead = settings.modelCheck === "off" ? "No reviewer model is set, so calls this dial would hand to a model still ask you." : `${picked.problem}.`;
  const { other, sameServer } = candidates(view);
  const only = endpointCount(view.available) <= 1;
  return [
    lead,
    only
      ? `Only one model address is connected${view.working ? ` (${endpointOf(view.working)})` : ""}, so a reviewer would run on the same server as this session. That often works badly: one server can't serve two sessions well.${sameServer.length ? ` You can still choose another model on it (${sameServer.join(", ")}), with a warning.` : ""}`
      : `Models on another address you could use: ${other.join(", ")}.`,
    `Choose one with: ${slash} models modelCheck <provider/model>`,
  ].join("\n");
}

const toneOf = (level: number): BlockedCard["tone"] => (level >= 3 ? "danger" : level >= 1 ? "ask" : "info");
const note = (title: string, lead: string, tone: BlockedCard["tone"], rows: CardRow[] = [], foot?: string): BlockedCard =>
  ({ title, tone, lead, sections: rows.length ? [{ heading: "Details", rows }] : undefined, note: foot });
/** The words of a risk, as rows: its level and what each part of it gives away. */
const riskRows = (risk: Risk): CardRow[] => (risk.level ? [{ badge: `LEVEL ${risk.level}`, tone: risk.level >= 3 ? "bad" : "warn", text: LABELS[risk.level], sub: risk.notes.join(" ") }] : []);

function show(view: ModelsView, slash: string): ModelsResult {
  const { settings: s } = view;
  const picked = pickChecker(s.modelCheck, view.working, view.find);
  const risk = riskFor(view, s);
  const hint = reviewerHint(view, view.dial, slash);
  const reviewer: CardRow = s.modelCheck === "off"
    ? { badge: "OFF", tone: "muted", text: "no model reviews calls", sub: `${slash} models modelCheck <provider/model> chooses one` }
    : picked.problem
      ? { badge: "NOT USED", tone: "bad", text: s.modelCheck, sub: picked.problem }
      : { badge: "ON", tone: "good", text: `${s.modelCheck} → ${destination(picked.checker!.baseUrl)}`, sub: picked.independence === "different-endpoint" ? "on another address" : "on the same server as this session" };
  const card: BlockedCard = {
    title: "guard · models", tone: toneOf(risk.level),
    lead: `Which models look at your calls. Per user, in ${view.file}. Every checker that is on must allow; the stricter answer wins.`,
    sections: [
      { heading: "Read trust", rows: [{ badge: trustsReads(s.modelTrust, view.working) ? "ON" : "OFF", tone: "info", text: `Active model · ${slash} models trust to edit`, sub: "Per user across projects. Writes and protected files keep their rules." }] },
      { heading: "Reviewer model (trust-the-model and dave-take-the-wheel dials only)", rows: [reviewer, ...(hint ? [{ badge: "NOTE", tone: "info" as const, text: hint }] : [])] },
      { heading: "Judge and order", rows: [
        view.judgeConnected && s.judge !== "off"
          ? { badge: "ON", tone: "good", label: "judge", text: `${s.judge} → ${destination(view.judgeUrl)}`, sub: "off · check-rules-only (where a rule says check) · on (legacy alias for check-rules-only)" }
          : { badge: "OFF", tone: "muted", label: "judge", text: view.judgeConnected ? "off" : `${s.judge}, but none is connected`, sub: view.judgeConnected ? `${slash} models judge check-rules-only turns it back on` : `${slash} judge setup connects one` },
        { badge: "SET", tone: "muted", label: "first", text: `${s.first} is asked first`, sub: "the second is skipped once the first refuses" },
        { badge: s.audit ? "ON" : "OFF", tone: s.audit ? "good" : "muted", label: "audit", text: s.audit ? `on, in ${view.auditFile}` : "off", sub: `${slash} audit shows the last entries` },
        { badge: "SET", tone: "muted", label: "explainer", text: `${s.explainer ?? "this session's model"} → ${destination((s.explainer ? view.find(s.explainer.split("/")[0] ?? "", s.explainer.split("/").slice(1).join("/")) : view.working)?.baseUrl)}`, sub: "the Explain button" },
      ] },
      { heading: "This session", rows: [{ badge: "NOW", tone: "info", text: view.working ? `${view.working.provider}/${view.working.id} (${endpointOf(view.working)})` : "no known model", sub: `dial ${view.dial} · ${endpointCount(view.available)} model address(es) connected` }, ...riskRows(risk)] },
    ],
    note: `Change one: ${usage(slash)}`,
  };
  return { card };
}

/** Handle Guard model settings and render the result. */
export function modelsCommand(words: string[], view: ModelsView, slash = "/guard"): ModelsResult {
  const [key, value, word] = words;
  const refuse = (lead: string, rows: CardRow[] = [], foot?: string): ModelsResult => ({ card: note("guard · models", lead, "ask", rows, foot) });
  if (!key) return show(view, slash);
  if (!(KEYS as readonly string[]).includes(key)) return refuse(`"${key}" isn't a model setting.`, [], usage(slash));
  if (value === undefined) {
    if (key === "modelCheck") return { card: note("guard · models", "Choosing a reviewer model.", "info", [{ badge: "NOTE", tone: "info", text: reviewerHint(view, "trust-the-model", slash) || "A reviewer model is set." }], "Showing options for the trust-the-model dial.") };
    return refuse(`${key} needs a value.`, [], usage(slash));
  }
  const next: ModelSettings = { ...view.settings };
  const from = String(view.settings[key as keyof ModelSettings] ?? "unset");
  if (key === "modelCheck") {
    if (value !== "off") {
      const picked = pickChecker(value, view.working, view.find);
      if (picked.problem) return { card: note("guard · models", "Refused.", "never", [{ badge: "NEVER", tone: "bad", text: picked.problem }]) };
    }
    next.modelCheck = value;
  } else if (key === "judge") {
    if (value !== "off" && value !== "check-rules-only" && value !== "on") return refuse("judge should be off, check-rules-only or on.");
    next.judge = value;
  } else if (key === "first") {
    if (value !== "model" && value !== "judge") return refuse(`first should be "model" or "judge".`);
    next.first = value;
  } else if (key === "audit") {
    if (value !== "on" && value !== "off") return refuse("audit should be on or off.");
    next.audit = value === "on";
  } else if (value === "off") delete next.explainer;
  else if (/^[^/\s]+\/\S+$/.test(value)) next.explainer = value;
  else return refuse("explainer should look like provider/model, or off.");

  const before = riskFor(view, view.settings);
  const after = riskFor(view, next);
  const needed = confirmNeeded(before, after);
  if (!accepted(needed, word)) {
    const say = needed === "RUN" ? "RUN" : "yes";
    return { card: note("guard · models", "Not changed yet: this makes the setup riskier.", toneOf(after.level), riskRows(after), `To accept it, repeat with ${say}: ${slash} models ${key} ${value} ${say}`) };
  }
  const to = key === "audit" ? String(next.audit ? "on" : "off") : String(next[key as keyof ModelSettings] ?? "unset");
  return { card: note("guard · models", `${key} is now ${to}.`, toneOf(after.level), [...riskRows(after), { badge: "SAVED", tone: "good", text: view.file }]), next, changed: { what: key, from, to, level: after.level } };
}
