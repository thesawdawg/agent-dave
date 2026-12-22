import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import dave from '../.pi/extensions/dave.ts';

test('one active task, evidence gate, and restart recovery', async () => {
  const entries = [];
  let commands, start;
  const pi = {
    on: (name, fn) => { if (name === "session_start") start = fn; },
    registerTool() {},
    registerCommand: (_name, command) => { commands = command; }, registerEntryRenderer() {}, registerMessageRenderer() {},
    appendEntry: (customType, data) => { if (customType === 'dave-board') entries.push({type: 'custom', customType, data}); },
  };
  const messages = [];
  const ctx = {ui: {notify: text => messages.push(text)}, sessionManager: {getBranch: () => entries}};
  dave(pi);
  await commands.handler('task start Fix parser', ctx);
  await commands.handler('task start Replace task', ctx);
  assert.equal(entries.length, 1);
  await commands.handler('task done', ctx);
  assert.equal(entries.length, 1);
  await commands.handler('task queue Review docs', ctx);
  dave(pi);
  await start({}, ctx);
  assert.match(messages.at(-1), /Fix parser/);
  await commands.handler('task evidence node --test passed', ctx);
  await commands.handler('task done', ctx);
  assert.equal(entries.at(-1).data.status, 'review');
  await commands.handler('task signoff', ctx);
  assert.equal(entries.at(-1).data.task, '');
  assert.deepEqual(entries.at(-1).data.queue.map(t => t.task), ['Review docs']);
});

test('/dave lists its groups, and the old top-level task commands change nothing', async () => {
  const entries = [], messages = [];
  let command;
  dave({
    on() {}, registerTool() {}, registerEntryRenderer() {}, registerMessageRenderer() {},
    registerCommand: (_name, registered) => { command = registered; },
    appendEntry: (customType, data) => { if (customType === 'dave-board') entries.push(data); },
  });
  const ctx = {ui: {notify: text => messages.push(text)}, sessionManager: {getBranch: () => []}};
  const complete = prefix => command.getArgumentCompletions(prefix)?.map(item => item.value) ?? [];
  assert.ok(complete('').includes('task') && !complete('').includes('start'));
  assert.ok(complete('task s').includes('task start'));
  await command.handler('', ctx);
  assert.match(messages.at(-1), /\/dave task/);
  await command.handler('task start Fix parser', ctx);
  assert.deepEqual(complete('task priority ').map(value => value.split(' ').length), [3]);
  const saved = entries.length;
  for (const old of ['start Replace', 'pause', 'drop confirm', 'done force confirm', 'check']) {
    await command.handler(old, ctx);
    assert.match(messages.at(-1), /Unknown command/);
  }
  assert.equal(entries.length, saved);
  await command.handler('task', ctx);
  assert.match(messages.at(-1), /Fix parser/);
});

test('a reused Redmine MCP reaches the session as a server ID only — no URL, no credentials', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dave-session-'));
  await writeFile(path.join(dir, 'dave.json'), JSON.stringify({redmine: {url: '', project: 'demo', mcpUrl: '', existingServer: 'team_redmine'}}));
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  try {
    let start, before;
    const pi = {
      on: (n, fn) => { if (n === 'session_start') start = fn; if (n === 'before_agent_start') before = fn; },
      registerTool() {}, registerCommand() {}, registerEntryRenderer() {}, registerMessageRenderer() {}, appendEntry() {},
      getActiveTools: () => [], setActiveTools() {},
    };
    dave(pi);
    const ctx = {sessionManager: {getBranch: () => []}, ui: {notify() {}}, cwd: ''};
    await start({}, ctx);
    const out = await before({messageType: 'user', systemPrompt: 'base', systemPromptOptions: {skills: []}}, ctx);
    assert.match(out.systemPrompt, /"redmineExistingServer":"team_redmine"/);
    assert.match(out.systemPrompt, /use only the selected existing MCP server/);
    assert.ok(!out.systemPrompt.includes('redmineUrl'), 'no stale URL on reuse');
    await writeFile(path.join(dir, 'dave.json'), JSON.stringify({redmine: {url: 'https://redmine.example', existingServer: 'team.redmine'}}));
    await start({}, ctx);
    const invalid = await before({messageType: 'user', systemPrompt: 'base', systemPromptOptions: {skills: []}}, ctx);
    assert.match(invalid.systemPrompt, /"redmineExistingServer":null/);
    assert.match(invalid.systemPrompt, /binding is invalid/);
    assert.doesNotMatch(invalid.systemPrompt, /redmine\.example|team\.redmine/);
  } finally {
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
  }
});
