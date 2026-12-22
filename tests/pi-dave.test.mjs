import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {stageCore, stageGuard} from '../scripts/pack-core.mjs';
import {agentDir} from './helpers/agent-dir.mjs';

test('the board entry works independently and always asks before running checks', async () => {
  const pkg = stageCore();
  const manifest = JSON.parse(readFileSync(path.join(pkg, 'package.json')));
  assert.equal(manifest.name, 'pi-dave');
  assert.ok(manifest.keywords.includes('pi-package'));
  assert.equal(manifest.pi.extensions.length, 2);
  assert.ok(manifest.files.every(file => !file.endsWith('.ts')));
  assert.doesNotMatch(readFileSync(path.join(pkg, 'scripts/connect.mjs'), 'utf8'), /from ["'][^"']+\.ts["']/);
  assert.ok(!existsSync(path.join(pkg, 'AGENTS.md')));
  const {default: load} = await import(pathToFileURL(path.join(pkg, manifest.pi.extensions[0])));
  const cwd = mkdtempSync(path.join(tmpdir(), 'pi-dave-test-'));
  const tools = {}, commands = {}, hooks = {}, notices = [];
  load({
    registerTool(t) { tools[t.name] = t; },
    registerCommand(name, cmd) { commands[name] = cmd; },
    on(name, fn) { hooks[name] = fn; },
    appendEntry() {}, registerEntryRenderer() {}, registerMessageRenderer() {},
  });
  assert.deepEqual(Object.keys(commands), ['dave']);
  assert.deepEqual(Object.keys(tools).sort(), ['dave_check', 'dave_task']);
  const ctx = {cwd, sessionManager: {getBranch: () => []}, hasUI: false, ui: {notify: text => notices.push(text)}};
  await hooks.session_start({}, ctx);
  await commands.dave.handler('setup', ctx);
  assert.match(notices.at(-1), /\/dave start/);
  assert.ok(!existsSync(path.join(cwd, '.dave')));
  await commands.dave.handler('start Try Core', ctx);
  const board = () => JSON.parse(readFileSync(path.join(cwd, '.dave/task.json'))).state;
  assert.equal(board().task, 'Try Core');
  mkdirSync(path.join(cwd, '.pi'));
  const check = {name: 'sample', argv: [process.execPath, '-e', 'console.log("ok")']};
  writeFileSync(path.join(cwd, '.pi/checks.json'), JSON.stringify({verify: [check], afterEdit: [check]}));
  const run = () => tools.dave_check.execute('id', {}, undefined, undefined, ctx);
  await assert.rejects(run, /approval/);
  assert.equal(board().evidence.length, 0);
  ctx.hasUI = true;
  ctx.ui.confirm = async () => false;
  await assert.rejects(run, /approval/);
  ctx.ui.confirm = async (_, body) => body.includes(JSON.stringify(check.argv));
  await run();
  assert.match(board().evidence[0], /exit 0/);
  await hooks.session_shutdown({}, ctx);
});

test('Guard works standalone, creates policy only on approval and registers once alongside Core', async () => {
  const commands = [], hooks = [];
  const pi = {
    registerTool() {}, registerEntryRenderer() {}, appendEntry() {},
    registerCommand(name, command) { commands.push({name, command}); },
    on(name, fn) { if (name === 'tool_call') hooks.push(fn); },
  };
  for (const dir of [stageGuard(), stageCore()]) {
    const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json')));
    if (pkg.name === 'pi-dave-guard') assert.equal(pkg.pi.extensions.length, 1);
    const entry = pkg.pi.extensions.find(file => file.endsWith('/guard.js'));
    const {default: guard} = await import(pathToFileURL(path.join(dir, entry)));
    guard(pi);
  }
  assert.deepEqual(commands.map(cmd => cmd.name), ['guard']);
  assert.equal(hooks.length, 1);
  const ctx = {cwd: mkdtempSync(path.join(tmpdir(), 'guard-package-')), hasUI: true,
    ui: {notify() {}, confirm: async () => false}};
  const setup = () => commands[0].command.handler('setup', ctx);
  const policy = path.join(agentDir, 'guard.jsonc');
  await setup();
  assert.equal(existsSync(policy), false);
  ctx.ui.confirm = async () => true;
  await setup();
  assert.equal(readFileSync(policy, 'utf8'), readFileSync(path.join(agentDir, 'guard.base.jsonc'), 'utf8'));
  const custom = '{"rules":[{"command":"git push","mode":"never"}]}';
  writeFileSync(policy, custom);
  await setup();
  assert.equal(readFileSync(policy, 'utf8'), custom);
  assert.equal((await hooks[0]({toolName: 'bash', input: {command: 'git push'}}, ctx)).block, true);
});
