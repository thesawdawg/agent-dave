// Which template did the user's guard.jsonc come from? A guard.base.jsonc beside it, written by
// setup and refreshed by every /guard policy update, answers directly. Older installs have none —
// then the closest match in templates/guard.jsonc's git history stands in.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { AGENT_DIR } from "./guard-config.ts";
import { readPolicy, type PolicyDoc } from "./policy-merge.ts";

/** The remembered base template: guard.base.jsonc beside the user's guard.jsonc. */
export const BASE_FILE = path.join(AGENT_DIR, "guard.base.jsonc");
export const TEMPLATE = "templates/guard.jsonc";

/** Every rule key and setting key of a doc, for scoring how close it is to the user's file. */
const entries = (doc: PolicyDoc): Map<string, unknown> => {
  const out = new Map<string, unknown>();
  for (const r of doc.rules) out.set(`r:${r.key}`, { mode: r.mode, why: r.why });
  for (const [k, v] of Object.entries(doc.settings)) out.set(`s:${k}`, v);
  return out;
};

const equal = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => equal((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
};

/** What share of the smaller key set matches mine's values (0–1). */
const closeness = (mine: PolicyDoc, candidate: PolicyDoc): number => {
  const m = entries(mine), c = entries(candidate);
  const smaller = Math.min(m.size, c.size);
  if (!smaller) return 0;
  let same = 0;
  for (const [k, v] of m) if (c.has(k) && equal(c.get(k), v)) same++;
  return same / smaller;
};

/**
 * The base for a three-way upgrade: guard.base.jsonc when it parses, else the version of
 * templates/guard.jsonc in repoDir's git history closest to the user's file (≥60% of the smaller
 * key set equal), else none. Never touches the network.
 */
export function findBase(userText: string, repoDir: string, baseFile: string = BASE_FILE): { base?: PolicyDoc; from: "file" | "history" | "none"; commit?: string } {
  const mine = readPolicy(userText);
  if (existsSync(baseFile)) {
    try {
      const base = readPolicy(readFileSync(baseFile, "utf8"));
      return { base, from: "file" };
    } catch { /* an unreadable base falls through to history */ }
  }
  if (!existsSync(path.join(repoDir, ".git"))) return {from: "none"};
  try {
    const commits = execFileSync("git", ["-C", repoDir, "log", "--format=%H", "--", TEMPLATE], { encoding: "utf8", timeout: 10000 }).trim().split("\n").filter(Boolean);
    let best: { doc: PolicyDoc; commit: string; score: number } | undefined;
    for (const commit of commits) {
      let text: string;
      try { text = execFileSync("git", ["-C", repoDir, "show", `${commit}:${TEMPLATE}`], { encoding: "utf8", timeout: 10000 }); } catch { continue; }
      const doc = readPolicy(text);
      const score = closeness(mine, doc);
      if (!best || score > best.score) best = { doc, commit, score };
    }
    if (best && best.score >= 0.6) return { base: best.doc, from: "history", commit: best.commit };
  } catch { /* no git or no history */ }
  return { from: "none" };
}

/** The commit that last touched the shipped template — the "version" an upgrade goes to. */
export function templateVersion(repoDir: string): string {
  if (!existsSync(path.join(repoDir, ".git"))) {
    const pkg = JSON.parse(readFileSync(path.join(repoDir, "package.json"), "utf8")) as {version: string};
    return pkg.version;
  }
  try {
    return execFileSync("git", ["-C", repoDir, "log", "-1", "--format=%h", "--", TEMPLATE], { encoding: "utf8", timeout: 10000 }).trim() || "current template";
  } catch { return "current template"; }
}
