/** The session history keeps branch-local focus. This snapshot lets another session resume the project. */
import {appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import path from 'node:path';
import {TaskBoard, type BoardEvent, type BoardState} from './board.ts';

export const BOARD_FILE = '.dave/task.json';
export const EVENTS_FILE = '.dave/events.jsonl';
/** The file format this DAVE writes. Version 3 adds task records in the queue, priorities, review, blocked, owner and workers. */
export const BOARD_VERSION = 3;
const MAX_BYTES = 1024 * 1024;
export class BoardConflict extends Error {}

export type SavedBoard = {state: BoardState; savedAt: string; revision: string};

function readCurrent(cwd: string): SavedBoard | undefined {
  const file = path.join(cwd, BOARD_FILE);
  let body: string;
  try {
    if (statSync(file).size > MAX_BYTES) throw new BoardConflict('Saved task board exceeds the size limit.');
    body = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  let parsed;
  try { parsed = JSON.parse(body); } catch { throw new BoardConflict('Saved task board contains invalid JSON.'); }
  if (!parsed || ![1, 2, 3].includes(parsed.version) || !(new TaskBoard()).restore([parsed.state]))
    throw new BoardConflict('Saved task board has an unsupported format. It was left intact.');
  return {state: parsed.state, savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : '',
    revision: createHash('sha256').update(body).digest('hex')};
}

export function loadBoardFile(cwd: string): SavedBoard | undefined {
  return readCurrent(cwd);
}

/** Compare under an exclusive lock, then publish one complete snapshot. No stale retry can overwrite newer work. */
export function saveBoardFile(cwd: string, state: BoardState, now = new Date(), expectedRevision = ''): string {
  const file = path.join(cwd, BOARD_FILE);
  const body = JSON.stringify({version: BOARD_VERSION, savedAt: now.toISOString(), state}) + '\n';
  if (Buffer.byteLength(body) > MAX_BYTES) throw new BoardConflict('Task board is too large to save.');
  mkdirSync(path.dirname(file), {recursive: true});
  const lock = file + '.lock';
  let fd: number;
  try { fd = openSync(lock, 'wx', 0o600); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      throw new BoardConflict('Project board is locked. Retry after the writer finishes. After a crash, check the lock owner before removing .dave/task.json.lock.');
    throw error;
  }
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(fd, String(process.pid));
    if ((readCurrent(cwd)?.revision ?? '') !== expectedRevision)
      throw new BoardConflict('Another session changed the project board. Use /dave task reload, review the board, then retry.');
    writeFileSync(temp, body, {mode: 0o600});
    renameSync(temp, file);
    return createHash('sha256').update(body).digest('hex');
  } finally {
    closeSync(fd);
    try { rmSync(temp, {force: true}); } finally { rmSync(lock); }
  }
}

/** Pi buffers custom entries until the first conversation message. Expose that session's
 * latest board beside its pending transcript until the transcript itself is available. */
export function publishPendingBoard(sessionFile: string, state: BoardState, savedAt?: string): void {
  const file = sessionFile + '.dave-board.json';
  if (existsSync(sessionFile)) {
    rmSync(file, {force: true});
    return;
  }
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, JSON.stringify({version: BOARD_VERSION, savedAt, state}), {mode: 0o600});
    renameSync(temp, file);
  } finally { rmSync(temp, {force: true}); }
}

/** One line of `.dave/events.jsonl`: what happened to a task, when, and in which session. */
export type StoredEvent = BoardEvent & {at: string; session: string};

/**
 * Append what a change did to the event log. This is how manager-dave learns how a task ended, instead of
 * guessing from it vanishing. Best effort: a log that cannot be written never blocks the board. When the log
 * grows past `max` lines, the oldest fifth is dropped (skipped if another writer holds the rotation lock).
 */
export function appendEvents(cwd: string, events: BoardEvent[], session: string, max: number, now = new Date()): void {
  if (!events.length) return;
  const file = path.join(cwd, EVENTS_FILE);
  const lines = events.map(e => JSON.stringify({...e, at: now.toISOString(), session} satisfies StoredEvent) + '\n').join('');
  mkdirSync(path.dirname(file), {recursive: true});
  appendFileSync(file, lines, {mode: 0o600});
  try {
    if (statSync(file).size < max * 120) return; // cheap guard: lines average well over 120 bytes
    const lock = file + '.lock';
    let fd: number;
    try { fd = openSync(lock, 'wx', 0o600); } catch { return; }
    try {
      const all = readFileSync(file, 'utf8').split('\n').filter(Boolean);
      if (all.length <= max) return;
      const temp = file + '.' + randomUUID() + '.tmp';
      writeFileSync(temp, all.slice(Math.ceil(all.length / 5)).join('\n') + '\n', {mode: 0o600});
      renameSync(temp, file);
    } finally { closeSync(fd); rmSync(lock, {force: true}); }
  } catch { /* rotation is best effort */ }
}

/**
 * The folder whose `.dave/` holds the board. A session inside a linked git worktree (a subagent's
 * `.dave/worktrees/<id>`, or one the person made) belongs to the main checkout's board, so a repo has one board.
 * Anything unexpected (not a repo, no git, a bare repo) falls back to the folder itself.
 */
export function resolveBoardRoot(cwd: string, share = true): string {
  if (!share || !cwd) return cwd;
  try {
    const out = execFileSync('git', ['rev-parse', '--git-common-dir', '--git-dir'], {cwd, encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore']});
    const [common, dir] = out.trim().split('\n').map(p => path.resolve(cwd, p));
    if (!common || !dir || common === dir || path.basename(common) !== '.git') return cwd;
    return path.dirname(common);
  } catch { return cwd; }
}
