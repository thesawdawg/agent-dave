import {open} from 'node:fs/promises';
import path from 'node:path';
import {AUDIT_FILE_NAME, auditText} from './guard-audit.ts';
import type {CheckSaid, Layer, Trace} from './guard-trail.ts';

export type WorldCall = {
  ts: string;
  tool: string;
  text: string;
  final: 'allow' | 'block';
  by: Layer;
  first?: Trace['first'];
  protection?: Trace['protection'];
  checks: CheckSaid[];
  answers: {label: string; kind: string}[];
  nobodyThere: boolean;
};
export type AuditHistory = Map<string, {calls: WorldCall[]; total: number}>;

const LAYERS = new Set<unknown>(['protection', 'rules', 'patterns', 'model', 'judge', 'you', 'nobody']);
const VERDICTS = new Set<unknown>(['allow', 'ask', 'never', 'check']);
const AUDIT_WINDOW = 2 * 1024 * 1024 + 64 * 1024;
export const CALLS_PER_SESSION = 80;

/** Use the Guard's existing masking for all text copied into the workshop. */
export function workshopText(value: unknown, limit = 200): string {
  return typeof value === 'string' ? auditText(value.replace(/[\p{Cc}\p{Cf}]/gu, ' '), limit) : '';
}

export function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function parseLine(line: string): Record<string, unknown> | undefined {
  try { return record(JSON.parse(line)); } catch { return undefined; }
}

export function isoTime(value: unknown): string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : '';
}

export function sameProject(value: unknown, cwd: string): boolean {
  return typeof value === 'string' && path.isAbsolute(value) && path.resolve(value) === path.resolve(cwd);
}

/** Read one window from a regular file. A truncated first line is discarded when reading the tail. */
export async function readWindow(file: string, limit: number, end: 'head' | 'tail'): Promise<{
  text: string; modified: string; trimmed: boolean;
} | undefined> {
  const handle = await open(file, 'r').catch(() => undefined);
  if (!handle) return undefined;
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return undefined;
    const start = end === 'tail' ? Math.max(0, stat.size - limit) : 0;
    const buffer = Buffer.alloc(Math.min(stat.size, limit));
    const {bytesRead} = await handle.read(buffer, 0, buffer.length, start);
    let text = buffer.toString('utf8', 0, bytesRead);
    if (start > 0) {
      const newline = text.indexOf('\n');
      text = newline < 0 ? '' : text.slice(newline + 1);
    }
    return {text, modified: stat.mtime.toISOString(), trimmed: stat.size > limit};
  } catch {
    return undefined;
  } finally {
    await handle.close();
  }
}

function toCall(entry: Record<string, unknown>): WorldCall | undefined {
  const ts = isoTime(entry.ts);
  const tool = workshopText(entry.tool, 50);
  if (!ts || !tool || !LAYERS.has(entry.by) || (entry.final !== 'block' && entry.final !== 'allow')) return undefined;
  const first = record(entry.first);
  const protection = record(entry.protection);
  const checks: CheckSaid[] = [];
  for (const value of Array.isArray(entry.checks) ? entry.checks.slice(0, 2) : []) {
    const check = record(value);
    if (!check || (check.by !== 'model' && check.by !== 'judge') || (!VERDICTS.has(check.verdict) && check.verdict !== 'error')) continue;
    checks.push({by: check.by, who: workshopText(check.who), verdict: check.verdict as CheckSaid['verdict'], detail: workshopText(check.detail)});
  }
  const answers = (Array.isArray(entry.answers) ? entry.answers.slice(0, 12) : []).flatMap(value => {
    const answer = record(value);
    return answer ? [{label: workshopText(answer.label), kind: workshopText(answer.kind, 40)}] : [];
  });
  return {
    ts, tool, text: workshopText(entry.text), final: entry.final, by: entry.by as Layer,
    ...(first && (first.layer === 'rules' || first.layer === 'patterns') && VERDICTS.has(first.says)
      ? {first: {layer: first.layer, says: first.says as NonNullable<Trace['first']>['says'], source: workshopText(first.source), why: workshopText(first.why)}}
      : {}),
    ...(protection ? {protection: {what: workshopText(protection.what), asked: protection.asked === true}} : {}),
    checks, answers, nobodyThere: entry.nobodyThere === true,
  };
}

/** Guard keeps the current log and one rotation. Only exact working-directory matches enter the snapshot. */
export async function readProjectAudit(agentDir: string, cwd: string): Promise<{history: AuditHistory; trimmed: boolean}> {
  const file = path.join(agentDir, AUDIT_FILE_NAME);
  const windows = await Promise.all([readWindow(file + '.1', AUDIT_WINDOW, 'tail'), readWindow(file, AUDIT_WINDOW, 'tail')]);
  const history: AuditHistory = new Map();
  for (const window of windows) {
    for (const line of window?.text.split('\n') ?? []) {
      const entry = parseLine(line);
      if (entry?.event !== 'call' || !sameProject(entry.cwd, cwd)) continue;
      const call = toCall(entry);
      if (!call) continue;
      const id = workshopText(entry.session, 100) || 'unknown';
      const session = history.get(id) ?? {calls: [], total: 0};
      session.calls.push(call);
      session.total++;
      history.set(id, session);
    }
  }
  for (const session of history.values()) {
    session.calls.sort((a, b) => a.ts.localeCompare(b.ts));
    session.calls = session.calls.slice(-CALLS_PER_SESSION);
  }
  return {history, trimmed: windows.some(window => window?.trimmed)};
}
