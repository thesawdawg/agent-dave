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
  await commands.handler('start Fix parser', ctx);
  await commands.handler('start Replace task', ctx);
  assert.equal(entries.length, 1);
  await commands.handler('done', ctx);
  assert.equal(entries.length, 1);
  await commands.handler('queue Review docs', ctx);
  dave(pi);
  await start({}, ctx);
  assert.match(messages.at(-1), /Fix parser/);
  await commands.handler('evidence node --test passed', ctx);
  await commands.handler('done', ctx);
  assert.equal(entries.at(-1).data.status, 'review');
  await commands.handler('signoff', ctx);
  assert.equal(entries.at(-1).data.task, '');
  assert.deepEqual(entries.at(-1).data.queue.map(t => t.task), ['Review docs']);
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
