import test from 'node:test';
import assert from 'node:assert/strict';
import {activityBoard, SPINNER} from '../.pi/lib/activity.ts';

const theme = {fg: (_t, s) => s, bold: s => s, underline: s => s};

test('a running request shows an animated line until it settles, even when it fails', async () => {
  const board = activityBoard('guard-activity');
  let widget, renders = 0;
  const ctx = {hasUI: true, mode: 'tui', ui: {setStatus() {}, setWidget: (key, factory) => {
    widget = factory && factory({requestRender: () => renders++}, theme);
  }}};
  let finish;
  const running = board.run(ctx, 'judge clef · checking "rm x"', () => new Promise(r => { finish = r; }), 30_000);
  const [line] = widget.render(80);
  assert.ok(SPINNER.includes([...line][0]), line);
  assert.match(line, /judge clef · checking "rm x" · 0s \(up to 30s\)/);
  await new Promise(r => setTimeout(r, 200));
  assert.ok(renders >= 2, 'it animates');
  finish('done');
  assert.equal(await running, 'done');
  assert.equal(widget, undefined, 'cleared once nothing is running');

  await assert.rejects(board.run(ctx, 'explain', async () => { throw new Error('boom'); }), /boom/);
  assert.equal(widget, undefined, 'cleared after a failure too');
});

test('hosts without the terminal UI get a footer status, and no UI gets nothing', async () => {
  const board = activityBoard('guard-activity');
  const statuses = [];
  const rpc = {hasUI: true, mode: 'rpc', ui: {setStatus: (key, text) => statuses.push(text), setWidget() { throw new Error('no widgets'); }}};
  await board.run(rpc, 'explain', async () => 'ok');
  assert.deepEqual(statuses, ['explain…', undefined]);
  assert.equal(await board.run({hasUI: false, ui: {}}, 'judge', async () => 7), 7);
});
