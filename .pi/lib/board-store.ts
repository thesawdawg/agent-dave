/** The session history keeps branch-local focus. This snapshot lets another session resume the project. */
import {closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {createHash, randomUUID} from 'node:crypto';
import path from 'node:path';
import {TaskBoard, type BoardState} from './board.ts';

export const BOARD_FILE = '.dave/task.json';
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
  if (!parsed || ![1, 2].includes(parsed.version) || !(new TaskBoard()).restore([parsed.state]))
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
  const body = JSON.stringify({version: 2, savedAt: now.toISOString(), state}) + '\n';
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
      throw new BoardConflict('Another session changed the project board. Use /dave reload, review the board, then retry.');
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
    writeFileSync(temp, JSON.stringify({version: 2, savedAt, state}), {mode: 0o600});
    renameSync(temp, file);
  } finally { rmSync(temp, {force: true}); }
}
