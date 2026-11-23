import {createHash, randomUUID} from 'node:crypto';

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
};

/** `archived` holds tasks set aside as finished-for-now: kept whole, not counted against the limit, reopened with resume. */
export type BoardState = Task & {queue: string[]; paused: Task[]; archived: Task[]; limit: number};

function emptyTask(task = '', startTree = ''): Task {
  return {task, id: task ? randomUUID() : '', handoff: '', evidence: [], decisions: [], plan: [], questions: [],
    needsReview: false, startTree, evidenceTree: '', checksFailing: false};
}

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string');
const validLimit = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** Validate persisted data and assign the same identity to every reader of a legacy task. */
function readTask(raw: unknown, legacy: boolean): Task | undefined {
  if (!raw || typeof raw !== 'object') return;
  const s = raw as Partial<Task>;
  if (typeof s.task !== 'string' || !strings(s.evidence) || !strings(s.decisions)) return;
  if (!legacy && (typeof s.id !== 'string' || Boolean(s.task) !== Boolean(s.id))) return;
  const startTree = typeof s.startTree === 'string' ? s.startTree : '';
  const id = legacy && s.task ? createHash('sha256').update(JSON.stringify([s.task, startTree])).digest('hex').slice(0, 16) : s.id || '';
  return {task: s.task, id, handoff: typeof s.handoff === 'string' ? s.handoff : '',
    evidence: [...s.evidence], decisions: [...s.decisions], plan: strings(s.plan) ? [...s.plan] : [],
    questions: strings(s.questions) ? [...s.questions] : [], startTree,
    evidenceTree: typeof s.evidenceTree === 'string' ? s.evidenceTree : '', checksFailing: s.checksFailing === true,
    needsReview: Boolean(s.task)};
}

/** The open task count excludes unstarted queue entries. */
export function capacity(s: BoardState): string {
  const open = Number(Boolean(s.task)) + s.paused.length;
  return `${open}/${s.limit} tasks open${open > s.limit ? ' (above soft limit)' : ''}`;
}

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
  /** Skip the freshness and failing-check gates on done. Only the human's slash command sets this. */
  force?: boolean;
};

/** Actions that read or stamp the tree fingerprint, so callers only pay for git when needed. */
export const TREE_ACTIONS: readonly string[] = ['start', 'switch', 'next', 'evidence', 'done'];

const MAX_RECORD = 16000;
/** What the model's dave_task tool may send. pause, archive and drop are the user's slash commands only. */
export const ACTIONS = ['status', 'switch', 'resume', 'handoff', 'limit', 'reload', 'start', 'next', 'queue', 'plan', 'question', 'decision', 'evidence', 'done'];

/** One-line label for a task in an error message. */
const brief = (text: string): string => (text.length > 60 ? `${text.slice(0, 57)}...` : text);

export class TaskBoard {
  state: BoardState = this.empty();

  /** Return a new empty board without sharing mutable arrays. */
  empty(): BoardState {
    return {...emptyTask(), queue: [], paused: [], archived: [], limit: 2};
  }

  restore(records: unknown[]): boolean {
    this.state = this.empty();
    let valid = false;
    for (const raw of records) {
      if (!raw || typeof raw !== 'object') continue;
      const s = raw as Partial<BoardState>;
      if (!strings(s.queue)) continue;
      const legacy = !('paused' in s || 'id' in s || 'limit' in s);
      const task = readTask(s, legacy);
      if (!task || (!legacy && (!Array.isArray(s.paused) || !validLimit(s.limit)))) continue;
      const paused = (s.paused ?? []).map(item => readTask(item, false));
      if (!paused.every((item): item is Task => Boolean(item?.id))) continue;
      // Boards saved before archiving have no `archived` list; a malformed one refuses the whole record.
      const archived = (s.archived ?? []).map(item => readTask(item, false));
      if (!archived.every((item): item is Task => Boolean(item?.id))) continue;
      const ids = [...paused, ...archived].map(item => item.id);
      if (new Set(ids).size !== ids.length || ids.includes(task.id)) continue;
      this.state = {...task, queue: [...s.queue], paused, archived, limit: s.limit ?? 2};
      valid = true;
    }
    return valid;
  }

  /** Exchange focus without copying board-level settings into the paused task. */
  focus(next: Task, handoff?: string): void {
    const {queue, paused, archived, limit, ...previous} = this.state;
    const others = paused.filter(t => t.id !== next.id);
    if (previous.id && previous.id !== next.id) others.push({...previous, handoff: handoff ?? previous.handoff});
    this.state = {...next, queue, paused: others, archived: archived.filter(t => t.id !== next.id), limit};
  }

  /** Apply a bounded task transition, throwing before mutation on invalid input. */
  apply(action: string, value = '', context: ApplyContext = {}): string {
    value = value.trim();
    if (value.length > MAX_RECORD || (context.handoff?.length ?? 0) > MAX_RECORD) throw new Error(`Record exceeds ${MAX_RECORD} characters.`);
    const s = this.state;
    const tree = context.tree ?? '';
    const fail = (why: string): never => { throw new Error(why); };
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
        this.focus({...next, needsReview: true}, context.handoff);
        break;
      }
      case 'switch':
        if (!value) fail('switch needs the goal of the new task.');
        this.focus(emptyTask(value, tree), context.handoff);
        break;
      case 'pause':
        // Sets the focused task aside whole, with its next action, so nothing is lost. Resume returns to it.
        if (!context.force) fail('pause is only available to the user, with /dave pause.');
        if (!s.task) fail('No active task to pause.');
        this.focus(emptyTask(), value || undefined);
        break;
      case 'archive': {
        // Finished-for-now: kept whole in the archive, off the open-task count. Resume reopens it.
        if (!context.force) fail('archive is only available to the user, with /dave archive.');
        if (!s.task) fail('No active task to archive.');
        const {queue, paused, archived, limit, ...task} = s;
        this.state = {...emptyTask(), queue, paused, archived: [...archived, {...task, handoff: value || task.handoff}], limit};
        break;
      }
      case 'handoff':
        if (!s.task || !value) fail('handoff needs a focused task and its next action.');
        s.handoff = value;
        break;
      case 'start':
        if (!value) fail('start needs the goal of the task as its value.');
        if (s.task) fail(`A task is already active ("${brief(s.task)}"). Use switch to start an interruption, or queue to save it for later.`);
        this.focus(emptyTask(value, tree));
        break;
      case 'next':
        if (s.task) fail(`A task is already active ("${brief(s.task)}"). Finish it with done first.`);
        if (!s.queue.length) fail('The queue is empty. Use start with a goal, or queue to add one.');
        this.focus(emptyTask(s.queue.shift()!, tree));
        break;
      case 'queue':
        if (!value) fail('queue needs the follow-up as its value.');
        s.queue.push(value);
        break;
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
          target.needsReview = false;
        } else target[key].push(value);
        break;
      }
      case 'done':
        if (!s.task) fail('No active task to finish.');
        if (!s.evidence.length) fail('Cannot finish: no evidence is recorded. Run the checks and record the results first.');
        if (s.needsReview) fail('Cannot finish: the session was resumed, so record fresh evidence first. Re-run the checks.');
        if (s.checksFailing && !context.force) fail('Cannot finish: the last check failed. Fix the problem and run dave_check again.');
        if (s.evidenceTree && tree && s.evidenceTree !== tree && !context.force) {
          fail(`Cannot finish: files changed after the last evidence (tree ${s.evidenceTree}, now ${tree}). Re-run the checks and record fresh evidence.`);
        }
        this.state = {...s, ...emptyTask()};
        break;
      case 'drop':
        // Abandoning a task skips every gate, so only the user's slash command may do it (it sets `force`).
        if (!context.force) fail('drop is only available to the user, with /dave drop.');
        if (!s.task) fail('No active task to drop.');
        this.state = {...s, ...emptyTask()};
        break;
      default:
        fail(`Unknown action "${action}". Use one of: ${ACTIONS.join(', ')}.`);
    }
    return JSON.stringify({...this.state, workInProgress: capacity(this.state)}, null, 2);
  }
}
