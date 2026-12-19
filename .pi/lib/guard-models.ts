/**
 * The guard's model settings: which model may review a call, whether the judge is used, who goes first.
 *
 * They are per user, in ~/.pi/agent/guard-models.json, never in a project's guard.jsonc: a cloned repo must not be
 * able to point the guard at a model or turn a reviewer on. This file holds only decisions and pure rules;
 * guard.ts does the asking.
 */
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseGrants, type ReadGrant } from "./guard-model-trust.ts";

export type Mode = "allow" | "ask" | "never";
/** off: never. check-rules-only: only where a rule says "check". on: legacy alias for check-rules-only. */
export type JudgeUse = "off" | "check-rules-only" | "on";
export type Checker = "model" | "judge";
export type ModelSettings = {
  /** "off", or "provider/model": the model that reviews calls under trust-the-model and dave-take-the-wheel. */
  modelCheck: string;
  modelTrust?: ReadGrant[];
  judge: JudgeUse;
  /** Which checker is asked first; the second is skipped once the first refuses. */
  first: Checker;
  /** Write every model and judge decision to the audit log. */
  audit: boolean;
  /** "provider/model" for the Explain button; unset means the session's own model. */
  explainer?: string;
};

export const MODEL_DEFAULTS: ModelSettings = { modelCheck: "off", judge: "check-rules-only", first: "model", audit: true };
const PROVIDER_MODEL = /^[^/\s]+\/\S+$/;

/** Read the settings text. A mistake never loosens anything: each bad value falls back to the safer default. */
export function parseModelSettings(text: string | undefined): { settings: ModelSettings; problems: string[] } {
  const problems: string[] = [];
  const settings: ModelSettings = { ...MODEL_DEFAULTS };
  if (text === undefined) return { settings, problems };
  let raw: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    raw = parsed as Record<string, unknown>;
  } catch (error) {
    return { settings, problems: [`guard-models.json has a mistake (${(error as Error).message}); using the defaults (no reviewer model)`] };
  }
  if (raw.modelTrust !== undefined) {
    const grants = parseGrants(raw.modelTrust);
    if (grants) settings.modelTrust = grants;
    else problems.push("Invalid or duplicate modelTrust entries. All trusted reads are disabled.");
  }
  if (raw.modelCheck !== undefined) {
    const v = String(raw.modelCheck).trim();
    if (v === "off" || PROVIDER_MODEL.test(v)) settings.modelCheck = v;
    else problems.push(`modelCheck: "${v}" should be "off" or "provider/model"; using "off"`);
  }
  if (raw.judge !== undefined) {
    if (raw.judge === "off" || raw.judge === "check-rules-only" || raw.judge === "on") settings.judge = raw.judge;
    else problems.push(`judge: "${String(raw.judge)}" should be off, check-rules-only or on; using "check-rules-only"`);
  }
  if (raw.first !== undefined) {
    if (raw.first === "model" || raw.first === "judge") settings.first = raw.first;
    else problems.push(`first: "${String(raw.first)}" should be "model" or "judge"; using "model"`);
  }
  if (raw.audit !== undefined) settings.audit = raw.audit !== false;
  if (raw.explainer !== undefined) {
    const e = String(raw.explainer).trim();
    if (PROVIDER_MODEL.test(e)) settings.explainer = e;
    else problems.push(`explainer: "${e}" should look like "provider/model"; using the session's model`);
  }
  return { settings, problems };
}

export function readModelSettings(file: string): { settings: ModelSettings; problems: string[] } {
  let text: string | undefined;
  try { text = readFileSync(file, "utf8"); } catch { text = undefined; }
  return parseModelSettings(text);
}

export function saveModelSettings(file: string, settings: ModelSettings): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const body: Record<string, unknown> = { modelCheck: settings.modelCheck, judge: settings.judge, first: settings.first, audit: settings.audit };
  if (settings.modelTrust) body.modelTrust = settings.modelTrust;
  if (settings.explainer) body.explainer = settings.explainer;
  writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  if (process.platform !== "win32") chmodSync(file, 0o600);
}

// ---------- which model is which ----------
export type ModelRef = { provider: string; id: string; baseUrl?: string };
/** localhost, 127.0.0.1 and ::1 are one machine whatever the name used. */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"]);

/** Where a model is served from: its address, or its provider's name when it has none (a hosted API). */
export function endpointOf(model: ModelRef): string {
  const raw = (model.baseUrl ?? "").trim();
  if (!raw) return `provider:${model.provider.toLowerCase()}`;
  try {
    const url = new URL(raw);
    const host = LOCAL_HOSTS.has(url.hostname.toLowerCase()) ? "localhost" : url.hostname.toLowerCase();
    return `${url.protocol}//${host}:${url.port || (url.protocol === "https:" ? "443" : "80")}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return raw.toLowerCase().replace(/\/+$/, "");
  }
}

export function endpointCount(models: ModelRef[]): number {
  return new Set(models.map(endpointOf)).size;
}

/** same-model: the working model itself, from the same address. same-endpoint: another model on the same server. */
export type Independence = "different-endpoint" | "same-endpoint" | "same-model";
export function independence(working: ModelRef, checker: ModelRef): Independence {
  if (endpointOf(working) !== endpointOf(checker)) return "different-endpoint";
  return working.id === checker.id ? "same-model" : "same-endpoint";
}

/**
 * Pick the reviewer model for a session. A model that is the session's own, from the same address, is refused:
 * it would approve its own actions, and one server can't serve two sessions well.
 */
export function pickChecker<T extends ModelRef>(configured: string, working: ModelRef | undefined, find: (provider: string, id: string) => T | undefined):
  { checker?: T; independence?: Independence; problem?: string } {
  if (configured === "off") return {};
  const [provider = "", ...rest] = configured.split("/");
  const checker = find(provider, rest.join("/"));
  if (!checker) return { problem: `modelCheck "${configured}" isn't one of pi's models (see /model), so no model reviews calls` };
  if (!working) return { problem: "there is no current model to compare the reviewer with, so no model reviews calls" };
  const how = independence(working, checker);
  if (how === "same-model") return { problem: `modelCheck "${configured}" is the model this session is using, at the same address; a model may not approve its own work, so no model reviews calls` };
  return { checker, independence: how };
}

// ---------- how risky the chosen settings are ----------
/** What the user has to do to accept a setting: nothing, press Enter, type "yes", or type RUN. */
export type Confirm = "none" | "enter" | "yes" | "RUN";
export type Risk = { level: 0 | 1 | 2 | 3 | 4; confirm: Confirm; notes: string[] };
export const WHEEL = "dave-take-the-wheel";

/**
 * Add up what a combination gives away: a reviewer on another address is level 1, on the same server level 2; the model
 * being the only gate (no judge) adds one; the wheel dial adds one. The wheel alone is at least level 2.
 */
export function riskOf(o: { dial: string; independence?: Independence; judgeActive: boolean }): Risk {
  // Under the other dials no reviewer model is asked, so choosing one gives nothing away yet.
  if (o.dial !== "trust-the-model" && o.dial !== WHEEL) {
    return { level: 0, confirm: "none", notes: o.independence ? [`A reviewer model is set but not used while the dial is ${o.dial}; it applies under trust-the-model and dave-take-the-wheel.`] : [] };
  }
  const notes: string[] = [];
  let level = 0;
  if (o.independence === "different-endpoint") { level += 1; notes.push("A model on another address reviews calls, and can be wrong or misled by text DAVE has read."); }
  if (o.independence === "same-endpoint") { level += 2; notes.push("The reviewer is another model on the same server as this session. The server may have to swap models or serve two requests at once, which is slow, and it may fail."); }
  if (o.independence && !o.judgeActive) { level += 1; notes.push("The judge is not part of the check, so one model is the only gate for these calls."); }
  if (o.dial === WHEEL) {
    level += 1;
    notes.push("Unmatched commands may run automatically. Explicit asks and prohibitions still apply.");
    level = Math.max(level, 2);
  }
  const capped = Math.min(level, 4) as Risk["level"];
  return { level: capped, confirm: capped === 0 ? "none" : capped === 1 ? "enter" : capped < 4 ? "yes" : "RUN", notes };
}

// ---------- who is asked, and how the answers combine ----------
/** Which checkers look at a call, in the order they are asked. */
export function checkersFor(o: { settings: ModelSettings; dial: string; viaCheckRule: boolean; modelUsable: boolean; judgeConnected: boolean }): Checker[] {
  if (!o.viaCheckRule) return [];
  const model = o.modelUsable && (o.dial === "trust-the-model" || o.dial === WHEEL);
  const judge = o.judgeConnected && o.settings.judge !== "off";
  const all: Checker[] = [...(model ? ["model" as const] : []), ...(judge ? ["judge" as const] : [])];
  return o.settings.first === "judge" ? all.reverse() : all;
}

const RANK: Record<Mode, number> = { allow: 0, ask: 1, never: 2 };
/** Every checker must allow; the stricter answer wins; a checker that couldn't answer counts as ask; nobody answering is ask. */
export function combine(answers: (Mode | "error")[]): Mode {
  if (!answers.length) return "ask";
  return answers.map((a): Mode => (a === "error" ? "ask" : a)).reduce((worst, a) => (RANK[a] > RANK[worst] ? a : worst), "allow" as Mode);
}
