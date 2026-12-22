import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {treeFingerprint} from '../.pi/lib/tree-fingerprint.ts';
import {evidenceLine, loadProfile, runCheck} from '../.pi/lib/checks.ts';
import {loadBoardFile, saveBoardFile} from '../.pi/lib/board-store.ts';
import {TaskBoard} from '../.pi/lib/board.ts';
import {boardNote} from '../.pi/lib/board-summary.ts';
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

test('a bad check profile is reported, a good one loads', async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'dave-profile-'));
  mkdirSync(path.join(cwd, '.pi'));
  writeFileSync(path.join(cwd, '.pi/checks.json'), JSON.stringify({verify: [{name: 'x', argv: 'python3 -m unittest'}]}));
  assert.match(loadProfile(cwd).problem, /argv/);
  writeFileSync(path.join(cwd, '.pi/checks.json'), JSON.stringify({verify: [{name: 'x', argv: ['node', '-e', '0']}]}));
  assert.equal(loadProfile(cwd).profile.verify[0].argv[0], 'node');
  writeFileSync(path.join(cwd, '.pi/checks.json'), JSON.stringify({verify: [{name: 'x', argv: ['node', '-e', '0'], summary: '('}]}));
  assert.match(loadProfile(cwd).problem, /summary/);
  // A summary pattern picks the useful lines instead of the last line of output.
  const check = {name: 'x', argv: ['node', '-e', "console.log('ℹ tests 3'); console.log('ℹ pass 3'); console.log('ℹ duration_ms 12.5')"], summary: '^ℹ (tests|pass) '};
  const result = await runCheck(cwd, check, 10000);
  assert.match(evidenceLine(result), /exit 0 in [\d.]+s; ℹ tests 3; ℹ pass 3$/);
});

/** dave.ts on a mock pi, with the handlers the tests need. */
function session(cwd, branch = []) {
  const handlers = {}, tools = {}, entries = [], said = [];
  let command;
  const pi = {
    on: (name, fn) => { handlers[name] = fn; }, registerTool: (t) => { tools[t.name] = t; },
    registerCommand: (_n, c) => { command = c; }, registerEntryRenderer() {}, registerMessageRenderer() {},
    appendEntry: (customType, data) => entries.push({type: 'custom', customType, data}),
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
  assert.equal(loadBoardFile(cwd).state.task, 'Fix parser');
  const fresh = session(cwd);
  await fresh.handlers.session_start({}, fresh.ctx);
  assert.match(fresh.said.at(-1), /resumed from \.dave\/task\.json: Fix parser/);
  const navigated = session(cwd);
  await navigated.handlers.session_tree({}, navigated.ctx);
  assert.equal(navigated.said.length, 0);
});

test('a task loaded from an old file keeps its real age in later sessions, so the prompt stays the same', async () => {
  const cwd = repo();
  const board = new TaskBoard();
  board.apply('start', 'Fix parser');
  saveBoardFile(cwd, board.state, new Date(Date.now() - 3 * 86400000));
  const prompt = async (s) => (await s.handlers.before_agent_start({messageType: 'user', systemPrompt: ''}, s.ctx)).message.content;
  const first = session(cwd);
  await first.handlers.session_start({}, first.ctx);
  assert.match(await prompt(first), /last saved 3 days ago/);
  // A later session resumes from the copy in the session itself, whose own timestamp is "now".
  const later = session(cwd, first.entries.map(e => ({...e, timestamp: new Date().toISOString()})));
  await later.handlers.session_start({}, later.ctx);
  assert.match(await prompt(later), /last saved 3 days ago/);
});

test('the board reaches the model as a message, only when it changed, and the system prompt never changes', async () => {
  const s = session(repo());
  const start = () => s.handlers.before_agent_start({messageType: 'user', systemPrompt: 'base'}, s.ctx);
  const first = await start();
  assert.match(first.message.content, /No active task\./);
  assert.equal(first.message.display, false);
  assert.ok(!first.systemPrompt.includes('No active task'), 'the board is not in the system prompt');
  assert.equal((await start()).message, undefined, 'unchanged board: nothing new is sent');
  await s.run('task start Fix parser');
  const changed = await start();
  assert.match(changed.message.content, /Active task: "Fix parser"[\s\S]*replaces any earlier/);
  assert.equal(changed.systemPrompt, first.systemPrompt, 'the system prompt is byte-identical, so the cache holds');
  await s.handlers.session_tree({}, s.ctx); // history changed: the model has to be told again
  assert.ok((await start()).message);
});

test('dave_check records what it ran, blocks done while failing, and the stop gate speaks once', async () => {
  const cwd = repo();
  mkdirSync(path.join(cwd, '.pi'));
  const profile = (code) => writeFileSync(path.join(cwd, '.pi/checks.json'), JSON.stringify({verify: [{name: 'tests', argv: ['node', '-e', `console.log('ran'); process.exit(${code})`]}]}));
  const s = session(cwd);
  await s.run('task start Fix parser');
  const prompt = () => s.handlers.before_agent_start({messageType: 'user', systemPrompt: ''}, s.ctx);
  await prompt();
  writeFileSync(path.join(cwd, 'a.txt'), 'changed\n');

  // Files changed in this prompt and no evidence: the stop gate asks for a check, once per prompt.
  const first = await s.handlers.agent_before_settle({entries: []}, s.ctx);
  assert.equal(first.continue, true);
  assert.match(first.entries[0].content, /one line/);
  assert.equal(await s.handlers.agent_before_settle({entries: []}, s.ctx), undefined);

  // A later prompt that changes nothing is not nagged about the old change, and neither is a rule the guard saves.
  await prompt();
  assert.equal(await s.handlers.agent_before_settle({entries: []}, s.ctx), undefined);
  writeFileSync(path.join(cwd, '.pi/guard.jsonc'), '{ "rules": [] }');
  assert.equal(await s.handlers.agent_before_settle({entries: []}, s.ctx), undefined);
  writeFileSync(path.join(cwd, 'a.txt'), 'changed again\n');
  assert.equal((await s.handlers.agent_before_settle({entries: []}, s.ctx)).continue, true);

  profile(1);
  const failing = await s.tools.dave_check.execute('1', {}, undefined, undefined, s.ctx);
  assert.match(failing.content[0].text, /FAIL .*exit 1/s);
  assert.match(failing.content[0].text, /Board now: The last dave_check failed/);
  await s.run('task done');
  assert.match(s.said.at(-1), /last check failed/);

  profile(0);
  const passing = await s.tools.dave_check.execute('2', {}, undefined, undefined, s.ctx);
  assert.match(passing.content[0].text, /Board now: Evidence is recorded and fresh/);
  await s.run('task done');
  assert.equal(s.entries.filter(e => e.customType === 'dave-board').at(-1).data.status, 'review');
  await s.run('task signoff');
  assert.equal(s.entries.filter(e => e.customType === 'dave-board').at(-1).data.task, '');
});

test('the board note tells the model what the state means, how old it is, and not to read needsReview as a code review', () => {
  const board = new TaskBoard();
  board.apply('start', 'testing');
  board.apply('queue', 'Rename the android extension');
  board.restore([structuredClone(board.state)]); // a resume sets needsReview
  // Local times, so the test means the same in every time zone.
  const at = (day, hour, minute = 0) => new Date(2026, 10, day, hour, minute).toISOString();
  const note = boardNote(board.state, at(14, 9), Date.parse(at(14, 15)));
  assert.match(note, /Active task: "testing" \(last saved today\)/);
  // The note goes in the system prompt, so it must read the same minutes later or the prompt cache is lost.
  assert.equal(boardNote(board.state, at(14, 9), Date.parse(at(14, 15, 7))), note);
  assert.match(boardNote(board.state, at(13, 23), Date.parse(at(14, 0, 5))), /last saved yesterday/);
  assert.match(boardNote(board.state, at(11, 9), Date.parse(at(14, 15))), /last saved 3 days ago/);
  assert.match(note, /Evidence is stale: the session was resumed.*not a request for a code review/);
  assert.match(note, /Queue \(1\): "Rename the android extension"/);
  assert.match(note, /Raw state: \{"task":"testing"/);
});

test('/dave cards: the board reads as grouped, badged rows; a failing check and a refusal say so in words', async () => {
  const {boardCard, checkCard, refusalCard} = await import('../.pi/lib/board-card.ts');
  const {plainPrompt} = await import('../.pi/lib/question-card.ts');
  const state = {task: 'Fix parse', priority: 'normal', queue: [{id: 'abcdef123456', task: 'Tag release', priority: 'normal', notes: ''}], evidence: ['[ran tree 3a071cd18d84] tests -> exit 0'], decisions: [], plan: ['write a test'], questions: ['Which locale?'],
    needsReview: false, startTree: '', evidenceTree: '3a071cd18d84', checksFailing: false};
  const board = plainPrompt(boardCard(state, {savedAt: new Date().toISOString()}));
  assert.match(board, /Active task \[normal\]: Fix parse \(last saved today\)/);
  assert.match(board, /\[FRESH\]/);
  assert.match(board, /\[OPEN\] 1  Which locale\?/);
  assert.ok(board.indexOf('? Questions for you (1)') < board.indexOf('Evidence:'), 'open questions come before the rest of the board');
  assert.match(board, /\[RAN\] 3a071cd18d84  tests -> exit 0/);
  assert.match(plainPrompt(boardCard({...state, needsReview: true})), /\[STALE\]/);
  assert.match(plainPrompt(boardCard({...state, checksFailing: true})), /\[FAILING\]/);
  assert.equal(boardCard({...state, checksFailing: true}).tone, 'never');
  const checks = plainPrompt(checkCard('PASS a -> exit 0 in 1s\n\nFAIL b -> exit 1 in 2s; boom\nline\n\n1 of 2 checks failed. Fix it.\n\nBoard now: x', {...state, checksFailing: true}));
  assert.match(checks, /\[PASS\] a/);
  assert.match(checks, /\[FAIL\] b/);
  assert.match(checks, /1 of 2 checks failed/);
  assert.match(plainPrompt(refusalCard('done', 'Cannot finish: nothing.')), /done refused[\s\S]*Cannot finish: nothing\./);
});

test('interrupt a v1 task, finish the urgent work and resume it after restart', async () => {
  const cwd = repo();
  mkdirSync(path.join(cwd, '.dave'));
  const legacy = {task: 'Parser', queue: ['Later'], plan: ['Fix lexer'], questions: ['Which locale?'],
    evidence: ['[noted no-tree] reproduced'], decisions: ['Keep API'], startTree: '', evidenceTree: '', checksFailing: true};
  writeFileSync(path.join(cwd, '.dave/task.json'), JSON.stringify({version: 1, state: legacy}));
  const first = session(cwd);
  const act = async (s, action, value, handoff) => JSON.parse((await s.tools.dave_task.execute('id', {action, value, handoff}, undefined, undefined, s.ctx)).content[0].text);
  await first.handlers.session_start({}, first.ctx);
  const id = (await act(first, 'status')).id;
  await first.run('task switch Release --next Add locale fixture');
  const urgent = await act(first, 'status');
  assert.equal(urgent.task, 'Release');
  assert.notEqual(urgent.id, id);
  assert.equal(urgent.paused[0].id, id);
  assert.equal(urgent.limit, 2);
  await act(first, 'evidence', 'release smoke test');
  await act(first, 'done');
  const fresh = session(cwd);
  await fresh.handlers.session_start({}, fresh.ctx);
  const resumed = await act(fresh, 'resume', id);
  assert.equal(resumed.id, id);
  assert.deepEqual(resumed.queue.map(t => t.task), legacy.queue);
  for (const k of ['task', 'plan', 'questions', 'evidence', 'decisions', 'checksFailing']) assert.deepEqual(resumed[k], legacy[k]);
  assert.equal(resumed.handoff, 'Add locale fixture');
  assert.equal(resumed.needsReview, true);
  assert.equal(fresh.entries.filter(e => e.customType === 'pi-agent-hub-context').at(-1).data.ticket.id, id);
  await assert.rejects(act(fresh, 'done'), /fresh evidence/);
});

test('stale writes require reload and preserve the session focus and other writer’s work', async () => {
  const cwd = repo();
  const a = session(cwd);
  await a.run('task start Parser');
  const b = session(cwd);
  await b.handlers.session_start({}, b.ctx);
  await a.run('task switch Release --next Fix lexer');
  await b.run('task decision Keep API');
  assert.match(b.said.at(-1), /Another session changed/);
  assert.equal(loadBoardFile(cwd).state.task, 'Release');
  await b.run('task reload');
  await b.run('task decision Keep API');
  const saved = loadBoardFile(cwd).state;
  assert.equal(saved.task, 'Parser');
  assert.equal(saved.paused[0].task, 'Release');
  assert.deepEqual(saved.decisions, ['Keep API']);
  assert.equal(saved.handoff, 'Fix lexer');
  await b.run('task limit 1');
  assert.match(b.said.at(-1), /2\/1 tasks open \(above soft limit\)/);
  await b.run('task switch Urgent');
  assert.match(b.said.at(-1), /3\/1 tasks open/);
  await b.run('task resume ' + saved.paused[0].id);
  assert.equal(loadBoardFile(cwd).state.task, 'Release');
});

test('a running check finishes against its originating task after a switch', async () => {
  const cwd = repo();
  mkdirSync(path.join(cwd, '.pi'));
  const signal = path.join(cwd, '.dave', 'check-started');
  const release = path.join(cwd, '.dave', 'finish-check');
  const script = "const fs = require('node:fs'); fs.writeFileSync(process.argv[1], 'ready'); const t = setInterval(() => { if (fs.existsSync(process.argv[2])) clearInterval(t); }, 10)";
  writeFileSync(path.join(cwd, '.pi/checks.json'), JSON.stringify({verify: [{name: 'tests', argv: ['node', '-e', script, signal, release]}], timeoutSeconds: 8}));
  const s = session(cwd);
  await s.run('task start Parser');
  const result = s.tools.dave_check.execute('1', {}, undefined, undefined, s.ctx);
  const {existsSync} = await import('node:fs');
  try {
    for (let i = 0; i < 300 && !existsSync(signal); i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(existsSync(signal));
    await s.run('task switch Release');
  } finally { writeFileSync(release, 'go'); }
  assert.match((await result).content[0].text, /Evidence recorded on paused task/);
  const state = loadBoardFile(cwd).state;
  assert.deepEqual(state.evidence, []);
  assert.match(state.paused[0].evidence[0], /^\[ran tree/);
});
