/** Serializable task state; permissions and running processes are never restored. */
export type BoardState = {
  task: string; queue: string[]; evidence: string[]; decisions: string[];
  plan: string[]; questions: string[]; needsReview: boolean;
  /** Fingerprint of the working tree when the task started ('' = unknown). */
  startTree: string;
  /** Fingerprint of the working tree when the latest evidence was recorded ('' = none or unknown). */
  evidenceTree: string;
  /** True while the latest check DAVE ran itself (dave_check) failed. Cleared by a passing run. */
  checksFailing: boolean;
};

/** What the caller knows about the working tree when it applies an action. */
export type ApplyContext = {
  /** Current tree fingerprint, or '' when unavailable (not a git repo, no folder). */
  tree?: string;
  /** True when DAVE ran the command itself (dave_check) rather than the model describing a result. */
  ran?: boolean;
  /** With `ran`: the check failed. */
  failed?: boolean;
  /** Skip the freshness and failing-check gates on done. Only the human's slash command sets this. */
  force?: boolean;
};

/** Actions that read or stamp the tree fingerprint, so callers only pay for git when needed. */
export const TREE_ACTIONS: readonly string[] = ['start', 'next', 'evidence', 'done'];

const MAX_RECORD = 16000;
const ACTIONS = ['status', 'start', 'next', 'queue', 'plan', 'question', 'decision', 'evidence', 'done'];

/** One-line label for a task in an error message. */
const brief = (text: string): string => (text.length > 60 ? `${text.slice(0, 57)}...` : text);

export class TaskBoard {
  state: BoardState = this.empty();

  /** Return a new empty board without sharing mutable arrays. */
  empty(): BoardState {
    return {task: '', queue: [], evidence: [], decisions: [], plan: [], questions: [], needsReview: false, startTree: '', evidenceTree: '', checksFailing: false};
  }

  /** Restore only valid records; require fresh verification after every resume. */
  restore(records: unknown[]): void {
    this.state = this.empty();
    for (const record of records) {
      if (!record || typeof record !== 'object') continue;
      const data = record as Partial<BoardState>;
      if (typeof data.task !== 'string' || !['queue', 'evidence', 'decisions'].every(key =>
        Array.isArray(data[key as keyof BoardState]) && (data[key as keyof BoardState] as unknown[]).every(v => typeof v === 'string'))) continue;
      this.state = {...this.empty(), task: data.task, queue: [...data.queue!], evidence: [...data.evidence!], decisions: [...data.decisions!]};
      for (const key of ['plan', 'questions'] as const) {
        if (Array.isArray(data[key]) && data[key]!.every(v => typeof v === 'string')) this.state[key] = [...data[key]!];
      }
      for (const key of ['startTree', 'evidenceTree'] as const) {
        if (typeof data[key] === 'string') this.state[key] = data[key]!;
      }
      if (typeof data.checksFailing === 'boolean') this.state.checksFailing = data.checksFailing;
      this.state.needsReview = Boolean(data.task);
    }
  }

  /** Apply a bounded task transition, throwing before mutation on invalid input. */
  apply(action: string, value = '', context: ApplyContext = {}): string {
    value = value.trim();
    if (value.length > MAX_RECORD) throw new Error(`Record exceeds ${MAX_RECORD} characters.`);
    const s = this.state;
    const tree = context.tree ?? '';
    const fail = (why: string): never => { throw new Error(why); };
    switch (action) {
      case 'status':
        return JSON.stringify(s, null, 2);
      case 'start':
        if (!value) fail('start needs the goal of the task as its value.');
        if (s.task) fail(`A task is already active ("${brief(s.task)}"). Finish it with done, or add the new one with queue.`);
        this.state = {...this.empty(), queue: s.queue, task: value, startTree: tree};
        break;
      case 'next':
        if (s.task) fail(`A task is already active ("${brief(s.task)}"). Finish it with done first.`);
        if (!s.queue.length) fail('The queue is empty. Use start with a goal, or queue to add one.');
        this.state = {...this.empty(), task: s.queue[0], queue: s.queue.slice(1), startTree: tree};
        break;
      case 'queue':
        if (!value) fail('queue needs the follow-up as its value.');
        s.queue.push(value);
        break;
      case 'plan': case 'question': case 'decision': case 'evidence': {
        if (!s.task) fail(`No active task. Use start (or next) before ${action}.`);
        if (!value) fail(`${action} needs a value.`);
        const key = ({decision: 'decisions', question: 'questions', plan: 'plan', evidence: 'evidence'} as const)[action];
        if (action === 'evidence') {
          // The label says whether the record is tied to the files as they were, and who ran the check.
          const label = `${context.ran ? 'ran' : 'noted'} ${tree ? `tree ${tree}` : 'no-tree'}`;
          s.evidence.push(`[${label}] ${value}`);
          s.evidenceTree = tree;
          if (context.ran) s.checksFailing = Boolean(context.failed);
          s.needsReview = false;
        } else s[key].push(value);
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
        this.state = {...this.empty(), queue: s.queue};
        break;
      case 'drop':
        // Abandoning a task skips every gate, so only the user's slash command may do it (it sets `force`).
        if (!context.force) fail('drop is only available to the user, with /dave drop.');
        if (!s.task) fail('No active task to drop.');
        this.state = {...this.empty(), queue: s.queue};
        break;
      default:
        fail(`Unknown action "${action}". Use one of: ${ACTIONS.join(', ')}.`);
    }
    return JSON.stringify(this.state, null, 2);
  }
}
