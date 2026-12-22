import {createHash, randomUUID} from 'node:crypto';
import {DEFAULT_BOARD_CONFIG, type BoardConfig} from './board-config.ts';

/**
 * Where a task sits. Stored on every task so a reader (manager-dave) never has to infer it, but always
 * recomputed from position by `stamp()`, so it cannot disagree with the board.
 */
export type TaskStatus = 'queued' | 'active' | 'paused' | 'blocked' | 'review' | 'archived';

/** Who made a task outside DAVE (for example `dave-factory`) and its reference there. Tasks people make have none. */
export type TaskOrigin = {source: string; ref: string};

/** A subagent run (dave_review or dave_implement) that belongs to a task. */
export type WorkerRef = {id: string; kind: 'review' | 'implement'; state: string; branch: string; worktree: string};

/** Serializable task state; permissions and running processes are never restored. */
export type Task = {
  task: string; id: string; handoff: string; evidence: string[]; decisions: string[];
  plan: string[]; questions: string[]; needsReview: boolean;
  /** Fingerprint of the working tree when the task started ('' = unknown). */
  startTree: string;
  /** Fingerprint of the working tree when the latest evidence was recorded ('' = none or unknown). */
  evidenceTree: string;
  /** True while the latest check DAVE ran itself (dave_check) failed. Cleared by a passing run. */
  checksFailing: boolean;
  status: TaskStatus | '';
  /** One of the configured priority levels (an old level that was since removed is kept as written). */
  priority: string;
  /** Longer text than the one-line title: a queued item's detail, or a note added from the board. */
  notes: string;
  /** Why the task is waiting for the person ('' = not blocked). */
  blocked: string; blockedSince: string;
  /** True once the checks passed and the task waits for the person's /dave task signoff. */
  review: boolean;
  /** The session that started or resumed it ('' = unknown). */
  owner: string;
  workers: WorkerRef[];
  /** A project the task belongs to, so a board reader can group them ('' = none). */
  project: string;
  /** Set when a tool queued the task through the inbox; only that tool may finish it the same way. */
  origin: TaskOrigin | null;
  createdAt: string; updatedAt: string;
};

/** `queue` holds real tasks (not strings); `archived` holds tasks set aside, off the open-task count, reopened with resume. */
export type BoardState = Task & {queue: Task[]; paused: Task[]; archived: Task[]; limit: number};

/** One thing that happened to a task, for `.dave/events.jsonl`. The caller adds `at`. */
export type BoardEvent = {
  type: 'created' | 'started' | 'paused' | 'resumed' | 'archived' | 'review' | 'blocked' | 'unblocked' | 'priority' | 'finished' | 'worker';
  taskId: string; title: string; priority: string;
  /** For `finished`: done, forced (done with the gates skipped) or dropped. */
  outcome?: 'done' | 'forced' | 'dropped';
  /** For `finished`: the last check's state. */
  checks?: 'passing' | 'failing' | 'none';
  detail?: string;
};

const MAX_WORKERS = 20;
const nowIso = (): string => new Date().toISOString();

function emptyTask(task = '', startTree = '', priority = DEFAULT_BOARD_CONFIG.defaultPriority): Task {
  const at = task ? nowIso() : '';
  return {task, id: task ? randomUUID() : '', handoff: '', evidence: [], decisions: [], plan: [], questions: [],
    needsReview: false, startTree, evidenceTree: '', checksFailing: false,
    status: '', priority: task ? priority : '', notes: '', blocked: '', blockedSince: '', review: false, owner: '', workers: [],
    project: '', origin: null, createdAt: at, updatedAt: at};
}

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string');
const validLimit = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const text = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const TITLE_MAX = 120;

/** Split an old free-text queue entry into a one-line title and the full text as notes. */
function titleOf(entry: string): {title: string; notes: string} {
  const clean = entry.trim();
  const firstLine = clean.split('\n')[0];
  if (clean.length <= TITLE_MAX && firstLine === clean) return {title: clean, notes: ''};
  const sentence = firstLine.split(/(?<=[.!?])\s/)[0];
  const title = sentence.length > TITLE_MAX ? `${sentence.slice(0, TITLE_MAX - 3)}...` : sentence;
  return {title, notes: clean};
}

/** A task origin from a file or a request, or null when it is not a usable one. */
export const readOrigin = (v: unknown): TaskOrigin | null => {
  const o = v as Partial<TaskOrigin> | null;
  const source = o && typeof o.source === 'string' ? o.source.trim().slice(0, 40) : '';
  return source && /^[a-z][a-z0-9-]*$/.test(source) ? {source, ref: typeof o!.ref === 'string' ? o!.ref.trim().slice(0, 160) : ''} : null;
};

const readWorkers = (v: unknown): WorkerRef[] => (Array.isArray(v) ? v : []).flatMap((w): WorkerRef[] => {
  const x = w as Partial<WorkerRef> | null;
  return x && typeof x.id === 'string' && x.id ? [{id: x.id, kind: x.kind === 'implement' ? 'implement' : 'review', state: text(x.state), branch: text(x.branch), worktree: text(x.worktree)}] : [];
}).slice(-MAX_WORKERS);

/** Validate persisted data and assign the same identity to every reader of a legacy task. Older files lack the v3 fields; they get defaults. */
function readTask(raw: unknown, legacy: boolean, config: BoardConfig): Task | undefined {
  if (!raw || typeof raw !== 'object') return;
  const s = raw as Partial<Task>;
  if (typeof s.task !== 'string' || !strings(s.evidence) || !strings(s.decisions)) return;
  if (!legacy && (typeof s.id !== 'string' || Boolean(s.task) !== Boolean(s.id))) return;
  const startTree = typeof s.startTree === 'string' ? s.startTree : '';
  const id = legacy && s.task ? createHash('sha256').update(JSON.stringify([s.task, startTree])).digest('hex').slice(0, 16) : s.id || '';
  return {task: s.task, id, handoff: text(s.handoff),
    evidence: [...s.evidence], decisions: [...s.decisions], plan: strings(s.plan) ? [...s.plan] : [],
    questions: strings(s.questions) ? [...s.questions] : [], startTree,
    evidenceTree: text(s.evidenceTree), checksFailing: s.checksFailing === true,
    needsReview: Boolean(s.task),
    status: '', priority: s.task ? text(s.priority) || config.defaultPriority : '', notes: text(s.notes),
    blocked: text(s.blocked), blockedSince: text(s.blockedSince), review: s.review === true && Boolean(s.task),
    owner: text(s.owner), workers: readWorkers(s.workers), project: text(s.project).slice(0, 64), origin: readOrigin(s.origin),
    createdAt: text(s.createdAt), updatedAt: text(s.updatedAt)};
}

/** A queue entry: a v3 task record, or an old free-text string turned into one with a stable id. */
function readQueued(raw: unknown, index: number, config: BoardConfig): Task | undefined {
  if (typeof raw === 'string') {
    const {title, notes} = titleOf(raw);
    const id = createHash('sha256').update(JSON.stringify(['queue', raw, index])).digest('hex').slice(0, 16);
    return {...emptyTask(title, '', config.defaultPriority), id, notes, createdAt: '', updatedAt: ''};
  }
  const task = readTask(raw, false, config);
  return task?.id ? {...task, needsReview: false} : undefined;
}

/** The open task count excludes unstarted queue entries. */
export function capacity(s: BoardState): string {
  const open = Number(Boolean(s.task)) + s.paused.length;
  return `${open}/${s.limit} tasks open${open > s.limit ? ' (above soft limit)' : ''}`;
}

/** Position of a priority in the configured list (0 = most urgent); a level no longer configured sorts last. */
export const priorityRank = (config: BoardConfig, priority: string): number => {
  const at = config.priorities.indexOf(priority);
  return at < 0 ? config.priorities.length : at;
};

/** What the caller knows about the working tree when it applies an action. */
export type ApplyContext = {
  /** Current tree fingerprint, or '' when unavailable (not a git repo, no folder). */
  tree?: string;
  handoff?: string;
  taskId?: string;
  /** True when DAVE ran the command itself (dave_check) rather than the model describing a result. */
  ran?: boolean;
  /** With `ran`: the check failed. */
  failed?: boolean;
  /** Skip the freshness and failing-check gates on done, and unlock the user-only actions. Only the human's slash command (or an approved board request) sets this. */
  force?: boolean;
  /** For queue: the new task's priority and notes. */
  priority?: string;
  notes?: string;
  /** The session doing this, recorded on the task it starts or resumes. */
  owner?: string;
  /** For archive and finish: a queued, paused or archived task to act on instead of the focused one. */
  target?: string;
  /** For queue: the project the new task belongs to. */
  project?: string;
  /** For queue: the tool that made the task. For finish: the tool asking, which must be the one that made it. */
  origin?: TaskOrigin;
};

/** Actions that read or stamp the tree fingerprint, so callers only pay for git when needed. */
export const TREE_ACTIONS: readonly string[] = ['start', 'switch', 'next', 'evidence', 'done'];

const MAX_RECORD = 16000;
/** What the model's dave_task tool may send. pause, archive, drop, signoff, priority, note, move and worker are the user's (or DAVE's own) only. */
export const ACTIONS = ['status', 'switch', 'resume', 'handoff', 'limit', 'reload', 'start', 'next', 'queue', 'plan', 'question', 'decision', 'evidence', 'done', 'block', 'unblock'];
/** Actions that change the board but are never open to the model. */
export const USER_ACTIONS = ['pause', 'archive', 'drop', 'signoff', 'priority', 'note', 'move', 'worker', 'finish'];

/** One-line label for a task in an error message. */
const brief = (text: string): string => (text.length > 60 ? `${text.slice(0, 57)}...` : text);

type Where = 'focus' | 'queue' | 'paused' | 'archived';

export class TaskBoard {
  state: BoardState = this.empty();
  /** Settings for priorities, sign-off and so on. The caller sets this from the config files. */
  config: BoardConfig = DEFAULT_BOARD_CONFIG;
  /** What the last `apply` did, for the event log. Cleared at the start of every apply. */
  events: BoardEvent[] = [];

  /** Return a new empty board without sharing mutable arrays. */
  empty(): BoardState {
    return {...emptyTask(), queue: [], paused: [], archived: [], limit: 2};
  }

  restore(records: unknown[]): boolean {
    this.state = this.empty();
    let valid = false;
    for (const raw of records) {
      if (!raw || typeof raw !== 'object') continue;
      const s = raw as Partial<BoardState> & {queue?: unknown};
      if (!Array.isArray(s.queue)) continue;
      const legacy = !('paused' in s || 'id' in s || 'limit' in s);
      const task = readTask(s, legacy, this.config);
      if (!task || (!legacy && (!Array.isArray(s.paused) || !validLimit(s.limit)))) continue;
      const paused = (s.paused ?? []).map(item => readTask(item, false, this.config));
      if (!paused.every((item): item is Task => Boolean(item?.id))) continue;
      // Boards saved before archiving have no `archived` list; a malformed one refuses the whole record.
      const archived = (s.archived ?? []).map(item => readTask(item, false, this.config));
      if (!archived.every((item): item is Task => Boolean(item?.id))) continue;
      const queue = s.queue.map((item, i) => readQueued(item, i, this.config));
      if (!queue.every((item): item is Task => Boolean(item?.id))) continue;
      const ids = [...paused, ...archived, ...queue].map(item => item.id);
      if (new Set(ids).size !== ids.length || ids.includes(task.id)) continue;
      this.state = {...task, queue, paused, archived, limit: s.limit ?? 2};
      this.stamp();
      valid = true;
    }
    return valid;
  }

  /** Set every task's status from where it sits. Called after every change, so the stored status is never stale. */
  private stamp(): void {
    const s = this.state;
    s.status = !s.task ? '' : s.blocked ? 'blocked' : s.review ? 'review' : 'active';
    for (const t of s.queue) t.status = 'queued';
    for (const t of s.paused) t.status = 'paused';
    for (const t of s.archived) t.status = 'archived';
  }

  /** Exchange focus without copying board-level settings into the paused task. */
  focus(next: Task, handoff?: string): void {
    const {queue, paused, archived, limit, ...previous} = this.state;
    const others = paused.filter(t => t.id !== next.id);
    if (previous.id && previous.id !== next.id) others.push({...previous, handoff: handoff ?? previous.handoff, updatedAt: nowIso()});
    this.state = {...next, queue: queue.filter(t => t.id !== next.id), paused: others, archived: archived.filter(t => t.id !== next.id), limit};
  }

  /** Record a change for the event log. */
  private note(type: BoardEvent['type'], t: Task, extra: Partial<BoardEvent> = {}): void {
    this.events.push({type, taskId: t.id, title: t.task, priority: t.priority, ...extra});
  }

  /** The task an ID prefix names, anywhere on the board. */
  private find(prefix: string): {task: Task; where: Where; index: number} {
    const s = this.state;
    if (!prefix) throw new Error('That needs a task ID. Use status to see them.');
    const all: {task: Task; where: Where; index: number}[] = [
      ...(s.id ? [{task: s as Task, where: 'focus' as const, index: 0}] : []),
      ...s.queue.map((task, index) => ({task, where: 'queue' as const, index})),
      ...s.paused.map((task, index) => ({task, where: 'paused' as const, index})),
      ...s.archived.map((task, index) => ({task, where: 'archived' as const, index})),
    ];
    const matches = all.filter(m => m.task.id.startsWith(prefix));
    if (matches.length > 1) throw new Error('That ID prefix matches more than one task. Use a longer prefix.');
    if (!matches[0]) throw new Error('No task with that ID. Use status to see them.');
    return matches[0];
  }

  /** Move a finished task off the board and say how it ended. */
  private finish(outcome: NonNullable<BoardEvent['outcome']>): void {
    const s = this.state;
    const checks = !s.evidence.length ? 'none' : s.checksFailing ? 'failing' : 'passing';
    this.note('finished', s, {outcome, checks});
    this.state = {...s, ...emptyTask()};
  }

  /** Apply a bounded task transition, throwing before mutation on invalid input. */
  apply(action: string, value = '', context: ApplyContext = {}): string {
    value = value.trim();
    this.events = [];
    if (value.length > MAX_RECORD || (context.handoff?.length ?? 0) > MAX_RECORD || (context.notes?.length ?? 0) > MAX_RECORD) throw new Error(`Record exceeds ${MAX_RECORD} characters.`);
    const s = this.state;
    const tree = context.tree ?? '';
    function fail(why: string): never { throw new Error(why); }
    const userOnly = (name: string): void => { if (!context.force) fail(`${name} is only available to the user, with /dave task ${name}.`); };
    const level = (name: string): string => {
      const wanted = name.trim().toLowerCase();
      if (!this.config.priorities.includes(wanted)) fail(`Unknown priority "${name}". Use one of: ${this.config.priorities.join(', ')}.`);
      return wanted;
    };
    switch (action) {
      case 'status':
        break;
      case 'limit': {
        const limit = Number(value);
        if (!validLimit(limit)) fail('limit needs a positive whole number.');
        s.limit = limit;
        break;
      }
      case 'resume': {
        if (s.id && s.id === value) break;
        const matches = value ? [...s.paused, ...s.archived].filter(t => t.id.startsWith(value)) : [];
        if (matches.length > 1) fail('That ID prefix matches multiple paused or archived tasks. Use a longer prefix.');
        const next = matches[0];
        if (!next) throw new Error('No paused or archived task with that ID. Use status to see them.');
        this.focus({...next, needsReview: true, review: false, owner: context.owner ?? next.owner, updatedAt: nowIso()}, context.handoff);
        this.note('resumed', this.state);
        break;
      }
      case 'switch':
        if (!value) fail('switch needs the goal of the new task.');
        this.focus({...emptyTask(value, tree, context.priority ? level(context.priority) : this.config.defaultPriority), owner: context.owner ?? ''}, context.handoff);
        this.note('started', this.state);
        break;
      case 'pause':
        // Sets the focused task aside whole, with its next action, so nothing is lost. Resume returns to it.
        userOnly('pause');
        if (!s.task) fail('No active task to pause.');
        this.note('paused', s);
        this.focus(emptyTask(), value || undefined);
        break;
      case 'archive': {
        // Finished-for-now: kept whole in the archive, off the open-task count. Resume reopens it.
        userOnly('archive');
        if (context.target) {
          // A queued or paused task, named by ID (a request from the board). The focused task is never touched.
          const hit = this.find(context.target);
          if (hit.where !== 'queue' && hit.where !== 'paused') fail('Only a queued or paused task can be archived this way.');
          const list = hit.where === 'queue' ? s.queue : s.paused;
          const [moved] = list.splice(hit.index, 1);
          s.archived.push({...moved, handoff: value || moved.handoff, updatedAt: nowIso()});
          this.note('archived', moved);
          break;
        }
        if (!s.task) fail('No active task to archive.');
        const {queue, paused, archived, limit, ...task} = s;
        this.note('archived', s);
        this.state = {...emptyTask(), queue, paused, archived: [...archived, {...task, handoff: value || task.handoff, review: false, updatedAt: nowIso()}], limit};
        break;
      }
      case 'handoff':
        if (!s.task || !value) fail('handoff needs a focused task and its next action.');
        s.handoff = value;
        break;
      case 'start':
        if (!value) fail('start needs the goal of the task as its value.');
        if (s.task) fail(`A task is already active ("${brief(s.task)}"). Use switch to start an interruption, or queue to save it for later.`);
        this.focus({...emptyTask(value, tree, context.priority ? level(context.priority) : this.config.defaultPriority), owner: context.owner ?? ''});
        this.note('started', this.state);
        break;
      case 'next': {
        if (s.task) fail(`A task is already active ("${brief(s.task)}"). Finish it with done first.`);
        if (!s.queue.length) fail('The queue is empty. Use start with a goal, or queue to add one.');
        // With an ID, start that item (even a parked one). Without, take the most urgent item that is not parked.
        const parked = new Set(this.config.parkedPriorities);
        const chosen = value ? this.find(value) : undefined;
        if (chosen && chosen.where !== 'queue') fail('That task is not in the queue. Use resume for a paused or archived one.');
        const pick = chosen?.task ?? [...s.queue].filter(t => !parked.has(t.priority))
          .sort((a, b) => priorityRank(this.config, a.priority) - priorityRank(this.config, b.priority))[0];
        if (!pick) fail(`Only parked items remain (${this.config.parkedPriorities.join(', ')}). Start one on purpose with next <id>.`);
        this.focus({...pick, startTree: tree, needsReview: false, owner: context.owner ?? '', updatedAt: nowIso()});
        this.note('started', this.state);
        break;
      }
      case 'queue': {
        if (!value) fail('queue needs the follow-up as its value.');
        const {title, notes} = titleOf(value);
        const item = {...emptyTask(title, '', context.priority ? level(context.priority) : this.config.defaultPriority), notes: context.notes ?? notes, status: 'queued' as const,
          project: (context.project ?? '').slice(0, 64), origin: context.origin ? readOrigin(context.origin) : null};
        s.queue.push(item);
        this.note('created', item);
        break;
      }
      case 'priority': {
        // "<id> <level>": change a task's priority. Only the user (or an approved request from the board).
        userOnly('priority');
        const [id, wanted = ''] = value.split(/\s+/);
        const hit = this.find(id);
        const next = level(wanted);
        const from = hit.task.priority;
        hit.task.priority = next;
        hit.task.updatedAt = nowIso();
        if (from !== next) this.note('priority', hit.task, {detail: `${from} -> ${next}`});
        break;
      }
      case 'note': {
        userOnly('note');
        const [id, ...rest] = value.split(/\s+/);
        const hit = this.find(id);
        const body = rest.join(' ').trim();
        hit.task.notes = body;
        hit.task.updatedAt = nowIso();
        break;
      }
      case 'move': {
        // "<id> <position>": reorder within the queue (1 = first).
        userOnly('move');
        const [id, where = ''] = value.split(/\s+/);
        const hit = this.find(id);
        if (hit.where !== 'queue') fail('Only a queued task can be reordered.');
        const position = Number(where);
        if (!Number.isSafeInteger(position) || position < 1) fail('move needs a position of 1 or more.');
        const [moved] = s.queue.splice(hit.index, 1);
        s.queue.splice(Math.min(position, s.queue.length + 1) - 1, 0, moved);
        break;
      }
      case 'plan': case 'question': case 'decision': case 'evidence': {
        const target = !context.taskId || context.taskId === s.id ? s : s.paused.find(t => t.id === context.taskId);
        if (!target?.task) throw new Error('The task is no longer open. No evidence was recorded.');
        if (!value) fail(`${action} needs a value.`);
        const key = ({decision: 'decisions', question: 'questions', plan: 'plan', evidence: 'evidence'} as const)[action];
        if (action === 'evidence') {
          // The label says whether the record is tied to the files as they were, and who ran the check.
          const label = `${context.ran ? 'ran' : 'noted'} ${tree ? `tree ${tree}` : 'no-tree'}`;
          target.evidence.push(`[${label}] ${value}`);
          target.evidenceTree = tree;
          if (context.ran) target.checksFailing = Boolean(context.failed);
          // A failing check takes a task back out of review: it is not ready to sign off any more.
          if (context.ran && context.failed) target.review = false;
          target.needsReview = false;
        } else target[key].push(value);
        target.updatedAt = nowIso();
        break;
      }
      case 'block':
        // The task is waiting for the person (a decision, access, an answer). manager-dave shows it under "Needs you".
        if (!s.task) fail('No active task to block.');
        if (!value) fail('block needs the reason the task is waiting for you.');
        s.blocked = value;
        s.blockedSince = nowIso();
        this.note('blocked', s, {detail: value});
        break;
      case 'unblock':
        if (!s.task) fail('No active task to unblock.');
        if (!s.blocked) fail('The task is not blocked.');
        s.blocked = '';
        s.blockedSince = '';
        this.note('unblocked', s);
        break;
      case 'done':
        if (!s.task) fail('No active task to finish.');
        if (s.review && !context.force) fail('The task is already waiting for sign-off. The user finishes it with /dave task signoff.');
        if (!s.evidence.length) fail('Cannot finish: no evidence is recorded. Run the checks and record the results first.');
        if (s.needsReview) fail('Cannot finish: the session was resumed, so record fresh evidence first. Re-run the checks.');
        if (s.checksFailing && !context.force) fail('Cannot finish: the last check failed. Fix the problem and run dave_check again.');
        if (s.evidenceTree && tree && s.evidenceTree !== tree && !context.force) {
          fail(`Cannot finish: files changed after the last evidence (tree ${s.evidenceTree}, now ${tree}). Re-run the checks and record fresh evidence.`);
        }
        if (this.config.signoff && !context.force) { s.review = true; s.updatedAt = nowIso(); this.note('review', s); break; }
        this.finish(context.force ? 'forced' : 'done');
        break;
      case 'signoff':
        // The person's sign-off (Definition of Done step 4). Never the model's.
        userOnly('signoff');
        if (!s.task || !s.review) fail('Nothing is waiting for sign-off. A task reaches review when /dave task done passes its gates.');
        this.finish('done');
        break;
      case 'drop':
        // Abandoning a task skips every gate, so only the user's slash command may do it (it sets `force`).
        userOnly('drop');
        if (!s.task) fail('No active task to drop.');
        this.finish('dropped');
        break;
      case 'finish': {
        // A tool finishing a task it queued itself (a signed board request; see board-inbox.ts). Never the model's,
        // never a task a person made, and never the focused one: that one ends with done and sign-off as usual.
        userOnly('finish');
        const hit = this.find(context.target ?? '');
        if (hit.where === 'focus') fail('That task is the one being worked on. It finishes with done and sign-off.');
        const origin = context.origin;
        if (!hit.task.origin || !origin || hit.task.origin.source !== origin.source) fail('Only the tool that queued a task may finish it this way.');
        const list = hit.where === 'queue' ? s.queue : hit.where === 'paused' ? s.paused : s.archived;
        const [ended] = list.splice(hit.index, 1);
        this.note('finished', ended, {outcome: 'done', checks: 'none', detail: `finished by ${origin.source}${value ? `: ${value}` : ''}`});
        break;
      }
      case 'worker': {
        // DAVE's own bookkeeping when a reviewer or writer starts or ends: {taskId, id, kind, state, branch?, worktree?}.
        userOnly('worker');
        let info: {taskId?: string} & Partial<WorkerRef>;
        try { info = JSON.parse(value); } catch { return fail('worker needs a JSON value.'); }
        const owner = [s as Task, ...s.paused, ...s.queue, ...s.archived].find(t => t.id && t.id === info.taskId);
        if (!owner || !info.id) break; // the task already ended: nothing to attach it to
        const known = owner.workers.find(w => w.id === info.id);
        const merged: WorkerRef = {id: info.id, kind: info.kind ?? known?.kind ?? 'review', state: info.state ?? known?.state ?? '', branch: info.branch ?? known?.branch ?? '', worktree: info.worktree ?? known?.worktree ?? ''};
        owner.workers = [...owner.workers.filter(w => w.id !== info.id), merged].slice(-MAX_WORKERS);
        if (merged.state !== known?.state) this.note('worker', owner, {detail: `${merged.kind} ${merged.id} ${merged.state}`});
        break;
      }
      default:
        fail(`Unknown action "${action}". Use one of: ${ACTIONS.join(', ')}.`);
    }
    this.stamp();
    if (this.state.task && action !== 'status' && action !== 'limit') this.state.updatedAt = nowIso();
    return JSON.stringify({...this.state, workInProgress: capacity(this.state)}, null, 2);
  }
}
