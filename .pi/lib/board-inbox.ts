/**
 * The board inbox: how manager-dave asks DAVE to move a card without ever writing the board itself.
 *
 * manager-dave drops `<id>.json` into `.dave/inbox/`. DAVE (the only writer of the board) reads it on a timer,
 * checks it against the allowlist below, applies it through the same path as a typed `/dave` command, writes
 * `<id>.result.json` beside it and deletes the request. File text is data: it is validated and never executed.
 *
 * Never accepted from here, whatever the request says: drop, done, done force, signoff, evidence, block and
 * anything else not listed. Those stay commands the person types.
 */
import {existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import type {ApplyContext} from './board.ts';
import type {BoardConfig} from './board-config.ts';

export const INBOX_DIR = '.dave/inbox';
const MAX_REQUEST_BYTES = 16 * 1024;
const RESULT_KEEP_MS = 24 * 3600 * 1000;
const NAME = /^[A-Za-z0-9_-]{8,64}\.json$/;

export type InboxRequest = {id: string; createdAt?: string; from?: string; op: string; taskId?: string; args?: Record<string, unknown>; expectRevision?: string};
export type InboxResult = {id: string; status: 'applied' | 'rejected' | 'declined'; reason: string; revision: string; at: string};

/** What the processor needs from DAVE. The extension supplies the real ones; tests supply fakes. */
export type InboxDeps = {
  config: BoardConfig;
  /** Apply a board action as the user (force). Throws with the board's own message when it refuses. */
  apply: (action: string, value: string, options: ApplyContext) => Promise<unknown>;
  /** The saved board file's revision (sha256 of its bytes), for `expectRevision`. */
  revision: () => string;
  /** Ask the person about a move that changes what the agent is working on. Undefined when nobody is there. */
  confirm?: (title: string, body: string) => Promise<boolean>;
};

const str = (v: unknown, max = 2000): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** The ops that change what the agent is doing right now, so the person must agree first. */
const PROPOSED = new Set(['pause', 'resume', 'switch']);

type Plan = {action: string; value: string; options: ApplyContext; summary: string};

/** Turn a request into the board action it means, or say why it is refused. */
function plan(req: InboxRequest): Plan | string {
  const a = req.args ?? {};
  const id = str(req.taskId, 64);
  switch (req.op) {
    case 'queue': {
      const title = str(a.title);
      return title ? {action: 'queue', value: title, options: {force: true, priority: str(a.priority, 24) || undefined, notes: str(a.notes, 8000) || undefined}, summary: `Add "${title}" to the queue`} : 'queue needs args.title.';
    }
    case 'reprioritize': return id && str(a.priority, 24) ? {action: 'priority', value: `${id} ${str(a.priority, 24)}`, options: {force: true}, summary: `Set ${id} to ${str(a.priority, 24)}`} : 'reprioritize needs taskId and args.priority.';
    case 'note': return id ? {action: 'note', value: `${id} ${str(a.notes, 8000)}`, options: {force: true}, summary: `Update the notes on ${id}`} : 'note needs taskId.';
    case 'reorder': return id && Number.isInteger(a.position) ? {action: 'move', value: `${id} ${a.position}`, options: {force: true}, summary: `Move ${id} to position ${a.position}`} : 'reorder needs taskId and an integer args.position.';
    case 'archive': return id ? {action: 'archive', value: '', options: {force: true, target: id}, summary: `Archive ${id}`} : 'archive needs taskId.';
    case 'pause': return {action: 'pause', value: str(a.handoff), options: {force: true}, summary: 'Pause the current task'};
    case 'resume': return id ? {action: 'resume', value: id, options: {force: true}, summary: `Switch to the paused task ${id}`} : 'resume needs taskId.';
    case 'switch': return str(a.title) ? {action: 'switch', value: str(a.title), options: {force: true}, summary: `Start "${str(a.title)}" now, pausing the current task`} : 'switch needs args.title.';
    default: return `"${req.op}" is not a request the board can make. Moves like drop, done and signoff are typed by the person.`;
  }
}

/** Read and validate one request file; the second item is a rejection reason when it is not usable. */
function readRequest(dir: string, name: string): {req?: InboxRequest; id: string; reason?: string} {
  const id = name.replace(/\.json$/, '');
  const file = path.join(dir, name);
  try {
    const st = lstatSync(file);
    if (!st.isFile()) return {id, reason: 'The request is not a regular file.'};
    if (st.size > MAX_REQUEST_BYTES) return {id, reason: 'The request is too large.'};
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return {id, reason: 'The request is not owned by this user.'};
    if (st.mode & 0o022) return {id, reason: 'The request file is writable by others.'};
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<InboxRequest> | null;
    if (!raw || typeof raw !== 'object' || typeof raw.op !== 'string') return {id, reason: 'The request has no op.'};
    return {id, req: {...raw, id, op: raw.op}};
  } catch { return {id, reason: 'The request is not valid JSON.'}; }
}

function writeResult(dir: string, result: InboxResult): void {
  const file = path.join(dir, `${result.id}.result.json`);
  const temp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify(result) + '\n', {mode: 0o600});
  renameSync(temp, file);
}

/** Delete answered results older than a day, so the folder doesn't grow. */
function sweep(dir: string, names: string[], now: number): void {
  for (const name of names) {
    if (!name.endsWith('.result.json')) continue;
    try { if (now - lstatSync(path.join(dir, name)).mtimeMs > RESULT_KEEP_MS) rmSync(path.join(dir, name), {force: true}); } catch { /* gone already */ }
  }
}

/** Handle every pending request once. Returns how many were answered. Never throws: a bad request gets a rejection result. */
export async function processInbox(root: string, deps: InboxDeps, now = Date.now()): Promise<number> {
  const dir = path.join(root, INBOX_DIR);
  if (!deps.config.inbox.enabled || !existsSync(dir)) return 0;
  const names = readdirSync(dir);
  sweep(dir, names, now);
  const pending = names.filter(n => NAME.test(n) && !n.endsWith('.result.json'))
    .map(n => ({n, at: (() => { try { return lstatSync(path.join(dir, n)).mtimeMs; } catch { return 0; } })()}))
    .sort((a, b) => a.at - b.at).map(x => x.n);
  let answered = 0;
  for (const [i, name] of pending.entries()) {
    const {req, id, reason} = readRequest(dir, name);
    const answer = async (): Promise<Pick<InboxResult, 'status' | 'reason'>> => {
      if (!req) return {status: 'rejected', reason: reason ?? 'Unreadable request.'};
      if (i >= deps.config.inbox.maxPending) return {status: 'rejected', reason: 'Too many requests are waiting. Try again shortly.'};
      if (req.expectRevision && req.expectRevision !== deps.revision()) return {status: 'rejected', reason: 'The board changed since you looked. Refresh and try again.'};
      const wanted = plan(req);
      if (typeof wanted === 'string') return {status: 'rejected', reason: wanted};
      if (PROPOSED.has(req.op)) {
        if (!deps.confirm) return {status: 'rejected', reason: 'This changes what the agent is working on, and nobody is at the terminal to agree.'};
        if (!await deps.confirm('manager-dave asks to move a task', `${wanted.summary}.\n\nThis changes what DAVE is working on right now.`)) return {status: 'declined', reason: 'The user said no.'};
      }
      try { await deps.apply(wanted.action, wanted.value, wanted.options); return {status: 'applied', reason: wanted.summary}; }
      catch (error) { return {status: 'rejected', reason: error instanceof Error ? error.message : String(error)}; }
    };
    const outcome = await answer();
    try {
      // Remove the request first: a request that was applied must never be left behind to be applied again.
      rmSync(path.join(dir, name), {force: true});
      writeResult(dir, {id, ...outcome, revision: deps.revision(), at: new Date(now).toISOString()});
      answered++;
    } catch { /* a result that cannot be written is only a missing answer */ }
  }
  return answered;
}

export const ensureInbox = (root: string): void => { mkdirSync(path.join(root, INBOX_DIR), {recursive: true, mode: 0o700}); };
