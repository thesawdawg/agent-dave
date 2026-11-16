/**
 * The data behind `/dave world`: the guard's per-call audit lines (guard-trail.ts), grouped into one district per project
 * folder and one building per session, plus what pi's own session file says about each session (its time, model and first
 * request). Only sessions with logged calls appear; older ones have no decision trail to replay.
 *
 * Reading only: nothing here writes the audit log or the session files. Text comes through as logged (the audit log already
 * cuts it short and masks secret-looking values).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { Layer } from "./guard-trail.ts";

/** One call, as the world shows it: what was asked, what each gate said, who settled it. */
export type WorldCall = {
  ts: string;
  tool: string;
  text: string;
  final: "allow" | "block";
  by: Layer;
  dial: string;
  first?: { layer: "rules" | "patterns"; says: string; source: string; why: string };
  protection?: { what: string; asked: boolean };
  checks: { by: "model" | "judge"; who: string; verdict: string; detail: string }[];
  answers: { label: string; kind: string }[];
  steps?: number;
  nobodyThere?: boolean;
};

export type WorldSession = {
  id: string;
  start: string;
  end: string;
  title: string;
  model: string;
  calls: WorldCall[];
  allowed: number;
  blocked: number;
  /** How many calls each layer settled. */
  by: Partial<Record<Layer, number>>;
};

export type WorldDistrict = { cwd: string; name: string; sessions: WorldSession[] };
export type World = { generated: string; districts: WorldDistrict[]; calls: number };

const asString = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);

/** The audit lines of every `call` event, oldest first. Unreadable lines are skipped. */
export function readCalls(files: string[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const file of files) {
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line) as Record<string, unknown>;
        if (entry.event === "call") out.push(entry);
      } catch { /* a torn line: skip it */ }
    }
  }
  return out.sort((a, b) => asString(a.ts).localeCompare(asString(b.ts)));
}

/** What pi's session file for this session id says: the model and the first request. Empty when the file isn't found. */
export function sessionInfo(sessionsDir: string, id: string): { model: string; title: string; start: string } {
  const none = { model: "", title: "", start: "" };
  if (!id || !existsSync(sessionsDir)) return none;
  for (const dir of readdirSync(sessionsDir)) {
    const folder = path.join(sessionsDir, dir);
    try { if (!statSync(folder).isDirectory()) continue; } catch { continue; }
    const file = readdirSync(folder).find((name) => name.endsWith(`_${id}.jsonl`));
    if (!file) continue;
    const info = { ...none };
    for (const line of readFileSync(path.join(folder, file), "utf8").split("\n")) {
      if (!line.trim()) continue;
      let entry: Record<string, any>;
      try { entry = JSON.parse(line); } catch { continue; }
      if (entry.type === "session") info.start = asString(entry.timestamp);
      else if (entry.type === "model_change") info.model = `${asString(entry.provider)}/${asString(entry.modelId)}`;
      else if (entry.type === "message" && entry.message?.role === "user" && !info.title) {
        const content = entry.message.content;
        const text = typeof content === "string" ? content : Array.isArray(content) ? content.map((c: any) => asString(c?.text)).join(" ") : "";
        info.title = text.replace(/\s+/g, " ").trim().slice(0, 80);
      }
      if (info.model && info.title && info.start) break;
    }
    return info;
  }
  return none;
}

const toCall = (e: Record<string, unknown>): WorldCall => ({
  ts: asString(e.ts), tool: asString(e.tool), text: asString(e.text), final: e.final === "block" ? "block" : "allow",
  by: asString(e.by, "rules") as Layer, dial: asString(e.dial),
  ...(e.first ? { first: e.first as WorldCall["first"] } : {}),
  ...(e.protection ? { protection: e.protection as WorldCall["protection"] } : {}),
  checks: Array.isArray(e.checks) ? (e.checks as WorldCall["checks"]) : [],
  answers: Array.isArray(e.answers) ? (e.answers as WorldCall["answers"]) : [],
  ...(typeof e.steps === "number" ? { steps: e.steps } : {}),
  ...(e.nobodyThere ? { nobodyThere: true } : {}),
});

/** Group the logged calls into districts (project folders) and sessions. */
export function buildWorld(auditFiles: string[], sessionsDir: string, now: Date = new Date()): World {
  const calls = readCalls(auditFiles);
  const sessions = new Map<string, { cwd: string; calls: WorldCall[] }>();
  for (const entry of calls) {
    const cwd = asString(entry.cwd, "(unknown folder)");
    const id = asString(entry.session) || `unnamed in ${cwd}`;
    const slot = sessions.get(id) ?? { cwd, calls: [] };
    slot.calls.push(toCall(entry));
    sessions.set(id, slot);
  }
  const districts = new Map<string, WorldDistrict>();
  for (const [id, slot] of sessions) {
    const info = sessionInfo(sessionsDir, id);
    const by: WorldSession["by"] = {};
    for (const c of slot.calls) by[c.by] = (by[c.by] ?? 0) + 1;
    const session: WorldSession = {
      id, start: info.start || slot.calls[0].ts, end: slot.calls[slot.calls.length - 1].ts,
      title: info.title || "(no request found)", model: info.model, calls: slot.calls,
      allowed: slot.calls.filter((c) => c.final === "allow").length, blocked: slot.calls.filter((c) => c.final === "block").length, by,
    };
    const district = districts.get(slot.cwd) ?? { cwd: slot.cwd, name: path.basename(slot.cwd) || slot.cwd, sessions: [] };
    district.sessions.push(session);
    districts.set(slot.cwd, district);
  }
  const list = [...districts.values()].sort((a, b) => a.name.localeCompare(b.name));
  for (const d of list) d.sessions.sort((a, b) => b.start.localeCompare(a.start));
  return { generated: now.toISOString(), districts: list, calls: calls.length };
}
