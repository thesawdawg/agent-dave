/**
 * The cards behind /dave: the command overview, the task board as a readable report, a refusal as a red card, and a
 * check run as a list of PASS/FAIL rows. The task cards are built from the board's state, never from the JSON the model's tool returns.
 *
 * Colour is never the only signal: each badge is a word (FRESH, STALE, FAILING, RAN, PASS, FAIL...) with its own glyph.
 */
import type {BlockedCard} from './blocked-card.ts';
import {capacity, type BoardState} from './board.ts';
import {ago, evidenceStatus} from './board-summary.ts';
import type {CardRow, CardSection} from './question-card.ts';

/** `[ran tree 3a071cd18d84] ...` or `[noted no-tree] ...`: who recorded it, against which files. */
const EVIDENCE = /^\[(ran|noted) (?:tree ([0-9a-f]+)|no-tree)\]\s*/;
/** The newest evidence lines shown; older ones are counted, not listed. */
const MAX_EVIDENCE = 8;

/** The board's evidence state as a badge, and the sentence that says what to do about it. */
function evidenceBadge(s: BoardState): Pick<CardRow, 'badge' | 'tone'> {
  if (!s.task) return {badge: 'NO TASK', tone: 'muted'};
  if (s.checksFailing) return {badge: 'FAILING', tone: 'bad'};
  if (s.needsReview || !s.evidence.length) return {badge: 'STALE', tone: 'warn'};
  return {badge: 'FRESH', tone: 'good'};
}

const numbered = (items: string[], badge: Pick<CardRow, 'badge' | 'tone'> = {}): CardRow[] => items.map((text, i) => ({...badge, label: String(i + 1), text}));

/** What the headline of the card says for each action that changed the board. */
const HEADLINE: Record<string, string> = {
  switch: 'Task switched', resume: 'Task resumed', reload: 'Project board reloaded', limit: 'Open task limit updated', handoff: 'Next action saved',
  status: 'Task board', start: 'Task started', next: 'Started the next task from the queue', queue: 'Queued', plan: 'Plan updated', question: 'Question noted',
  decision: 'Decision noted', evidence: 'Evidence recorded', done: 'Task finished', signoff: 'Task signed off', block: 'Task blocked', unblock: 'Task unblocked',
  priority: 'Priority changed', note: 'Note saved', move: 'Queue reordered', config: 'Board settings', pause: 'Task paused', archive: 'Task archived', drop: 'Task dropped', check: 'Checks run',
};

/** `/dave task` and every action that changes the board: the whole board, grouped, with the action named in the title. */
export function boardCard(s: BoardState, options: {action?: string; savedAt?: string; now?: number} = {}): BlockedCard {
  const action = options.action ?? 'status';
  const state = evidenceBadge(s);
  const age = ago(options.savedAt, options.now);
  const sections: CardSection[] = [{heading: 'Evidence', rows: [{...state, text: evidenceStatus(s)}]}];
  if (s.handoff) sections.unshift({heading: 'Next action', rows: [{text: s.handoff}]});
  if (s.blocked) sections.unshift({heading: 'Waiting for you', rows: [{badge: 'BLOCKED', tone: 'bad', text: s.blocked}]});
  if (s.review) sections.unshift({heading: 'Ready for sign-off', rows: [{badge: 'REVIEW', tone: 'good', text: 'Checks passed. /dave task signoff finishes it; new failing evidence takes it back.'}]});
  // Open questions come first and in the warning colour: they are the part of the board that is waiting for the person.
  if (s.questions.length) sections.unshift({heading: `? Questions for you (${s.questions.length}) · answer them in chat`, tone: 'warn', rows: numbered(s.questions, {badge: 'OPEN', tone: 'warn'})});
  if (s.workers?.length) sections.push({heading: `Workers (${s.workers.length})`, rows: s.workers.map(w => ({label: w.id.slice(0, 8), badge: w.kind, text: w.state, sub: w.branch || undefined}))});
  if (s.paused?.length) sections.push({heading: 'Paused · /dave task resume <id>', rows: s.paused.map(t => ({
    label: t.id, text: t.task, sub: t.handoff || undefined,
  }))});
  if (s.archived?.length) sections.push({heading: 'Archived · /dave task resume <id> reopens', rows: s.archived.map(t => ({
    label: t.id, text: t.task, sub: t.handoff || undefined,
  }))});
  if (s.limit) sections.push({heading: 'Work in progress', rows: [{text: capacity(s), tone: s.paused.length + Number(Boolean(s.task)) > s.limit ? 'warn' : 'muted'}]});
  if (s.plan.length) sections.push({heading: `Plan (${s.plan.length})`, rows: numbered(s.plan)});
  if (s.decisions.length) sections.push({heading: `Decisions (${s.decisions.length})`, rows: numbered(s.decisions, {badge: 'DECIDED', tone: 'info'})});
  if (s.evidence.length) {
    const shown = s.evidence.slice(-MAX_EVIDENCE);
    const rows: CardRow[] = shown.map((line) => {
      const m = EVIDENCE.exec(line);
      return {badge: m?.[1] === 'ran' ? 'RAN' : 'NOTED', tone: m?.[1] === 'ran' ? 'good' as const : 'muted' as const, label: m?.[2] ?? '', text: line.replace(EVIDENCE, '')};
    });
    if (s.evidence.length > shown.length) rows.unshift({text: `… ${s.evidence.length - shown.length} earlier`});
    sections.push({heading: `Evidence recorded (${s.evidence.length}) · RAN means DAVE ran the check itself`, rows});
  }
  if (s.queue.length) sections.push({heading: `Queue (${s.queue.length}) · /dave task next starts the most urgent`, rows: s.queue.map((t, i) => ({
    label: t.id.slice(0, 8), badge: t.priority, tone: t.priority === 'high' ? 'warn' as const : 'muted' as const, text: `${i + 1}. ${t.task}`, sub: t.notes ? t.notes.split('\n')[0].slice(0, 100) : undefined,
  }))});
  return {
    title: `DAVE · ${HEADLINE[action]?.toLowerCase() ?? action}`,
    tone: s.checksFailing ? 'never' : s.task && state.badge === 'STALE' ? 'ask' : 'info',
    lead: s.task ? `Active task [${s.priority}]: ${s.task}${age ? ` (last saved ${age})` : ''}` : s.paused?.length ? 'No active task. /dave task resume <id> returns to paused work.' : s.queue.length ? 'No active task. /dave task next starts the first one in the queue.' : 'No active task. /dave task start <goal> begins one.',
    sections,
    note: 'Under /dave task: switch <goal> · pause · archive · resume <id> · limit <n> · start|next|queue|plan|question|decision|evidence <text> · check · done · done force · drop',
  };
}

/** What /dave shows on its own, or after a first word it does not know. */
export function overviewCard(commands: readonly {name: string; help: string}[], unknown = ''): BlockedCard {
  return {
    title: 'DAVE · commands', tone: unknown ? 'ask' : 'info',
    lead: unknown ? `Unknown command "/dave ${unknown}". Nothing was changed.` : 'Type a command, or press Tab after /dave to browse.',
    sections: [{heading: 'Commands', rows: commands.map(({name, help}) => ({label: `/dave ${name}`, text: help}))}],
  };
}

/** A board action the board refused, in plain words, as a red card. */
export function refusalCard(action: string, message: string): BlockedCard {
  return {
    title: `DAVE · ${action} refused`, tone: 'never', lead: message,
    sections: [{heading: 'What now', rows: [{badge: 'NOTE', tone: 'info', text: 'Nothing was changed. /dave task shows the board as it is.'}]}],
  };
}

/** The text a check run returns (`PASS cmd -> exit 0 ...`, `FAIL ...` plus output, then a summary), as rows. */
export function checkCard(result: string, s: BoardState): BlockedCard {
  const parts = result.split('\n\n');
  const rows: CardRow[] = [];
  const rest: string[] = [];
  for (const part of parts) {
    const m = /^(PASS|FAIL) ([\s\S]*)$/.exec(part);
    if (!m) { rest.push(part); continue; }
    const [first = '', ...output] = m[2].split('\n');
    const [command, ...tail] = first.split(' -> ');
    const sub = [tail.join(' -> '), ...output.slice(-6)].filter(Boolean).join('\n');
    rows.push({badge: m[1], tone: m[1] === 'PASS' ? 'good' : 'bad', text: command, sub});
  }
  const failed = rows.some((r) => r.badge === 'FAIL');
  const summary = rest.find((p) => /checks? (passed|failed)/.test(p)) ?? '';
  return {
    title: 'DAVE · checks run', tone: failed ? 'never' : 'info', lead: summary || 'Checks finished.',
    sections: [{heading: 'Checks', rows}, {heading: 'Board now', rows: [{...evidenceBadge(s), text: evidenceStatus(s)}]}],
  };
}
