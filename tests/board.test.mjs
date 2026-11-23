import test from 'node:test';
import assert from 'node:assert/strict';
import {TaskBoard} from '../.pi/lib/board.ts';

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
  assert.deepEqual(board.state.queue, ['Review']);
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
