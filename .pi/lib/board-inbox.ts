/**
 * The board inbox: how manager-dave asks DAVE to move a card without ever writing the board itself.
 *
 * manager-dave drops `<id>.json` into `.dave/inbox/`. DAVE (the only writer of the board) reads it on a timer,
 * checks it against the allowlist below, applies it through the same path as a typed `/dave` command, writes
 * `<id>.result.json` beside it and deletes the request. File text is data: it is validated and never executed.
 *
 * Never accepted from here, whatever the request says: drop, done, done force, evidence, block and anything else
 * not listed. Those stay commands the person types.
 *
 * One exception, `signoff`, because the web view is where the person reviews a task: it is applied only when the
 * request carries an HMAC made with the key in manager-dave's `signoff.key` (a `.key` file is a secret to the guard,
 * so the model cannot read it), over this request's id, the task, the board revision the person looked at and the
 * time. A stale revision, an old request, a wrong task or a missing key is refused.
 *
 * Another exception, `finish`, for tools that queue tasks here (dave-factory): a tool may finish a task it queued
 * itself (its `origin.source` names the tool), never one a person made and never the focused one. The request must
 * carry an HMAC made with the tool's own key (`factory.key` in the factory home, also a secret to the guard), over the
 * request id, the task, the time and the evidence line.
 */
import {existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {createHmac, randomUUID, timingSafeEqual} from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {readOrigin, type ApplyContext} from './board.ts';
import type {BoardConfig} from './board-config.ts';

export const INBOX_DIR = '.dave/inbox';
const MAX_REQUEST_BYTES = 16 * 1024;
const RESULT_KEEP_MS = 24 * 3600 * 1000;
const NAME = /^[A-Za-z0-9_-]{8,64}\.json$/;

export type InboxRequest = {id: string; createdAt?: string; from?: string; op: string; taskId?: string; args?: Record<string, unknown>; expectRevision?: string};
/** `taskId` is the new task's id, for a `queue` that was applied. */
export type InboxResult = {id: string; status: 'applied' | 'rejected' | 'declined'; reason: string; revision: string; at: string; taskId?: string};

/** What the processor needs from DAVE. The extension supplies the real ones; tests supply fakes. */
export type InboxDeps = {
  config: BoardConfig;
  /** Apply a board action as the user (force). Throws with the board's own message when it refuses. Resolves with the board as JSON, when it can. */
  apply: (action: string, value: string, options: ApplyContext) => Promise<unknown>;
  /** The saved board file's revision (sha256 of its bytes), for `expectRevision`. */
  revision: () => string;
  /** The signing key manager-dave made for web sign-off, or undefined when there is none or the file is not private. */
  signoffKey?: () => string | undefined;
  /** dave-factory's key for `finish`, or undefined when there is none or the file is not private. */
  factoryKey?: () => string | undefined;
  /** The task `signoff` would finish: the active task's id, and whether it waits in review. */
  activeTask?: () => {id: string; review: boolean} | undefined;
  /** Ask the person about a move that changes what the agent is working on. Undefined when nobody is there. */
  confirm?: (title: string, body: string) => Promise<boolean>;
};

/** How old a signed request may be. */
const SIGNOFF_MAX_AGE_MS = 10 * 60 * 1000;

/** manager-dave's signing key file: `$MDAVE_CONFIG_DIR`, else `$XDG_CONFIG_HOME/manager-dave`, else `~/.config/manager-dave`. */
export function signoffKeyFile(env: NodeJS.ProcessEnv = process.env): string {
  const dir = env.MDAVE_CONFIG_DIR || path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'manager-dave');
  return path.join(dir, 'signoff.key');
}

/** dave-factory's key file: `$DAVE_FACTORY_HOME/factory.key`, else `~/.dave-factory/factory.key`. */
export function factoryKeyFile(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.DAVE_FACTORY_HOME || path.join(os.homedir(), '.dave-factory'), 'factory.key');
}

/** Read dave-factory's key, with the same rules as {@link readSignoffKey}. */
export const readFactoryKey = (file = factoryKeyFile()): string | undefined => readSignoffKey(file);

/** The text dave-factory signs to finish a task it queued: one line per field. */
export const finishMessage = (req: InboxRequest): string => ['finish', req.id, req.taskId ?? '', req.createdAt ?? '', str((req.args ?? {}).evidence, 2000)].join('\n');

/** Read the key file if it is a private regular file of this user holding at least 32 characters. */
export function readSignoffKey(file = signoffKeyFile()): string | undefined {
  try {
    const st = lstatSync(file);
    if (!st.isFile() || st.size > 1024 || (st.mode & 0o077)) return undefined;
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return undefined;
    const key = readFileSync(file, 'utf8').trim();
    return key.length >= 32 ? key : undefined;
  } catch { return undefined; }
}

/** The text manager-dave signs for a sign-off: one line per field, so no field can run into the next. */
export const signoffMessage = (req: InboxRequest): string => ['signoff', req.id, req.taskId ?? '', req.expectRevision ?? '', req.createdAt ?? ''].join('\n');

/** Why a sign-off request cannot be trusted, or undefined when its signature, age, revision and task all check out. */
function signoffRefusal(req: InboxRequest, deps: InboxDeps, now: number): string | undefined {
  if (!deps.config.inbox.signoff) return 'Sign-off from manager-dave is switched off (inbox.signoff).';
  const key = deps.signoffKey?.();
  if (!key) return 'Sign-off from manager-dave needs its signing key, and there is none.';
  if (!req.taskId || !req.expectRevision || !req.createdAt) return 'A sign-off names the task, the board revision reviewed and when.';
  const age = now - Date.parse(req.createdAt);
  if (!Number.isFinite(age) || age > SIGNOFF_MAX_AGE_MS || age < -60_000) return 'The sign-off request is too old. Review the task again and send a new one.';
  const given = str((req.args ?? {}).signature, 128);
  const want = createHmac('sha256', key).update(signoffMessage(req)).digest('hex');
  if (given.length !== want.length || !timingSafeEqual(Buffer.from(given), Buffer.from(want))) return 'The sign-off is not signed with manager-dave\'s key.';
  const active = deps.activeTask?.();
  if (!active || active.id !== req.taskId) return 'That task is not the one on the board now.';
  if (!active.review) return 'Nothing is waiting for sign-off.';
  return undefined;
}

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
      const origin = readOrigin(a.origin);
      // A request naming a tool as its origin must come from that tool, so the origin can't be borrowed.
      if (origin && origin.source !== str(req.from, 40)) return 'A task\'s origin must be the tool that sends the request.';
      return title ? {action: 'queue', value: title, options: {force: true, priority: str(a.priority, 24) || undefined, notes: str(a.notes, 8000) || undefined,
        project: str(a.project, 64) || undefined, origin: origin ?? undefined}, summary: `Add "${title}" to the queue`} : 'queue needs args.title.';
    }
    case 'finish': return id ? {action: 'finish', value: str(a.evidence, 2000), options: {force: true, target: id, origin: {source: str(req.from, 40), ref: ''}}, summary: `Finish ${id} for ${str(req.from, 40)}`} : 'finish needs taskId.';
    case 'reprioritize': return id && str(a.priority, 24) ? {action: 'priority', value: `${id} ${str(a.priority, 24)}`, options: {force: true}, summary: `Set ${id} to ${str(a.priority, 24)}`} : 'reprioritize needs taskId and args.priority.';
    case 'note': return id ? {action: 'note', value: `${id} ${str(a.notes, 8000)}`, options: {force: true}, summary: `Update the notes on ${id}`} : 'note needs taskId.';
    case 'reorder': return id && Number.isInteger(a.position) ? {action: 'move', value: `${id} ${a.position}`, options: {force: true}, summary: `Move ${id} to position ${a.position}`} : 'reorder needs taskId and an integer args.position.';
    case 'archive': return id ? {action: 'archive', value: '', options: {force: true, target: id}, summary: `Archive ${id}`} : 'archive needs taskId.';
    case 'pause': return {action: 'pause', value: str(a.handoff), options: {force: true}, summary: 'Pause the current task'};
    case 'resume': return id ? {action: 'resume', value: id, options: {force: true}, summary: `Switch to the paused task ${id}`} : 'resume needs taskId.';
    case 'switch': return str(a.title) ? {action: 'switch', value: str(a.title), options: {force: true}, summary: `Start "${str(a.title)}" now, pausing the current task`} : 'switch needs args.title.';
    case 'signoff': return id ? {action: 'signoff', value: '', options: {force: true}, summary: `Sign off ${id}`} : 'signoff needs taskId.';
    default: return `"${req.op}" is not a request the board can make. Moves like drop and done are typed by the person.`;
  }
}

/** The id of the last task in the queue, from the board JSON an apply returned (undefined when it gave none). */
function newestQueued(board: unknown): string | undefined {
  try {
    const queue = (JSON.parse(String(board)) as {queue?: {id?: unknown}[]}).queue ?? [];
    const id = queue.at(-1)?.id;
    return typeof id === 'string' && id ? id : undefined;
  } catch { return undefined; }
}

/** Why a `finish` is refused, or undefined when it is signed by dave-factory's key and fresh. */
function finishRefusal(req: InboxRequest, deps: InboxDeps, now: number): string | undefined {
  if (str(req.from, 40) !== 'dave-factory') return 'Only dave-factory can finish its own tasks this way.';
  const key = deps.factoryKey?.();
  if (!key) return 'Finishing a factory task needs dave-factory\'s key, and there is none (or it is not private).';
  if (!req.taskId || !req.createdAt) return 'A finish names the task and when it was sent.';
  const age = now - Date.parse(req.createdAt);
  if (!Number.isFinite(age) || age > SIGNOFF_MAX_AGE_MS || age < -60_000) return 'The finish request is too old. Send a new one.';
  const given = str((req.args ?? {}).signature, 128);
  const want = createHmac('sha256', key).update(finishMessage(req)).digest('hex');
  if (given.length !== want.length || !timingSafeEqual(Buffer.from(given), Buffer.from(want))) return 'The finish is not signed with dave-factory\'s key.';
  return undefined;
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
    const answer = async (): Promise<Pick<InboxResult, 'status' | 'reason' | 'taskId'>> => {
      if (!req) return {status: 'rejected', reason: reason ?? 'Unreadable request.'};
      if (i >= deps.config.inbox.maxPending) return {status: 'rejected', reason: 'Too many requests are waiting. Try again shortly.'};
      if (req.expectRevision && req.expectRevision !== deps.revision()) return {status: 'rejected', reason: 'The board changed since you looked. Refresh and try again.'};
      const wanted = plan(req);
      if (typeof wanted === 'string') return {status: 'rejected', reason: wanted};
      if (req.op === 'signoff') { const refusal = signoffRefusal(req, deps, now); if (refusal) return {status: 'rejected', reason: refusal}; }
      if (req.op === 'finish') { const refusal = finishRefusal(req, deps, now); if (refusal) return {status: 'rejected', reason: refusal}; }
      if (PROPOSED.has(req.op)) {
        if (!deps.confirm) return {status: 'rejected', reason: 'This changes what the agent is working on, and nobody is at the terminal to agree.'};
        if (!await deps.confirm('manager-dave asks to move a task', `${wanted.summary}.\n\nThis changes what DAVE is working on right now.`)) return {status: 'declined', reason: 'The user said no.'};
      }
      try {
        const board = await deps.apply(wanted.action, wanted.value, wanted.options);
        return {status: 'applied', reason: wanted.summary, ...(req.op === 'queue' ? {taskId: newestQueued(board)} : {})};
      }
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
