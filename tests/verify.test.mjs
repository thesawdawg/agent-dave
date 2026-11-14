import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {treeFingerprint} from '../.pi/lib/tree-fingerprint.ts';
import {loadProfile} from '../.pi/lib/checks.ts';
import {loadBoardFile, saveBoardFile} from '../.pi/lib/board-store.ts';
import {TaskBoard} from '../.pi/lib/board.ts';
import dave from '../.pi/extensions/dave.ts';

/** A throwaway git repository with one commit. */
function repo() {
  const cwd = mkdtempSync(path.join(tmpdir(), 'dave-verify-'));
  const git = (...args) => execFileSync('git', args, {cwd, stdio: 'pipe'});
  git('init', '-q'); git('config', 'user.email', 't@example.com'); git('config', 'user.name', 't');
  writeFileSync(path.join(cwd, 'a.txt'), 'one\n');
  git('add', '.'); git('commit', '-q', '-m', 'first');
  return cwd;
}

test('the tree fingerprint follows file changes but not DAVE\'s own .dave notes', async () => {
  const cwd = repo();
  const clean = await treeFingerprint(cwd);
  assert.match(clean, /^[0-9a-f]{12}$/);
  mkdirSync(path.join(cwd, '.dave'));
  writeFileSync(path.join(cwd, '.dave/task.json'), '{}');
  assert.equal(await treeFingerprint(cwd), clean);
  writeFileSync(path.join(cwd, 'a.txt'), 'two\n');
  const edited = await treeFingerprint(cwd);
  assert.notEqual(edited, clean);
  writeFileSync(path.join(cwd, 'new.txt'), 'x');
  const withNew = await treeFingerprint(cwd);
  assert.notEqual(withNew, edited);
  // Committing the same files must not change it (a commit after the checks is the normal flow), and
  // computing it must not write objects into the repository.
  const objects = () => execFileSync('git', ['count-objects'], {cwd}).toString();
  const before = objects();
  execFileSync('git', ['add', '-A'], {cwd});
  execFileSync('git', ['commit', '-q', '-m', 'second'], {cwd});
  const afterCommitObjects = objects();
  assert.equal(await treeFingerprint(cwd), withNew);
  assert.equal(objects(), afterCommitObjects);
  assert.notEqual(before, afterCommitObjects);
  assert.equal(await treeFingerprint(mkdtempSync(path.join(tmpdir(), 'dave-nogit-'))), '');
});

test('a bad check profile is reported, a good one loads', () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'dave-profile-'));
  mkdirSync(path.join(cwd, '.pi'));
  writeFileSync(path.join(cwd, '.pi/checks.json'), JSON.stringify({verify: [{name: 'x', argv: 'python3 -m unittest'}]}));
  assert.match(loadProfile(cwd).problem, /argv/);
  writeFileSync(path.join(cwd, '.pi/checks.json'), JSON.stringify({verify: [{name: 'x', argv: ['node', '-e', '0']}]}));
  assert.equal(loadProfile(cwd).profile.verify[0].argv[0], 'node');
});

/** dave.ts on a mock pi, with the handlers the tests need. */
function session(cwd, branch = []) {
  const handlers = {}, tools = {}, entries = [], said = [];
  let command;
  const pi = {
    on: (name, fn) => { handlers[name] = fn; }, registerTool: (t) => { tools[t.name] = t; },
    registerCommand: (_n, c) => { command = c; }, appendEntry: (customType, data) => entries.push({type: 'custom', customType, data}),
  };
  dave(pi);
  const ctx = {cwd, ui: {notify: (t) => said.push(t)}, sessionManager: {getBranch: () => branch}};
  return {handlers, tools, entries, said, ctx, run: (args) => command.handler(args, ctx)};
}

test('a new session picks up the saved task; moving around the session tree does not', async () => {
  const cwd = repo();
  const board = new TaskBoard();
  board.apply('start', 'Fix parser');
  saveBoardFile(cwd, board.state);
  assert.equal(loadBoardFile(cwd).task, 'Fix parser');
  const fresh = session(cwd);
  await fresh.handlers.session_start({}, fresh.ctx);
  assert.match(fresh.said.at(-1), /resumed from \.dave\/task\.json: Fix parser/);
  const navigated = session(cwd);
  await navigated.handlers.session_tree({}, navigated.ctx);
  assert.equal(navigated.said.length, 0);
});

test('dave_check records what it ran, blocks done while failing, and the stop gate speaks once', async () => {
  const cwd = repo();
  mkdirSync(path.join(cwd, '.pi'));
  const profile = (code) => writeFileSync(path.join(cwd, '.pi/checks.json'), JSON.stringify({verify: [{name: 'tests', argv: ['node', '-e', `console.log('ran'); process.exit(${code})`]}]}));
  const s = session(cwd);
  await s.run('start Fix parser');
  writeFileSync(path.join(cwd, 'a.txt'), 'changed\n');

  // Changed files and no evidence: the stop gate asks for a check, once per prompt.
  const first = await s.handlers.agent_before_settle({entries: []}, s.ctx);
  assert.equal(first.continue, true);
  assert.equal(await s.handlers.agent_before_settle({entries: []}, s.ctx), undefined);

  profile(1);
  const failing = await s.tools.dave_check.execute('1', {}, undefined, undefined, s.ctx);
  assert.match(failing.content[0].text, /FAIL .*exit 1/s);
  await s.run('done');
  assert.match(s.said.at(-1), /last check failed/);

  profile(0);
  await s.tools.dave_check.execute('2', {}, undefined, undefined, s.ctx);
  await s.run('done');
  assert.equal(s.entries.filter(e => e.customType === 'dave-board').at(-1).data.task, '');
});
