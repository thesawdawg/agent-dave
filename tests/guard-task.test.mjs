import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {resetAgentDir} from './helpers/agent-dir.mjs';
import guard from '../.pi/extensions/guard.ts';

/** A session started with `--guard-task`, on a policy that lets nearly everything run. */
async function session(task, policy = {}) {
  resetAgentDir();
  delete process.env.PI_GUARD_TASK;
  const cwd = mkdtempSync(path.join(tmpdir(), 'dave-guard-task-'));
  mkdirSync(path.join(cwd, '.pi'));
  writeFileSync(path.join(cwd, '.pi/guard.jsonc'), JSON.stringify({
    dial: 'dave-take-the-wheel', otherCommands: 'allow',
    rules: [{command: 'git push', mode: 'never'}, {command: 'npm publish', mode: 'ask'}], ...policy}));
  const folder = path.join(mkdtempSync(path.join(tmpdir(), 'dave-tasks-')), 'guard-tasks');
  mkdirSync(folder);
  const file = path.join(folder, 'one.json');
  if (task !== undefined) writeFileSync(file, typeof task === 'string' ? task : JSON.stringify(task));
  const hooks = {}, commands = {}, said = [];
  guard({on: (name, fn) => {hooks[name] = fn;}, registerCommand: (name, cmd) => {commands[name] = cmd;}, getAllTools: () => [],
    registerFlag() {}, getFlag: (name) => name === 'guard-task' ? file : undefined,
    registerEntryRenderer() {}, registerTool() {}, appendEntry() {}});
  const ctx = {cwd, hasUI: false, ui: {notify: (text) => said.push(text)}};
  await hooks.session_start({}, ctx);
  // Nobody is there to answer, so anything that asks is blocked.
  const runs = async (command) => !(await hooks.tool_call({toolName: 'bash', input: {command}}, ctx))?.block;
  return {runs, file, hooks, ctx, said, commands};
}

test('a task makes Guard stricter and allows a named command, but never weakens the user\'s own rules', async () => {
  const s = await session({dial: 'ask-before-anything-leaves', rules: [
    {command: 'docker compose up', mode: 'allow'}, {command: 'make', mode: 'never'},
    {command: 'git push', mode: 'allow'}, {command: 'npm publish', mode: 'allow'}]});
  assert.equal(await s.runs('ls'), true);
  assert.equal(await s.runs('docker compose down'), false, 'the stricter dial asks, although the policy allows other commands');
  assert.equal(await s.runs('docker compose up'), true);
  assert.equal(await s.runs('make'), false);
  assert.equal(await s.runs('git push'), false);
  assert.equal(await s.runs('npm publish'), false);
  assert.equal(process.env.PI_GUARD_TASK, s.file, 'a Pi started from here gets the same rules');

  await s.commands.guard.handler('try docker compose up', s.ctx);
  assert.deepEqual(JSON.parse(s.said.at(-1)).guardTry.mode, 'allow');
  await s.commands.guard.handler('try git push', s.ctx);
  assert.deepEqual(JSON.parse(s.said.at(-1)).guardTry.mode, 'never', 'under a dial that asks, nobody can override it');
});

test('a task can\'t loosen the dial, and rules that can\'t be read ask before everything', async () => {
  const loose = await session({dial: 'dave-take-the-wheel'}, {dial: 'ask-before-changes', otherCommands: undefined});
  assert.equal(await loose.runs('touch a'), false);
  for (const bad of [undefined, '{ nope', {rules: [{command: '*', mode: 'allow'}]}, {rules: [{tool: 'bash', mode: 'allow'}]}])
    assert.equal(await (await session(bad)).runs('ls'), false, JSON.stringify(bad));
});

test('the session can\'t change its own rules', async () => {
  const s = await session({rules: [{command: 'make', mode: 'never'}]});
  assert.equal(await s.runs(`echo x > ${s.file}`), false);
  assert.equal(await s.runs(`rm -r ${path.dirname(s.file)}`), false);
  assert.equal((await s.hooks.tool_call({toolName: 'write', input: {path: s.file, content: '{}'}}, s.ctx)).block, true);
  writeFileSync(s.file, '{}');
  assert.equal(await s.runs('make'), false, 'the rules are read once, when the session starts');
});
