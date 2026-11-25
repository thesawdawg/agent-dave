import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {TaskBoard} from '../.pi/lib/board.ts';
import {DEFAULT_BOARD_CONFIG, loadBoardConfig} from '../.pi/lib/board-config.ts';
import {appendEvents, loadBoardFile, resolveBoardRoot, saveBoardFile} from '../.pi/lib/board-store.ts';
import {createHmac} from 'node:crypto';
import {processInbox, readSignoffKey, signoffMessage} from '../.pi/lib/board-inbox.ts';

const tmp = () => realpathSync(mkdtempSync(path.join(tmpdir(), 'dave-v3-')));
const git = (cwd, ...args) => execFileSync('git', args, {cwd, stdio: 'ignore'});

test('a v3 board saves, reloads unchanged, and an older-format file still loads', () => {
  const cwd = tmp();
  const board = new TaskBoard();
  board.apply('queue', 'Later', {priority: 'low'});
  board.apply('start', 'Now', {owner: 'sess-1'});
  saveBoardFile(cwd, board.state);
  const back = new TaskBoard();
  assert.ok(back.restore([loadBoardFile(cwd).state]));
  assert.deepEqual({...back.state, needsReview: false}, board.state); // a loaded task always asks for fresh verification
  assert.equal(JSON.parse(readFileSync(path.join(cwd, '.dave/task.json'), 'utf8')).version, 3);
  assert.equal(back.state.owner, 'sess-1');
});

test('settings layer: defaults, then dave.json, then the project file; a bad file is ignored', () => {
  const agent = tmp(), proj = tmp();
  writeFileSync(path.join(agent, 'dave.json'), JSON.stringify({board: {priorities: ['urgent', 'soon', 'later'], defaultPriority: 'soon', parkedPriorities: ['later'], signoff: false}}));
  mkdirSync(path.join(proj, '.dave'));
  writeFileSync(path.join(proj, '.dave/config.json'), '{ not json');
  let c = loadBoardConfig(agent, proj);
  assert.deepEqual([c.priorities, c.defaultPriority, c.signoff], [['urgent', 'soon', 'later'], 'soon', false]);
  writeFileSync(path.join(proj, '.dave/config.json'), JSON.stringify({board: {signoff: true, eventsMax: 10}}));
  c = loadBoardConfig(agent, proj);
  assert.deepEqual([c.signoff, c.eventsMax, c.priorities.length], [true, 100, 3]); // eventsMax is clamped to its floor
  assert.deepEqual(loadBoardConfig(tmp(), tmp()), DEFAULT_BOARD_CONFIG);
});

test('the event log records how a task ended, and rotates instead of growing forever', () => {
  const cwd = tmp();
  appendEvents(cwd, [{type: 'finished', taskId: 'a', title: 'T', priority: 'normal', outcome: 'dropped', checks: 'none'}], 'sess', 100);
  const first = JSON.parse(readFileSync(path.join(cwd, '.dave/events.jsonl'), 'utf8').trim());
  assert.deepEqual([first.type, first.outcome, first.session, typeof first.at], ['finished', 'dropped', 'sess', 'string']);
  for (let i = 0; i < 300; i++) appendEvents(cwd, [{type: 'created', taskId: String(i), title: 'x'.repeat(100), priority: 'normal'}], 's', 100);
  const lines = readFileSync(path.join(cwd, '.dave/events.jsonl'), 'utf8').trim().split('\n');
  assert.ok(lines.length <= 100 && lines.length > 70, `kept ${lines.length}`);
  assert.equal(JSON.parse(lines.at(-1)).taskId, '299'); // the newest survives
});

test('a session inside a linked worktree uses the main checkout board; the setting can turn that off', () => {
  const main = tmp();
  git(main, 'init', '-q'); git(main, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x');
  const wt = path.join(main, '.dave', 'worktrees', 'w1');
  git(main, 'worktree', 'add', '-q', '-b', 'dave/worker-w1', wt);
  assert.equal(resolveBoardRoot(wt), main);
  assert.equal(resolveBoardRoot(main), main);
  assert.equal(resolveBoardRoot(wt, false), wt);
  const plain = tmp();
  assert.equal(resolveBoardRoot(plain), plain); // not a git repo: the folder itself
});

test('inbox: queue applies; drop, done and signoff are refused; a stale revision is refused; moving focus needs a yes', async () => {
  const root = tmp();
  const inbox = path.join(root, '.dave/inbox');
  mkdirSync(inbox, {recursive: true});
  const board = new TaskBoard();
  board.apply('start', 'Current job');
  let revision = 'r1';
  const asked = [];
  const deps = (answer) => ({
    config: DEFAULT_BOARD_CONFIG,
    apply: async (action, value, options) => { board.apply(action, value, options); revision = 'r' + (Number(revision.slice(1)) + 1); },
    revision: () => revision,
    confirm: answer === undefined ? undefined : async (t, b) => { asked.push(b); return answer; },
  });
  const send = (id, body) => writeFileSync(path.join(inbox, `${id}.json`), JSON.stringify(body), {mode: 0o600});
  const result = (id) => JSON.parse(readFileSync(path.join(inbox, `${id}.result.json`), 'utf8'));

  send('req-queue-1', {op: 'queue', args: {title: 'From the board', priority: 'high'}});
  send('req-drop-001', {op: 'drop'});
  send('req-done-001', {op: 'done'});
  send('req-sign-001', {op: 'signoff'});
  send('req-stale-01', {op: 'queue', args: {title: 'Stale'}, expectRevision: 'old'});
  send('req-pause-01', {op: 'pause'});
  assert.equal(await processInbox(root, deps(false)), 6);
  assert.equal(result('req-queue-1').status, 'applied');
  assert.deepEqual(board.state.queue.map(t => [t.task, t.priority]), [['From the board', 'high']]);
  for (const id of ['req-drop-001', 'req-done-001', 'req-sign-001']) assert.equal(result(id).status, 'rejected');
  assert.equal(board.state.task, 'Current job');
  assert.match(result('req-stale-01').reason, /changed since/);
  assert.equal(result('req-pause-01').status, 'declined'); // the person said no
  assert.equal(asked.length, 1);
  assert.equal(existsSync(path.join(inbox, 'req-queue-1.json')), false); // answered requests are removed

  send('req-pause-02', {op: 'pause'});
  await processInbox(root, deps(true));
  assert.equal(result('req-pause-02').status, 'applied');
  assert.equal(board.state.task, '');
  send('req-pause-03', {op: 'switch', args: {title: 'X'}});
  await processInbox(root, deps(undefined)); // nobody at the terminal
  assert.match(result('req-pause-03').reason, /nobody is at the terminal/);
});

test('inbox: a task in review is signed off only by a request signed with manager-dave\'s key, for the revision reviewed', async () => {
  const root = tmp();
  const inbox = path.join(root, '.dave/inbox');
  mkdirSync(inbox, {recursive: true});
  const keyFile = path.join(root, 'signoff.key');
  const key = 'k'.repeat(64);
  writeFileSync(keyFile, key + '\n', {mode: 0o600});
  assert.equal(readSignoffKey(keyFile), key);
  writeFileSync(path.join(root, 'loose.key'), key, {mode: 0o644});
  assert.equal(readSignoffKey(path.join(root, 'loose.key')), undefined); // a key others can read is not trusted

  const board = new TaskBoard();
  board.apply('start', 'Ship it');
  board.state.review = true; // its checks passed and it waits for the person
  const id = board.state.id;
  const deps = {
    config: DEFAULT_BOARD_CONFIG,
    apply: async (action, value, options) => { board.apply(action, value, options); },
    revision: () => 'rev-1',
    signoffKey: () => readSignoffKey(keyFile),
    activeTask: () => ({id: board.state.id, review: board.state.review}),
  };
  const now = Date.now();
  const sign = (reqId, over = {}, secret = key) => {
    const req = {id: reqId, op: 'signoff', taskId: id, expectRevision: 'rev-1', createdAt: new Date(now).toISOString(), ...over};
    writeFileSync(path.join(inbox, `${reqId}.json`), JSON.stringify({op: 'signoff', taskId: req.taskId, expectRevision: req.expectRevision, createdAt: req.createdAt, args: {signature: createHmac('sha256', secret).update(signoffMessage(req)).digest('hex')}}), {mode: 0o600});
  };
  const result = (reqId) => JSON.parse(readFileSync(path.join(inbox, `${reqId}.result.json`), 'utf8'));

  sign('sign-forged1', {}, 'x'.repeat(64));
  sign('sign-stale-01', {expectRevision: 'rev-0'});
  sign('sign-oldreq-1', {createdAt: new Date(now - 3600_000).toISOString()});
  await processInbox(root, deps, now);
  assert.match(result('sign-forged1').reason, /not signed with/);
  assert.match(result('sign-stale-01').reason, /changed since/);
  assert.match(result('sign-oldreq-1').reason, /too old/);
  assert.equal(board.state.task, 'Ship it'); // nothing finished

  sign('sign-good-001');
  await processInbox(root, deps, now);
  assert.equal(result('sign-good-001').status, 'applied');
  assert.equal(board.state.task, '');
});
