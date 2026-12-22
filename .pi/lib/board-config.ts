/**
 * Task board settings. Every default here can be overridden, in this order (later wins):
 *   1. the built-in defaults below,
 *   2. `board` in the user's `<agent dir>/dave.json`,
 *   3. `.dave/config.json` in the project (its `board` key, or the file itself).
 * A bad value is ignored and the default kept, so a typo never stops the board loading.
 */
import {readFileSync} from 'node:fs';
import path from 'node:path';

export type BoardConfig = {
  /** Priority levels, highest first. Names are lower-case words; 1 to 8 of them. */
  priorities: string[];
  /** Level a new task gets. Always one of `priorities`. */
  defaultPriority: string;
  /** Levels `/dave task next` skips: backlog-style work that is only started on purpose. */
  parkedPriorities: string[];
  /** When true, `/dave task done` parks a passing task in `review` until `/dave task signoff`. */
  signoff: boolean;
  /** Most lines kept in `.dave/events.jsonl`; the oldest fifth is dropped when it grows past this. */
  eventsMax: number;
  /** A session started inside a git worktree of the repo uses the main checkout's board. */
  shareAcrossWorktrees: boolean;
  /** manager-dave's request inbox (`.dave/inbox/`). `signoff` lets a request signed with manager-dave's key finish a task in review. */
  inbox: {enabled: boolean; pollSeconds: number; maxPending: number; signoff: boolean};
};

export const DEFAULT_BOARD_CONFIG: BoardConfig = {
  priorities: ['high', 'normal', 'low', 'backlog'],
  defaultPriority: 'normal',
  parkedPriorities: ['backlog'],
  signoff: true,
  eventsMax: 5000,
  shareAcrossWorktrees: true,
  inbox: {enabled: true, pollSeconds: 5, maxPending: 50, signoff: true},
};

const LEVEL = /^[a-z][a-z0-9-]{0,23}$/;
const clamp = (v: unknown, lo: number, hi: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback;

/** Lower-case, de-duplicated level names, or undefined when the list is not usable (empty, too long, bad name). */
function levels(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return;
  const names = v.map(x => String(x).trim().toLowerCase());
  if (!names.every(x => LEVEL.test(x))) return;
  const unique = [...new Set(names)];
  return unique.length >= 1 && unique.length <= 8 ? unique : undefined;
}

/** Apply one layer of raw settings over a config, ignoring anything invalid. */
export function mergeBoardConfig(base: BoardConfig, raw: unknown): BoardConfig {
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Record<string, unknown>;
  const priorities = levels(r.priorities) ?? base.priorities;
  // Parked levels and the default must still exist after the list changed.
  const parkedPriorities = (levels(r.parkedPriorities) ?? base.parkedPriorities).filter(p => priorities.includes(p));
  const wanted = typeof r.defaultPriority === 'string' ? r.defaultPriority.trim().toLowerCase() : base.defaultPriority;
  const defaultPriority = priorities.includes(wanted) ? wanted : priorities.includes(base.defaultPriority) ? base.defaultPriority : priorities[Math.floor(priorities.length / 2)];
  const inbox = (r.inbox && typeof r.inbox === 'object' ? r.inbox : {}) as Record<string, unknown>;
  return {
    priorities, defaultPriority, parkedPriorities,
    signoff: typeof r.signoff === 'boolean' ? r.signoff : base.signoff,
    eventsMax: clamp(r.eventsMax, 100, 100000, base.eventsMax),
    shareAcrossWorktrees: typeof r.shareAcrossWorktrees === 'boolean' ? r.shareAcrossWorktrees : base.shareAcrossWorktrees,
    inbox: {
      enabled: typeof inbox.enabled === 'boolean' ? inbox.enabled : base.inbox.enabled,
      pollSeconds: clamp(inbox.pollSeconds, 1, 300, base.inbox.pollSeconds),
      maxPending: clamp(inbox.maxPending, 1, 500, base.inbox.maxPending),
      signoff: typeof inbox.signoff === 'boolean' ? inbox.signoff : base.inbox.signoff,
    },
  };
}

const readJson = (file: string): unknown => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return undefined; } };

/** The effective config for a project: defaults, then the user's dave.json, then `.dave/config.json`. */
export function loadBoardConfig(agentDir: string, root: string): BoardConfig {
  const user = readJson(path.join(agentDir, 'dave.json')) as {board?: unknown} | undefined;
  const project = readJson(path.join(root, '.dave', 'config.json')) as {board?: unknown} | undefined;
  return mergeBoardConfig(mergeBoardConfig(DEFAULT_BOARD_CONFIG, user?.board), project && 'board' in project ? project.board : project);
}
