// Policy upgrades: a three-way merge between the template a user's guard.jsonc came from (base),
// the user's file (mine) and the shipped template (next). planUpgrade decides per rule and per
// top-level setting; applyUpgrade writes the result on top of the new template's text, so its
// comments stay current and the user's own rules travel in a marked block.

import { list, parseJsonc, type Mode } from "./guard-config.ts";
import { arrayElementSource } from "./jsonc-source.ts";

export type PolicyDoc = { text: string; settings: Record<string, unknown>; rules: RuleSrc[] };
export type RuleSrc = { key: string; mode: Mode; why: string; source: string /* arrayElementSource text plus its own comment lines */; raw: Record<string, unknown> };

/** Parse a policy file: settings = every top-level key except "rules" and "$schema". */
export function readPolicy(text: string): PolicyDoc {
  let raw: Record<string, unknown> = {};
  try { raw = (parseJsonc(text) ?? {}) as Record<string, unknown>; } catch { /* an unparsable file has no rules or settings to merge */ }
  const settings: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) if (k !== "rules" && k !== "$schema") settings[k] = v;
  const rules: RuleSrc[] = (Array.isArray(raw.rules) ? raw.rules : []).map((r, i) => {
    const element = arrayElementSource(text, "rules", i);
    return {
      key: ruleKey(r as Record<string, unknown>),
      mode: String((r as Record<string, unknown>)?.mode ?? "") as Mode,
      why: String((r as Record<string, unknown>)?.why ?? ""),
      source: element ? withComments(text, element) : JSON.stringify(r),
      raw: (r ?? {}) as Record<string, unknown>,
    };
  });
  return { text, settings, rules };
}

/** element.text plus the comment lines directly above it — a rule's own notes travel with it. */
function withComments(text: string, element: { text: string; line: number }): string {
  const lines = text.split("\n");
  let first = element.line - 2; // 0-based line above the element
  while (first >= 0 && lines[first].trimStart().startsWith("//")) first--;
  return [...lines.slice(first + 1, element.line - 1), element.text].join("\n");
}

/** A rule's identity: only what it matches, not its mode or why. */
export function ruleKey(raw: Record<string, unknown>): string {
  const access = ["write", "read", "any"].includes(String(raw?.access)) ? String(raw.access)
    : raw?.access !== undefined && raw?.mode === "never" ? "any" : "write";
  const pattern = raw?.pattern && typeof raw.pattern === "object" ? JSON.stringify(raw.pattern) : undefined;
  return JSON.stringify({
    c: list(raw?.command)?.slice().sort(),
    f: list(raw?.file)?.slice().sort(),
    t: list(raw?.tool)?.slice().sort(),
    p: pattern,
    a: access,
    e: raw?.exact === true && !!list(raw?.command)?.length,
  });
}

/** A rule or setting key in a few words: "command git add", "dial". */
export function describeKey(area: "rule" | "setting", key: string): string {
  if (area === "setting") return key;
  try {
    const k = JSON.parse(key) as { c?: string[]; f?: string[]; t?: string[]; p?: string };
    return k.c?.length ? `command ${k.c.join(", ")}` : k.f?.length ? `file ${k.f.join(", ")}` : k.t?.length ? `tool ${k.t.join(", ")}` : `pattern ${k.p ?? key}`;
  } catch { return key; }
}

export type Item =
  | { kind: "clean"; area: "rule" | "setting"; key: string; change: "add" | "remove" | "modify"; next?: unknown; base?: unknown }
  | { kind: "conflict"; area: "rule" | "setting"; key: string; mine?: unknown; next?: unknown; base?: unknown; why: string }
  | { kind: "keep"; area: "rule" | "setting"; key: string };

export type Plan = { items: Item[]; baseKnown: boolean };

const equal = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => equal((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
};

/** The command, file and tool words a rule matches — what two rules can overlap on. */
const ruleWords = (raw: Record<string, unknown>): Set<string> =>
  new Set([...(list(raw?.command) ?? []), ...(list(raw?.file) ?? []), ...(list(raw?.tool) ?? [])]);

const overlap = (a: Set<string>, b: Set<string>): string | undefined => [...a].find((w) => b.has(w));

/**
 * The upgrade plan: per rule key and setting key, does the template change apply cleanly, does the
 * user's version stay (keep), or do both sides disagree (conflict)? With no base every difference
 * is a conflict except identical values, user-only rules (keep) and upstream-only rules (adds).
 */
export function planUpgrade(base: PolicyDoc | undefined, mine: PolicyDoc, next: PolicyDoc): Plan {
  const items: Item[] = [];
  const baseRules = new Map((base?.rules ?? []).map((r) => [r.key, r]));
  const mineRules = new Map(mine.rules.map((r) => [r.key, r]));
  const nextRules = new Map(next.rules.map((r) => [r.key, r]));
  const ruleVal = (r: RuleSrc | undefined) => (r ? { mode: r.mode, why: r.why } : undefined);
  // The user's own rules: ones base never had, or that differ from base's version.
  const ownRules = mine.rules.filter((r) => !baseRules.has(r.key) || !equal(ruleVal(baseRules.get(r.key)), ruleVal(r)));

  const keys = new Set([...baseRules.keys(), ...mineRules.keys(), ...nextRules.keys()]);
  for (const key of keys) {
    const b = baseRules.get(key), m = mineRules.get(key), n = nextRules.get(key);
    const [bv, mv, nv] = [ruleVal(b), ruleVal(m), ruleVal(n)];
    if (equal(mv, nv)) continue; // same rule or same absence on both sides
    if (base === undefined) {
      if (!n) { items.push({ kind: "keep", area: "rule", key }); continue; }
      if (!m) {
        const hit = overlap(ruleWords(n.raw), new Set(ownRules.flatMap((r) => [...ruleWords(r.raw)])));
        items.push(hit ? { kind: "conflict", area: "rule", key, next: nv, why: `overlaps your rule for ${JSON.stringify(hit)}` } : { kind: "clean", area: "rule", key, change: "add", next: nv });
        continue;
      }
      items.push({ kind: "conflict", area: "rule", key, mine: mv, next: nv, why: "no base template: both versions are different and neither is known to be older" });
      continue;
    }
    if (equal(bv, mv)) {
      // The user kept the base rule; the template change applies on its own — unless a new rule
      // overlaps one of the user's own rules, which is a conflict.
      const change = !n ? "remove" : !b ? "add" : "modify";
      if (change === "add" && n) {
        const hit = overlap(ruleWords(n.raw), new Set(ownRules.flatMap((r) => [...ruleWords(r.raw)])));
        if (hit) { items.push({ kind: "conflict", area: "rule", key, next: nv, base: bv, why: `overlaps your rule for ${JSON.stringify(hit)}` }); continue; }
      }
      items.push({ kind: "clean", area: "rule", key, change, next: nv, base: bv });
      continue;
    }
    if (equal(bv, nv)) { items.push({ kind: "keep", area: "rule", key }); continue; } // the template kept it; the user's version stays
    const why = !m ? "you removed this rule; the template changed it"
      : !n ? "you changed this rule; the template removed it"
      : !b ? "you and the template both added this match, differently"
      : "you and the template both changed this rule";
    items.push({ kind: "conflict", area: "rule", key, mine: mv, next: nv, base: bv, why });
  }

  const baseSettings = base?.settings ?? {};
  const settingKeys = new Set([...Object.keys(baseSettings), ...Object.keys(mine.settings), ...Object.keys(next.settings)]);
  for (const key of settingKeys) {
    const b = key in baseSettings ? baseSettings[key] : undefined;
    const m = key in mine.settings ? mine.settings[key] : undefined;
    const n = key in next.settings ? next.settings[key] : undefined;
    if (equal(m, n)) continue;
    if (base === undefined) {
      if (n === undefined) { items.push({ kind: "keep", area: "setting", key }); continue; }
      if (m === undefined) { items.push({ kind: "clean", area: "setting", key, change: "add", next: n }); continue; }
      items.push({ kind: "conflict", area: "setting", key, mine: m, next: n, why: "no base template: both versions are different and neither is known to be older" });
      continue;
    }
    if (equal(b, m)) { items.push({ kind: "clean", area: "setting", key, change: n === undefined ? "remove" : b === undefined ? "add" : "modify", next: n, base: b }); continue; }
    if (equal(b, n)) { items.push({ kind: "keep", area: "setting", key }); continue; }
    items.push({ kind: "conflict", area: "setting", key, mine: m, next: n, base: b, why: "you and the template both changed this setting" });
  }
  return { items, baseKnown: base !== undefined };
}

export type Choice = "mine" | "next";

const outcomeOf = (item: Item, choices: ReadonlyMap<string, Choice>): Choice =>
  item.kind === "clean" ? "next" : item.kind === "keep" ? "mine" : choices.get(`${item.area}:${item.key}`) ?? "mine";

/** How strict a mode is; taking a step down loosens the policy. */
const STRENGTH: Record<string, number> = { never: 4, ask: 3, check: 2, allow: 1 };
const strength = (mode: unknown): number => STRENGTH[String(mode)] ?? 0;
/** Dials strict → trusting; moving down the list loosens. */
const DIAL_ORDER: Record<string, number> = { "ask-before-everything": 5, "ask-before-anything-leaves": 4, "ask-before-changes": 3, "trust-the-model": 2, "dave-take-the-wheel": 1 };
/** Settings whose value is a mode — the rest take other shapes and can't be compared this way. */
const MODE_SETTINGS = new Set(["otherCommands", "outsideThisFolder", "readOutsideThisFolder", "projectCode", "installedSkills", "readOnlyCommands", "destructiveTools", "noOneToAsk"]);
/** What validate() applies when the setting is absent; otherCommands/projectCode fall to the dial, which asks by default. */
const SETTING_DEFAULT: Record<string, string> = { outsideThisFolder: "ask", readOutsideThisFolder: "ask", destructiveTools: "ask", installedSkills: "allow", readOnlyCommands: "allow", noOneToAsk: "never", otherCommands: "ask", projectCode: "ask" };

/** The matcher strings a rule key carries, by kind — so a remove can be checked against adds. */
const keyWords = (key: string): { kind: "command" | "file" | "tool" | "pattern"; word: string }[] => {
  try {
    const k = JSON.parse(key) as { c?: string[]; f?: string[]; t?: string[]; p?: string };
    return [
      ...(k.c ?? []).map((word) => ({ kind: "command" as const, word })),
      ...(k.f ?? []).map((word) => ({ kind: "file" as const, word })),
      ...(k.t ?? []).map((word) => ({ kind: "tool" as const, word })),
      ...(k.p ? [{ kind: "pattern" as const, word: k.p }] : []),
    ];
  } catch { return []; }
};

const modeOf = (v: unknown): string => (v && typeof v === "object" ? String((v as { mode?: unknown }).mode ?? "") : "");

/**
 * The specific way applying the upstream side loosens the policy, or undefined. "Before" is base
 * for clean items (== mine) and mine for conflicts. A removed rule loosens only on the matcher
 * strings no added rule of equal-or-stricter mode re-covers — a matcher edit like the curl list
 * losing "curl -X*" flags that string, not the whole rule.
 */
export function loosenNote(item: Item, all: readonly Item[]): string | undefined {
  if (item.kind === "keep") return undefined;
  const before = item.kind === "conflict" ? item.mine : item.base;
  const after = item.next;
  if (item.area === "rule") {
    const bMode = modeOf(before), nMode = modeOf(after);
    if (before === undefined && after !== undefined)
      return nMode === "allow" ? `${describeKey("rule", item.key)} now allows by rule` : undefined;
    if (before !== undefined && after === undefined) {
      if (strength(bMode) < STRENGTH.check) return undefined;
      const uncovered = keyWords(item.key).filter(({ kind, word }) =>
        !all.some((o) => o.area === "rule" && o.kind === "clean" && o.change === "add"
          && strength(modeOf(o.next)) >= strength(bMode)
          && keyWords(o.key).some((w) => w.kind === kind && w.word === word)));
      return uncovered.length
        ? `${uncovered.map((w) => w.word).join(", ")} no longer ${bMode === "never" ? "blocks" : bMode === "check" ? "checks" : "asks"} by rule`
        : undefined;
    }
    if (before !== undefined && after !== undefined && strength(nMode) < strength(bMode))
      return `${describeKey("rule", item.key)} weakens ${bMode} → ${nMode}`;
    return undefined;
  }
  if (item.key === "dial") {
    return typeof before === "string" && typeof after === "string" && (DIAL_ORDER[after] ?? 0) < (DIAL_ORDER[before] ?? 0)
      ? `dial moves toward ${after}` : undefined;
  }
  if (!MODE_SETTINGS.has(item.key)) return undefined;
  if (after === undefined)
    return before !== undefined && strength(before) > strength(SETTING_DEFAULT[item.key])
      ? `${item.key} removed — falls back to the default ${SETTING_DEFAULT[item.key]}` : undefined;
  return before !== undefined && strength(after) < strength(before) ? `${item.key} weakens ${String(before)} → ${String(after)}` : undefined;
}

/** True when applying the upstream side makes the policy less strict. */
export const loosens = (item: Item, all: readonly Item[] = []): boolean => loosenNote(item, all) !== undefined;

/** One preview line per plan item, shared by the Pi card and the terminal script. */
export function previewLines(plan: Plan, base: PolicyDoc | undefined, choices: ReadonlyMap<string, Choice>): string[] {
  return plan.items.map((i) => {
    const loose = loosenNote(i, plan.items);
    if (loose) return `loosens: ${loose}`;
    const name = describeKey(i.area, i.key);
    if (i.kind === "clean") return `${i.change}: ${i.area} ${name}`;
    if (i.kind === "keep") {
      const had = base !== undefined && (i.area === "rule" ? base.rules.some((r) => r.key === i.key) : i.key in base.settings);
      return had ? `kept your change: ${name} stays removed/changed` : `kept your ${i.area}: ${name}`;
    }
    return `${choices.get(`${i.area}:${i.key}`) === "next" ? "upgrade" : "keep"}: ${i.area} ${name}`;
  });
}

/** One top-level entry's spans: "key": value, or the same line commented out. */
type TopEntry = { keyStart: number; valueStart: number; valueEnd: number; lineStart: number; lineEnd: number; commented: boolean };

/** Find the top-level entry for key at depth 1 of the outer object, live or commented out. */
function topEntry(text: string, key: string): TopEntry | undefined {
  let depth = 0, commented: TopEntry | undefined;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "/" && text[i + 1] === "/") {
      const lineStart = text.lastIndexOf("\n", i - 1) + 1;
      const eol = text.indexOf("\n", i);
      const line = text.slice(i, eol < 0 ? text.length : eol);
      const m = new RegExp(`^//\\s*"${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"\\s*:`).exec(line);
      if (depth === 1 && m && !commented) commented = { keyStart: i + 2 + m[0].indexOf('"'), valueStart: i + 2 + m[0].length, valueEnd: eol < 0 ? text.length : eol, lineStart, lineEnd: eol < 0 ? text.length : eol, commented: true };
      i = (eol < 0 ? text.length : eol) - 1;
      continue;
    }
    if (c === "/" && text[i + 1] === "*") { const close = text.indexOf("*/", i + 2); i = close < 0 ? text.length : close + 1; continue; }
    if (/\s/.test(c)) continue;
    if (c === '"') {
      const from = i;
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++;
      if (depth === 1 && text.slice(from + 1, i) === key) {
        // A top-level key: skip to the colon, then read the value's span.
        let j = i + 1;
        while (j < text.length && /\s/.test(text[j])) j++;
        if (text[j] !== ":") continue;
        j++;
        while (j < text.length && /\s/.test(text[j])) j++;
        const valueStart = j;
        let valueEnd = j;
        if (text[j] === '"') { for (j++; j < text.length && text[j] !== '"'; j++) if (text[j] === "\\") j++; valueEnd = j + 1; }
        else if (text[j] === "{" || text[j] === "[") {
          let d = 0;
          for (; j < text.length; j++) {
            const v = text[j];
            if (v === '"') { for (j++; j < text.length && text[j] !== '"'; j++) if (text[j] === "\\") j++; continue; }
            if (v === "/" && text[j + 1] === "/") { const e = text.indexOf("\n", j); j = e < 0 ? text.length : e; continue; }
            if (v === "{" || v === "[") d++;
            if ((v === "}" || v === "]") && --d === 0) { valueEnd = j + 1; break; }
          }
          if (valueEnd <= valueStart) valueEnd = j;
        } else { while (j < text.length && !/[,\n}]/.test(text[j])) j++; valueEnd = j; }
        // The entry runs from its line start through the comma after the value.
        let lineEnd = valueEnd;
        while (lineEnd < text.length && text[lineEnd] !== "\n") { if (text[lineEnd] === ",") { lineEnd++; break; } lineEnd++; }
        return { keyStart: from, valueStart, valueEnd, lineStart: text.lastIndexOf("\n", from - 1) + 1, lineEnd, commented: false };
      }
      continue;
    }
    if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") depth--;
  }
  return commented;
}

/** A JSON value as the file writes it: scalars inline, objects and lists one key per line. */
const formatValue = (value: unknown, indent: string): string =>
  typeof value === "object" && value !== null ? JSON.stringify(value, null, 2).split("\n").map((l, i) => (i ? indent + l : l)).join("\n") : JSON.stringify(value);

type SettingEdit = { kind: "set"; value: unknown } | { kind: "comment" };

/**
 * Set a top-level key to a JSON value — live, commented-out or missing — or comment it out.
 * Missing keys are appended before the final }, which the templates' trailing commas make legal.
 */
export function setSetting(text: string, key: string, edit: SettingEdit): string {
  const found = topEntry(text, key);
  const indent = found ? text.slice(found.lineStart).match(/^[ \t]*/)?.[0] ?? "  " : "  ";
  if (edit.kind === "comment") {
    if (!found || found.commented) return text;
    const commented = text.slice(found.lineStart, found.lineEnd).split("\n")
      .map((l) => (l.trim() ? indent + "// " + l.trimStart() : l)).join("\n");
    return text.slice(0, found.lineStart) + commented + text.slice(found.lineEnd);
  }
  const value = formatValue(edit.value, indent);
  if (found && !found.commented) return text.slice(0, found.valueStart) + value + text.slice(found.valueEnd);
  if (found && found.commented) return text.slice(0, found.lineStart) + indent + `"${key}": ${value},` + text.slice(found.lineEnd);
  // No entry anywhere: append before the outer closing brace.
  const close = text.lastIndexOf("}");
  if (close < 0) return text;
  return text.slice(0, close) + `  "${key}": ${value},\n` + text.slice(close);
}

/** The [start, end) spans of an array's elements, for removing rules by key. */
function arraySpans(text: string, key: string): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  let depth = 0, lastKey: string | undefined, arrayDepth = -1, start = -1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "/" && text[i + 1] === "/") { const e = text.indexOf("\n", i); i = e < 0 ? text.length : e; continue; }
    if (c === "/" && text[i + 1] === "*") { const close = text.indexOf("*/", i + 2); i = close < 0 ? text.length : close + 1; continue; }
    if (/\s/.test(c)) continue;
    if (depth === arrayDepth && c === ",") {
      if (start >= 0) spans.push({ start, end: i });
      start = -1;
      continue;
    }
    if (depth === arrayDepth && start < 0) start = i;
    if (c === '"') {
      const from = i;
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++;
      if (depth === 1 && arrayDepth < 0) lastKey = text.slice(from + 1, i);
    } else if (c === "{" || c === "[") {
      if (c === "[" && depth === 1 && arrayDepth < 0 && lastKey === key) { arrayDepth = 2; depth++; continue; }
      depth++;
    } else if (c === "}" || c === "]") {
      depth--;
      if (arrayDepth > 0 && depth < arrayDepth) {
        if (start >= 0) { let e = i; while (e > start && /\s/.test(text[e - 1])) e--; spans.push({ start, end: e }); }
        return spans;
      }
    }
  }
  return spans;
}

/** Remove the rules-array elements whose key is in drop. Elements are matched by key, not position. */
function dropRules(text: string, drop: ReadonlySet<string>): string {
  let out = text;
  for (const span of arraySpans(text, "rules").reverse()) {
    let raw: Record<string, unknown>;
    try { raw = parseJsonc(text.slice(span.start, span.end)) as Record<string, unknown>; } catch { continue; }
    if (!drop.has(ruleKey(raw ?? {}))) continue;
    // Remove the element with its comma: the one after, else the one before (keeping "]" legal JSONC either way).
    let start = span.start, end = span.end;
    if (out[end] === ",") end++;
    else { const before = out.lastIndexOf(",", start); if (before > 0) start = before; }
    out = out.slice(0, start) + out.slice(end);
  }
  return out;
}

/** Insert the user's kept rules, with their comments, in a marked block at the top of "rules". */
function insertKeptRules(text: string, kept: RuleSrc[]): string {
  const at = /^([ \t]*)"rules"[ \t]*:[ \t]*\[/m.exec(text);
  if (!at) return text;
  const indent = at[1] + "  ";
  const day = new Date().toISOString().slice(0, 10);
  const block = `\n${indent}// Your rules — kept by /guard policy update on ${day}.\n`
    + kept.map((r) => `${r.source.split("\n").map((l) => (l.trim() ? indent + l.trimEnd() : l)).join("\n")},`).join("\n") + "\n";
  return text.slice(0, at.index + at[0].length) + block + text.slice(at.index + at[0].length);
}

/**
 * The merged policy text: next's text and comments, with every "mine" outcome applied — the user's
 * setting values (or removal commented out), their rules in a marked block, and $schema pointing
 * where their file pointed. Conflicts without a choice resolve to mine.
 */
export function applyUpgrade(mine: PolicyDoc, next: PolicyDoc, plan: Plan, choices: ReadonlyMap<string, Choice>): string {
  const mineRules = new Map(mine.rules.map((r) => [r.key, r]));
  const nextKeys = new Set(next.rules.map((r) => r.key));
  let text = next.text;
  // $schema keeps the user's value: it names the schema where their install lives.
  try {
    const schema = (parseJsonc(mine.text) as Record<string, unknown>)?.["$schema"];
    if (typeof schema === "string" && schema) text = setSetting(text, "$schema", { kind: "set", value: schema });
  } catch { /* a broken file keeps next's $schema */ }
  for (const item of plan.items) {
    if (item.area !== "setting" || outcomeOf(item, choices) !== "mine") continue;
    if (item.key in mine.settings) text = setSetting(text, item.key, { kind: "set", value: mine.settings[item.key] });
    else text = setSetting(text, item.key, { kind: "comment" });
  }
  const drop = new Set(plan.items.filter((i) => i.area === "rule" && outcomeOf(i, choices) === "mine" && nextKeys.has(i.key)).map((i) => i.key));
  text = dropRules(text, drop);
  const kept = plan.items.filter((i) => i.area === "rule" && outcomeOf(i, choices) === "mine" && mineRules.has(i.key)).map((i) => mineRules.get(i.key)!);
  if (kept.length) text = insertKeptRules(text, kept);
  return text;
}
