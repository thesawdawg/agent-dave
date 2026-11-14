/**
 * Keeps the task board in `.dave/task.json` so a brand-new session can pick up where the last one stopped.
 * The pi session still holds the authoritative per-branch copy; this file is only the fallback for a
 * session that has no board entries of its own. Content read back is untrusted data and is validated by
 * `TaskBoard.restore`, never executed.
 */
import {mkdirSync, readFileSync, renameSync, statSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import type {BoardState} from './board.ts';

export const BOARD_FILE = '.dave/task.json';
/** Refuse to read a board file larger than this. */
const MAX_BYTES = 1024 * 1024;

/** On-disk shape. `version` lets a later format be told apart. */
export type BoardFile = {version: 1; savedAt: string; state: BoardState};

/** Write the board atomically (temp file, then rename). Throws on failure; the caller decides how to report it. */
export function saveBoardFile(cwd: string, state: BoardState, now: Date = new Date()): void {
  const file = path.join(cwd, BOARD_FILE);
  const body: BoardFile = {version: 1, savedAt: now.toISOString(), state};
  mkdirSync(path.dirname(file), {recursive: true});
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(body, null, 2)}\n`, 'utf8');
  renameSync(temp, file);
}

/** The saved state and when it was saved, or undefined when there is no usable file. Never throws. */
export function loadBoardFile(cwd: string): {state: unknown; savedAt: string} | undefined {
  try {
    const file = path.join(cwd, BOARD_FILE);
    if (statSync(file).size > MAX_BYTES) return undefined;
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || (parsed as {version?: unknown}).version !== 1) return undefined;
    const {state, savedAt} = parsed as {state?: unknown; savedAt?: unknown};
    return state === undefined ? undefined : {state, savedAt: typeof savedAt === 'string' ? savedAt : ''};
  } catch {
    return undefined;
  }
}
