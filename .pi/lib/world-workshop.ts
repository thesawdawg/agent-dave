import {execFile} from 'node:child_process';
import {readdir} from 'node:fs/promises';
import path from 'node:path';
import type {BoardState} from './board.ts';
import {CALLS_PER_SESSION, isoTime, parseLine, readProjectAudit, readWindow, sameProject, workshopText, type WorldCall} from './world-data.ts';

type SessionLabel = {id: string; title: string; started: string};
type Journal = SessionLabel & {updated: string; current: boolean; total: number; calls: WorldCall[]};

export type WorkshopSource = {
  cwd: string;
  agentDir: string;
  sessionsDir: string;
  board: BoardState;
  savedAt?: string;
  current: SessionLabel;
  now?: Date;
};

const MAX_SESSIONS = 24;
const MAX_FILES = 48;

function gitBranch(cwd: string): Promise<string> {
  return new Promise(resolve => execFile('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], {
    cwd, encoding: 'utf8', timeout: 1500, windowsHide: true,
  }, (error, output) => resolve(error ? '' : workshopText(output, 120))));
}

function checkpoint(board: BoardState, savedAt: unknown) {
  const evidence = board.evidence.slice(-8).reverse().map(entry => {
    const prefix = /^\[(ran|noted) (?:tree [a-f0-9]+|no-tree)\]\s*/.exec(entry);
    return {source: prefix?.[1] === 'ran' ? 'ran' : 'noted', text: workshopText(entry.slice(prefix?.[0].length ?? 0), 1000)};
  });
  return {
    task: workshopText(board.task, 400),
    savedAt: isoTime(savedAt),
    decision: workshopText(board.decisions.at(-1), 700),
    questions: board.questions.slice(-5).map(question => workshopText(question, 400)),
    plan: board.plan.slice(-6).map(step => workshopText(step, 400)),
    queued: workshopText(board.queue[0]?.task, 400),
    evidence,
    evidenceStatus: board.checksFailing ? 'Last check failed' : board.needsReview ? 'Recheck after resume' : evidence.length ? 'Evidence recorded' : 'No evidence recorded',
  };
}

/** Only read the session header and explicit display name. Transcript content is never added to the page. */
async function sessionLabel(file: string, cwd: string): Promise<(SessionLabel & {updated: string}) | undefined> {
  const head = await readWindow(file, 8 * 1024, 'head');
  if (!head) return undefined;
  const header = parseLine(head.text.split('\n', 1)[0] ?? '');
  if (header?.type !== 'session' || !sameProject(header.cwd, cwd)) return undefined;
  const id = workshopText(header.id, 100);
  if (!id) return undefined;
  const tail = head.trimmed ? await readWindow(file, 96 * 1024, 'tail') : head;
  let title = '';
  for (const line of tail?.text.split('\n').reverse() ?? []) {
    const entry = parseLine(line);
    if (entry?.type === 'session_info') {
      title = workshopText(entry.name, 150);
      break;
    }
  }
  return {id, title, started: isoTime(header.timestamp), updated: head.modified};
}

export async function readWorkshop({cwd, board, savedAt, agentDir, sessionsDir, current, now = new Date()}: WorkshopSource) {
  const saved = checkpoint(board, savedAt);
  const [branch, audit, files] = await Promise.all([
    gitBranch(cwd),
    readProjectAudit(agentDir, cwd),
    readdir(sessionsDir, {withFileTypes: true}).catch(() => []),
  ]);
  const names = files.filter(file => file.isFile() && file.name.endsWith('.jsonl'))
    .map(file => file.name).sort().reverse();
  const recent = await Promise.all(names.slice(0, MAX_FILES).map(name => sessionLabel(path.join(sessionsDir, name), cwd)));
  const journals = new Map<string, Journal>();
  for (const session of recent) {
    if (session) journals.set(session.id, {...session, current: false, total: 0, calls: []});
  }
  const activeId = workshopText(current.id, 100);
  if (activeId) journals.set(activeId, {
    id: activeId, title: workshopText(current.title, 150), started: isoTime(current.started),
    updated: journals.get(activeId)?.updated ?? isoTime(current.started), current: true, total: 0, calls: [],
  });
  for (const [id, {calls, total}] of audit.history) {
    const last = calls.at(-1)?.ts ?? '';
    const session = journals.get(id) ?? {id, title: '', started: total === calls.length ? calls[0]?.ts ?? '' : '', updated: last, current: false};
    journals.set(id, {...session, calls, total, updated: last > session.updated ? last : session.updated});
  }
  const sessions = [...journals.values()].sort((a, b) => Number(b.current) - Number(a.current) || b.updated.localeCompare(a.updated)).slice(0, MAX_SESSIONS);
  return {
    project: workshopText(path.basename(path.resolve(cwd)), 100) || 'Project',
    branch,
    generated: now.toISOString(),
    checkpoint: saved,
    sessions,
    historyLimited: audit.trimmed || names.length > MAX_FILES || journals.size > MAX_SESSIONS,
    callsPerSession: CALLS_PER_SESSION,
  };
}

export type Workshop = Awaited<ReturnType<typeof readWorkshop>>;
