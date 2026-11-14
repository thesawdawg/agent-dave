import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import guard from '../.pi/extensions/guard.ts';

function harness(config, hasUI = false) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'dave-guard-'));
  mkdirSync(path.join(cwd, '.pi'));
  writeFileSync(path.join(cwd, '.pi/guard.jsonc'), JSON.stringify(config));
  const hooks = {}, commands = {}, entries = [];
  let prompts = 0;
  guard({on: (name, fn) => {hooks[name] = fn;}, registerCommand: (name, cmd) => {commands[name] = cmd;}, getAllTools: () => [],
    registerEntryRenderer() {}, appendEntry: (customType, data) => entries.push({customType, data})});
  const ctx = {cwd, hasUI, ui: {notify() {}, select: async () => {prompts++; return 'Yes, for the rest of this session';}}};
  return {hooks, commands, ctx, entries, prompts: () => prompts,
    call: (toolName, input) => hooks.tool_call({toolName, input}, ctx)};
}
const config = {rules: [{command: 'git push', mode: 'never'}, {command: 'rm', mode: 'ask'}], otherCommands: 'check', noOneToAsk: 'allow'};

test('explicit denies and unresolved headless actions remain blocked', async () => {
  const h = harness(config);
  assert.equal((await h.call('bash', {command: 'git push'})).block, true);
  assert.equal((await h.call('bash', {command: 'rm notes.md'})).block, true);
  assert.equal((await h.call('mcp__unknown__send', {text: 'hello'})).block, true);
});
test('session grant applies only to the approved action', async () => {
  const h = harness(config, true);
  await h.call('bash', {command: 'rm first.md'});
  await h.call('bash', {command: 'rm first.md'});
  assert.equal(h.prompts(), 1);
  await h.call('bash', {command: 'rm second.md'});
  assert.equal(h.prompts(), 2);
});
test('permissive dial cannot bypass explicit approval', async () => {
  const h = harness({...config, dial: 'just-do-it'});
  assert.equal((await h.call('bash', {command: 'rm notes.md'})).block, true);
});
test('off skips rules but keeps the last look; on restores the config', async () => {
  const h = harness(config);
  await h.commands.guard.handler('off', h.ctx);
  assert.equal(await h.call('bash', {command: 'rm notes.md'}), undefined);
  assert.equal(await h.call('bash', {command: 'git push'}), undefined);
  assert.equal((await h.call('bash', {command: 'rm -rf ~'})).block, true);
  await h.commands.guard.handler('on', h.ctx);
  assert.equal((await h.call('bash', {command: 'rm notes.md'})).block, true);
  assert.equal((await h.call('bash', {command: 'git push'})).block, true);
});
test('a new session turns guard back on', async () => {
  const h = harness(config);
  await h.commands.guard.handler('off', h.ctx);
  await h.hooks.session_start({}, h.ctx);
  assert.equal((await h.call('bash', {command: 'rm notes.md'})).block, true);
});
test('status shows on/off', async () => {
  const h = harness(config);
  const said = [];
  h.ctx.ui.notify = (s) => said.push(s);
  await h.commands.guard.handler('', h.ctx);
  await h.commands.guard.handler('off', h.ctx);
  await h.commands.guard.handler('', h.ctx);
  assert.match(said[0], /guard is ON/);
  assert.match(said[2], /guard is OFF/);
});
test('an approval shows the matching rule and marks the words it matched', async () => {
  const h = harness({...config, rules: [...config.rules, {command: 'ls', mode: 'allow'}]}, true);
  let prompt;
  h.ctx.ui.select = async (text) => { prompt = text; return 'No'; };
  await h.call('bash', {command: 'cd x && rm notes.md'});
  assert.match(prompt, /rule 2 · \.pi\/guard\.jsonc:1/);
  assert.ok(prompt.includes('{"command":"rm","mode":"ask"}'));
  assert.ok(prompt.includes('  cd x && rm notes.md\n          ^^\n'), prompt);
  await h.call('bash', {command: 'ls && curl x'});
  assert.ok(prompt.includes('  ls && curl x\n        ^^^^^^\n'), prompt);
});
test('an automatic block leaves a read-only card in the transcript saying what and why', async () => {
  const h = harness(config, true);
  assert.equal((await h.call('bash', {command: 'git add . && git push origin'})).block, true);
  const [card] = h.entries.map(e => e.data);
  assert.equal(h.entries[0].customType, 'guard-blocked');
  assert.equal(card.options, undefined, 'nothing to choose');
  const [command, rule] = card.blocks;
  assert.deepEqual(command.highlights.map(s => command.text.slice(s.start, s.end)), ['git', 'push']);
  assert.match(rule.label, /^rule 1 · \.pi\/guard\.jsonc:1$/);
  assert.ok(card.details.some(([label, text]) => label === 'told DAVE' && text.includes("Don't try another way")));

  const headless = harness(config, false);
  await headless.call('bash', {command: 'rm notes.md'});
  assert.ok(headless.entries[0].data.details.some(([, text]) => /no one was here to ask/.test(text)));
  await headless.commands.guard.handler('off', headless.ctx); // rules off; the last look still runs
  assert.equal((await headless.call('bash', {command: 'rm -rf ~'})).block, true);
  assert.match(headless.entries[1].data.lead, /^This could /);
});
test('/guard explain explains the last blocked call with a clean, configurable model', async () => {
  const h = harness({...config, explainer: 'fake/explainer'}, true);
  await h.call('bash', {command: 'git push origin'});
  assert.ok(h.entries[0].data.details.some(([label]) => label === 'explain'), 'the blocked card points at /guard explain');
  let asked;
  h.ctx.modelRegistry = {find: (provider, id) => ({provider, id}), hasConfiguredAuth: () => true,
    complete: async (model, context) => { asked = {model, context}; return {stopReason: 'stop', content: [{type: 'text', text: 'Uploads your commits.'}]}; }};
  const statuses = [];
  h.ctx.ui.setStatus = (key, text) => statuses.push(text);
  await h.commands.guard.handler('explain', h.ctx);
  assert.deepEqual(statuses, ['explaining with fake/explainer…', undefined], 'shown while it works');
  assert.deepEqual(asked.model, {provider: 'fake', id: 'explainer'});
  assert.ok(asked.context.messages[0].content.includes('git push origin'));
  assert.ok(h.entries.at(-1).data.blocks.some(b => b.text === 'Uploads your commits.'));
});
test('a never rule still blocks inside if/then, loops, ! and { }', async () => {
  const h = harness(config, true);
  for (const command of ['if true; then git push origin; fi', 'for r in a; do git push $r; done', '! git push', '{ git push; }'])
    assert.equal((await h.call('bash', {command})).block, true, command);
  assert.equal(h.prompts(), 0, 'blocked outright, never asked');
});
