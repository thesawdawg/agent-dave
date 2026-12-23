import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {stagePackage} from '../scripts/pack-core.mjs';
import './helpers/agent-dir.mjs';

/** Loads staged packages in the given order into one pretend pi, starts a session and returns what they registered. */
async function start(...folders) {
  const commands = {}, hooks = {}, events = new Map(), notices = [];
  const pi = {
    events: {on: (key, fn) => events.set(key, [...(events.get(key) ?? []), fn]), emit: (key, value) => { for (const fn of events.get(key) ?? []) fn(value); }},
    registerCommand: (name, command) => { commands[name] = command; },
    on: (name, fn) => { (hooks[name] ??= []).push(fn); },
    registerTool() {}, registerEntryRenderer() {}, registerMessageRenderer() {}, appendEntry() {}, getCommands: () => [],
  };
  for (const folder of folders) {
    const pkg = stagePackage(folder);
    const [entry] = JSON.parse(readFileSync(path.join(pkg, 'package.json'), 'utf8')).pi.extensions;
    (await import(pathToFileURL(path.join(pkg, entry)))).default(pi);
  }
  const ctx = {cwd: path.dirname(process.env.PI_CODING_AGENT_DIR), hasUI: false, mode: 'rpc', sessionManager: {getBranch: () => []}, ui: {notify: text => notices.push(text)}};
  for (const fn of hooks.session_start ?? []) await fn({}, ctx);
  const stop = async () => { for (const fn of hooks.session_shutdown ?? []) await fn({}, ctx); };
  return {commands, notices, ctx, stop};
}

test('the CVE package answers under /dave in either load order, and as /cve without pi-dave', async () => {
  for (const order of [['cve', 'dave'], ['dave', 'cve']]) {
    const {commands, notices, ctx, stop} = await start(...order);
    assert.deepEqual(Object.keys(commands), ['dave']);
    await commands.dave.handler('cve status', ctx);
    assert.match(notices.at(-1), /personal: off\nwork: off/);
    const complete = prefix => commands.dave.getArgumentCompletions(prefix)?.map(item => item.value);
    assert.deepEqual(complete('cve wat'), ['cve watch']);
    assert.deepEqual(complete('cve watch add p'), ['cve watch add personal']);
    await stop();
  }
  const {commands, notices, ctx, stop} = await start('cve');
  assert.deepEqual(Object.keys(commands), ['cve']);
  await commands.cve.handler('nonsense', ctx);
  assert.match(notices.at(-1), /^\/cve \[status\]/);
  assert.doesNotMatch(notices.at(-1), /\/dave/);
  await stop();
});
