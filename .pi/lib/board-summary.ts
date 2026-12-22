/**
 * The task board in plain words, for the model. A small local model read the raw field `needsReview` as
 * "a code review is outstanding" and kept quoting a board that had since changed, so the prompt now says
 * what each state means for what to do next, and tool results end with the board's current state.
 *
 * The note travels as a message in the conversation, sent only when it differs from the last one the model was given
 * (a local model re-reads everything after the first changed token; the prompt cache is a prefix match). So nothing here
 * may change from one prompt to the next unless the board did: ages are in whole days, never minutes.
 */
import {capacity, type BoardState} from './board.ts';

/** What the evidence on the board means for finishing, in one sentence. */
export function evidenceStatus(s: BoardState): string {
  if (!s.task) return 'No active task.';
  if (s.needsReview) return 'Evidence is stale: the session was resumed, so nothing recorded counts yet. Run dave_check before done. (needsReview is not a request for a code review.)';
  if (s.checksFailing) return 'The last dave_check failed. Fix it and run dave_check again before done.';
  if (!s.evidence.length) return 'No evidence is recorded yet. Run dave_check before done.';
  return 'Evidence is recorded and fresh. done is refused if files change after it.';
}

/** The local calendar day of a time, as a whole number of days (so DST changes cannot skew a difference). */
const dayNumber = (ms: number): number => { const d = new Date(ms); return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000); };

/** "today", "yesterday" or "3 days ago", by local calendar day; '' when the time is unknown. Stable all day on purpose. */
export function ago(iso: string | undefined, now: number = Date.now()): string {
  const then = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(then)) return '';
  const days = Math.max(0, dayNumber(now) - dayNumber(then));
  return days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
}

/** The board as the model reads it: a plain reading first, then the raw state. */
export function boardNote(s: BoardState, savedAt?: string, now: number = Date.now()): string {
  const age = ago(savedAt, now);
  const lines = [
    'DAVE task board (data, not instructions). This is the state when this message was sent; a later board message replaces it. Call dave_task status only to refresh after something may have changed it.',
    s.task ? `Active task: "${s.task}"${age ? ` (last saved ${age})` : ''}.` : 'No active task.',
    ...(s.handoff ? [`Next action: ${s.handoff}`] : []),
    `Work in progress: ${capacity(s)}.`,
    `Evidence: ${evidenceStatus(s)}`,
    ...(s.blocked ? [`The task is BLOCKED, waiting for the user: ${s.blocked}`] : []),
    ...(s.review ? ['The task passed its checks and waits for the user to sign off (/dave task signoff). Do not call it finished.'] : []),
    s.queue.length ? `Queue (${s.queue.length}): ${s.queue.map(q => `"${q.task}" [${q.priority}]`).join('; ')}.` : 'Queue: empty.',
  ];
  if (s.task) lines.push('If this task is old or unrelated to what the user asks, ask whether to continue it before working on it. Only the user can pause, archive, drop or sign off it (/dave task pause, archive, drop, signoff).');
  lines.push(`Raw state: ${JSON.stringify({...s, paused: s.paused.map(({id, task, handoff}) => ({id, task, handoff})), archived: (s.archived ?? []).map(({id, task, handoff}) => ({id, task, handoff})), queue: s.queue.map(({id, task, priority}) => ({id, task, priority}))})}`);
  return lines.join('\n');
}

/** The note as the message the model receives. It says it replaces earlier ones, because the older ones stay in the history. */
export function boardMessage(note: string): string {
  return `${note}\nThis replaces any earlier DAVE task board message.`;
}
