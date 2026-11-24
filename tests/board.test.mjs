import test from 'node:test';
import assert from 'node:assert/strict';
import {TaskBoard} from '../.pi/lib/board.ts';
import {DEFAULT_BOARD_CONFIG, mergeBoardConfig} from '../.pi/lib/board-config.ts';

test('resume preserves plans but invalidates completion evidence', () => {
  const board = new TaskBoard();
  board.apply('start', 'Fix parser');
  board.apply('plan', 'Reproduce then fix');
  board.apply('evidence', 'Tests passed');
  const saved = structuredClone(board.state);
  board.restore([saved]);
  assert.throws(() => board.apply('done'), /fresh evidence/);
  board.apply('decision', 'Recheck current checkout');
  assert.deepEqual(saved.decisions, []);
  assert.deepEqual(board.state.plan, ['Reproduce then fix']);
  board.apply('evidence', 'Reran tests successfully');
  board.apply('done');
  assert.equal(board.state.status, 'review'); // passing gates park the task until the user signs off
  board.apply('signoff', '', {force: true});
  assert.equal(board.state.task, '');
});
test('queue advances explicitly and corrupt records do not overwrite valid state', () => {
  const board = new TaskBoard();
  board.apply('queue', 'Review');
  board.apply('next');
  board.restore([structuredClone(board.state), {task: 12}]);
  assert.equal(board.state.task, 'Review');
  assert.throws(() => board.apply('next'));
});

test('done is refused when files changed after the evidence, or the last check failed', () => {
  const board = new TaskBoard();
  board.apply('start', 'Fix parser', {tree: 'aaa'});
  board.apply('evidence', 'unit tests -> exit 0', {tree: 'aaa', ran: true});
  assert.match(board.state.evidence[0], /^\[ran tree aaa\]/);
  assert.throws(() => board.apply('done', '', {tree: 'bbb'}), /files changed after the last evidence/);
  board.apply('evidence', 'unit tests -> exit 1', {tree: 'aaa', ran: true, failed: true});
  assert.throws(() => board.apply('done', '', {tree: 'aaa'}), /last check failed/);
  board.apply('done', '', {tree: 'bbb', force: true}); // only the human's slash command sets force
  assert.equal(board.state.task, '');
});

test('drop abandons a task but only when the user asks; the model cannot use it to skip the gates', () => {
  const board = new TaskBoard();
  board.apply('start', 'Fix parser');
  board.apply('queue', 'Review');
  assert.throws(() => board.apply('drop'), /only available to the user/);
  board.apply('drop', '', {force: true});
  assert.equal(board.state.task, '');
  assert.deepEqual(board.state.queue.map(t => t.task), ['Review']);
});

test('pause and archive keep the whole task and resume returns it; the model cannot send them', () => {
  const board = new TaskBoard();
  board.apply('start', 'Fix parser');
  board.apply('decision', 'use a PEG grammar');
  assert.throws(() => board.apply('pause'), /only available to the user/);
  assert.throws(() => board.apply('archive'), /only available to the user/);
  board.apply('pause', 'start at the lexer', {force: true});
  assert.equal(board.state.task, '');
  assert.equal(board.state.paused[0].handoff, 'start at the lexer');
  const id = board.state.paused[0].id;
  board.apply('resume', id);
  board.apply('archive', '', {force: true});
  assert.deepEqual([board.state.paused.length, board.state.archived.length, board.state.archived[0].decisions], [0, 1, ['use a PEG grammar']]);
  board.apply('resume', id);
  assert.equal(board.state.task, 'Fix parser');
  assert.equal(board.state.archived.length, 0);
});

test('done waits in review for the user to sign off; the model cannot sign off, and signoff can be turned off', () => {
  const board = new TaskBoard();
  board.apply('start', 'Fix parser');
  board.apply('evidence', 'tests -> exit 0', {ran: true});
  board.apply('done');
  assert.equal(board.state.status, 'review');
  assert.throws(() => board.apply('done'), /waiting for sign-off/);
  assert.throws(() => board.apply('signoff'), /only available to the user/);
  board.apply('signoff', '', {force: true});
  assert.deepEqual([board.state.task, board.events.at(-1).type, board.events.at(-1).outcome], ['', 'finished', 'done']);

  const direct = new TaskBoard();
  direct.config = mergeBoardConfig(DEFAULT_BOARD_CONFIG, {signoff: false});
  direct.apply('start', 'Small fix');
  direct.apply('evidence', 'tests -> exit 0', {ran: true});
  direct.apply('done');
  assert.equal(direct.state.task, '');
});

test('priorities come from config; next takes the most urgent and skips parked levels unless named', () => {
  const board = new TaskBoard();
  board.apply('queue', 'Someday');
  board.apply('queue', 'Normal job');
  board.apply('queue', 'Urgent job', {priority: 'high'});
  const someday = board.state.queue[0];
  board.apply('priority', `${someday.id} backlog`, {force: true});
  assert.throws(() => board.apply('priority', `${someday.id} urgent`, {force: true}), /Unknown priority/);
  board.apply('next');
  assert.equal(board.state.task, 'Urgent job');
  board.apply('drop', '', {force: true});
  board.apply('next');
  assert.equal(board.state.task, 'Normal job');
  board.apply('drop', '', {force: true});
  assert.throws(() => board.apply('next'), /Only parked items remain/);
  board.apply('next', someday.id); // starting a parked item on purpose is allowed
  assert.equal(board.state.task, 'Someday');

  const custom = mergeBoardConfig(DEFAULT_BOARD_CONFIG, {priorities: ['P0', 'P1', 'P2'], defaultPriority: 'p1', parkedPriorities: ['backlog', 'p2']});
  assert.deepEqual([custom.priorities, custom.defaultPriority, custom.parkedPriorities], [['p0', 'p1', 'p2'], 'p1', ['p2']]);
  assert.equal(mergeBoardConfig(DEFAULT_BOARD_CONFIG, {priorities: 'nonsense'}).priorities.length, 4); // a bad value keeps the default
});

test('old boards load: queue strings become tasks with stable ids, long text moves to notes', () => {
  const long = 'Review the contrast audit. ' + 'Plan followed. '.repeat(30);
  const old = {task: '', id: '', queue: ['Short job', long], paused: [], limit: 2, handoff: '', evidence: [], decisions: [], plan: [], questions: [], needsReview: false, startTree: '', evidenceTree: '', checksFailing: false};
  const first = new TaskBoard(); assert.ok(first.restore([old]));
  const again = new TaskBoard(); again.restore([old]);
  assert.deepEqual(first.state.queue.map(t => t.id), again.state.queue.map(t => t.id));
  assert.deepEqual([first.state.queue[0].task, first.state.queue[0].status, first.state.queue[0].priority], ['Short job', 'queued', 'normal']);
  assert.equal(first.state.queue[1].task, 'Review the contrast audit.');
  assert.equal(first.state.queue[1].notes, long.trim());
});

test('block, events and workers: a block shows as status, workers attach to their task, endings are recorded', () => {
  const board = new TaskBoard();
  board.apply('start', 'Fix parser');
  board.apply('block', 'need the API key');
  assert.equal(board.state.status, 'blocked');
  board.apply('unblock');
  const id = board.state.id;
  board.apply('worker', JSON.stringify({taskId: id, id: 'w1', kind: 'implement', state: 'awaiting-review', branch: 'dave/worker-w1', worktree: '/x'}), {force: true});
  assert.deepEqual(board.state.workers.map(w => [w.id, w.state]), [['w1', 'awaiting-review']]);
  board.apply('worker', JSON.stringify({taskId: 'gone', id: 'w2'}), {force: true}); // a task that already ended: ignored
  board.apply('drop', '', {force: true});
  assert.deepEqual([board.events[0].type, board.events[0].outcome, board.events[0].checks], ['finished', 'dropped', 'none']);
});
