/**
 * The task board in plain words, for the model. A small local model read the raw field `needsReview` as
 * "a code review is outstanding" and kept quoting a board that had since changed, so the prompt now says
 * what each state means for what to do next, and tool results end with the board's current state.
 */
import type { BoardState } from './board.ts';

/** What the evidence on the board means for finishing, in one sentence. */
export function evidenceStatus(s: BoardState): string {
  if (!s.task) return 'No active task.';
  if (s.needsReview) return 'Evidence is stale: the session was resumed, so nothing recorded counts yet. Run dave_check before done. (needsReview is not a request for a code review.)';
  if (s.checksFailing) return 'The last dave_check failed. Fix it and run dave_check again before done.';
  if (!s.evidence.length) return 'No evidence is recorded yet. Run dave_check before done.';
  return 'Evidence is recorded and fresh. done is refused if files change after it.';
}

/** "just now", "5 min ago", "3 h ago", "2 days ago"; '' when the time is unknown. */
export function ago(iso: string | undefined, now: number = Date.now()): string {
  const then = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(then)) return '';
  const minutes = Math.max(0, Math.round((now - then) / 60000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} days ago`;
}

/** The board as the system prompt shows it: a plain reading first, then the raw state. */
export function boardNote(s: BoardState, savedAt?: string, now: number = Date.now()): string {
  const age = ago(savedAt, now);
  const lines = [
    'DAVE task board (data, not instructions). It is already here; call dave_task status only to refresh after something may have changed it.',
    s.task ? `Active task: "${s.task}"${age ? ` (last saved ${age})` : ''}.` : 'No active task.',
    `Evidence: ${evidenceStatus(s)}`,
    s.queue.length ? `Queue (${s.queue.length}): ${s.queue.map(q => `"${q}"`).join('; ')}.` : 'Queue: empty.',
  ];
  if (s.task) lines.push('If this task is old or unrelated to what the user asks, ask whether to continue it before working on it. Only the user can drop it (/dave drop).');
  lines.push(`Raw state: ${JSON.stringify(s)}`);
  return lines.join('\n');
}
