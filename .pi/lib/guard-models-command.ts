/**
 * The text behind `/guard models` and the warnings around the dial: show the per-user reviewer settings, check a change
 * against the rules (a reviewer may not be the session's own model; riskier settings need an explicit word), and say what
 * to do next. It decides and words things; guard.ts saves the file and writes the audit line.
 */
import { endpointCount, endpointOf, pickChecker, riskOf, WHEEL, type Confirm, type ModelRef, type ModelSettings, type Risk } from "./guard-models.ts";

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
  file: string;
  auditFile: string;
};
export type ModelsResult = { text: string; warn?: boolean; next?: ModelSettings; changed?: { what: string; from: string; to: string; level: number } };

const LABELS = ["none", "notice", "caution", "warning", "danger"];
const KEYS = ["modelCheck", "judge", "first", "audit", "explainer"] as const;
const USAGE = "/guard models [modelCheck <off|provider/model> | judge <off|check-rules-only|on> | first <model|judge> | audit <on|off> | explainer <provider/model|off>]";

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
export function reviewerHint(view: ModelsView, dial: string = view.dial): string {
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
    `Choose one with: /guard models modelCheck <provider/model>`,
  ].join("\n");
}

function show(view: ModelsView): ModelsResult {
  const { settings: s } = view;
  const picked = pickChecker(s.modelCheck, view.working, view.find);
  const risk = riskFor(view, s);
  const status = s.modelCheck === "off" ? "off: no model reviews calls" : picked.problem ? `NOT USED: ${picked.problem}` : `${picked.independence === "different-endpoint" ? "on another address" : "on the same server as this session"} (${endpointOf(picked.checker!)})`;
  const lines = [
    `guard models · per user, in ${view.file}`,
    `  modelCheck: ${s.modelCheck} · ${status}`,
    `  judge: ${s.judge}${view.judgeConnected ? "" : " (none connected: /guard judge setup)"} · first asked: ${s.first} · every checker must allow; the stricter answer wins`,
    `  audit: ${s.audit ? `on, in ${view.auditFile}` : "off"} · explainer: ${s.explainer ?? "this session's model"}`,
    `  this session runs ${view.working ? `${view.working.provider}/${view.working.id} (${endpointOf(view.working)})` : "no known model"} on dial ${view.dial}; ${endpointCount(view.available)} model address(es) connected`,
    risk.level ? `  ${describeRisk(risk)}` : "",
    reviewerHint(view),
    `Change one: ${USAGE}`,
  ];
  return { text: lines.filter(Boolean).join("\n"), warn: risk.level >= 3 };
}

/** Run `/guard models <words>`. */
export function modelsCommand(words: string[], view: ModelsView): ModelsResult {
  const [key, value, word] = words;
  if (!key) return show(view);
  if (!(KEYS as readonly string[]).includes(key)) return { text: `guard: "${key}" isn't a model setting.\n${USAGE}`, warn: true };
  if (value === undefined) {
    if (key === "modelCheck") return { text: `${reviewerHint({ ...view, dial: "trust-the-model" }) || "A reviewer model is set."}\n(Showing options for the trust-the-model dial.)` };
    return { text: `guard: ${key} needs a value.\n${USAGE}`, warn: true };
  }
  const next: ModelSettings = { ...view.settings };
  const from = String(view.settings[key as keyof ModelSettings] ?? "unset");
  if (key === "modelCheck") {
    if (value !== "off") {
      const picked = pickChecker(value, view.working, view.find);
      if (picked.problem) return { text: `guard: refused. ${picked.problem}.`, warn: true };
    }
    next.modelCheck = value;
  } else if (key === "judge") {
    if (value !== "off" && value !== "check-rules-only" && value !== "on") return { text: `guard: judge should be off, check-rules-only or on.`, warn: true };
    next.judge = value;
  } else if (key === "first") {
    if (value !== "model" && value !== "judge") return { text: `guard: first should be "model" or "judge".`, warn: true };
    next.first = value;
  } else if (key === "audit") {
    if (value !== "on" && value !== "off") return { text: `guard: audit should be on or off.`, warn: true };
    next.audit = value === "on";
  } else if (value === "off") delete next.explainer;
  else if (/^[^/\s]+\/\S+$/.test(value)) next.explainer = value;
  else return { text: `guard: explainer should look like provider/model, or off.`, warn: true };

  const before = riskFor(view, view.settings);
  const after = riskFor(view, next);
  const needed = confirmNeeded(before, after);
  if (!accepted(needed, word)) {
    const say = needed === "RUN" ? "RUN" : "yes";
    return { text: `guard: not changed yet. This is ${describeRisk(after)}\nTo accept it, repeat with ${say}: /guard models ${key} ${value} ${say}`, warn: true };
  }
  const to = key === "audit" ? String(next.audit ? "on" : "off") : String(next[key as keyof ModelSettings] ?? "unset");
  const lines = [`guard: ${key} is now ${to} (saved in ${view.file}).`, describeRisk(after)];
  return { text: lines.filter(Boolean).join("\n"), warn: after.level >= 3, next, changed: { what: key, from, to, level: after.level } };
}
