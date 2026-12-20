/**
 * The guard's audit log: one JSON line for each model or judge decision, each change of a model setting, and (event "call",
 * see guard-trail.ts) the trail of every tool call through the guard.
 *
 * It lives next to the user's other guard files (~/.pi/agent/guard-audit.jsonl, mode 600), which the guard protects, so DAVE
 * can't rewrite its own trail. Command text is cut short and secret-looking values are masked. Writing never throws:
 * a log that can't be written must not stop a call or let one through.
 */
import { chmodSync, mkdirSync, renameSync, statSync, appendFileSync } from "node:fs";
import path from "node:path";

export const AUDIT_FILE_NAME = "guard-audit.jsonl";
const TEXT_KEEP = 200;
const ROTATE_AT = 2 * 1024 * 1024;

/** One line of the log. `event` says which kind; the rest is what that kind records. */
export type AuditEntry = { event: "decision" | "setting" | "call"; [key: string]: unknown };

const SECRETS = [
  /\b(?:bearer|basic)\s+[^\s"']+/gi,
  /\b(authorization|bearer|token|passw(?:or)?d|secret|api[_-]?key)(["']?\s*[=:]\s*|\s+)["']?[^\s"']+/gi,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16})\b/g,
];

/** Mask secret-looking values; also used for the text sent to helper models. */
export function maskSecrets(text: string): string {
  let out = text;
  for (const pattern of SECRETS) out = out.replace(pattern, (m, key: string | undefined) => (key && /^[a-z_-]+$/i.test(key) ? `${key}=***` : "***"));
  return out;
}

/** Mask secret-looking values and keep a bounded excerpt. */
export function auditText(text: string, limit = TEXT_KEEP): string {
  const out = maskSecrets(text.replace(/\s+/g, " ").trim());
  return out.length > limit ? `${out.slice(0, limit)}…` : out;
}

export function auditLine(entry: AuditEntry, now: Date = new Date()): string {
  return JSON.stringify({ ts: now.toISOString(), ...entry });
}

/** Append one entry. Returns a short problem text when it could not be written, otherwise undefined. */
export function appendAudit(file: string, entry: AuditEntry, now: Date = new Date()): string | undefined {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    try { if (statSync(file).size > ROTATE_AT) renameSync(file, `${file}.1`); } catch { /* no log yet */ }
    appendFileSync(file, `${auditLine(entry, now)}\n`, { encoding: "utf8", mode: 0o600 });
    if (process.platform !== "win32") chmodSync(file, 0o600);
    return undefined;
  } catch (error) {
    return `the audit log couldn't be written (${error instanceof Error ? error.message : String(error)})`;
  }
}
