import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {auditFile, resetAgentDir, setJudge, setModels} from './helpers/agent-dir.mjs';
import {validate} from '../.pi/lib/guard-config.ts';
import {decide} from '../.pi/lib/guard-decide.ts';
import {personOnly} from '../.pi/lib/guard-effects.ts';
import {bypassCovers, onAgentEnd, onAgentStart, onModelChange, startBypass} from '../.pi/lib/guard-bypass.ts';
import guard from '../.pi/extensions/guard.ts';

function harness(config, hasUI = false) {
  resetAgentDir();
  const cwd = mkdtempSync(path.join(tmpdir(), 'dave-guard-'));
  mkdirSync(path.join(cwd, '.pi'));
  writeFileSync(path.join(cwd, '.pi/guard.jsonc'), JSON.stringify(config));
  const hooks = {}, commands = {};
  let prompts = 0;
  guard({on: (name, fn) => {hooks[name] = fn;}, registerCommand: (name, cmd) => {commands[name] = cmd;}, getAllTools: () => [],
    registerEntryRenderer() {}, registerTool() {}, appendEntry() {}});
  const ctx = {cwd, hasUI, ui: {notify() {}, select: async () => {prompts++; return 'Yes, once';}, input: async () => 'BYPASS'}};
  return {hooks, commands, ctx, prompts: () => prompts,
    call: (toolName, input) => hooks.tool_call({toolName, input}, ctx)};
}

const asks = {rules: [{command: 'git add', mode: 'ask', why: 'stage changes'}], otherCommands: 'allow'};
const cfg = (raw) => { const problems = []; const c = validate(raw, problems); assert.deepEqual(problems, []); return c; };

test('bypassCovers: routine skips judge-path asks, asks adds explicit ask rules, all covers the rest; never is never covered', () => {
  const askRule = decide(cfg(asks), 'bash', {command: 'git add -A'}, '/tmp');
  assert.equal(askRule.mode, 'ask');
  assert.equal(askRule.rule?.mode, 'ask');
  assert.equal(bypassCovers('asks', askRule, false), true);
  assert.equal(bypassCovers('all', askRule, false), true);
  assert.equal(bypassCovers('routine', askRule, false), false, 'an explicit ask rule still asks under routine');
  // A check-mode decision (the judge path) is covered even by routine.
  const check = decide(cfg({...asks, rules: [{command: 'git add', mode: 'check', why: 'stage changes'}]}), 'bash', {command: 'git add -A'}, '/tmp');
  assert.equal(check.mode, 'check');
  assert.equal(bypassCovers('routine', check, false), true);
  // The floor and protected files stay out until "all"; "all" still refuses a never.
  const floor = {...askRule, personOnly: true};
  assert.equal(bypassCovers('asks', floor, false), false);
  assert.equal(bypassCovers('all', floor, false), true);
  assert.equal(bypassCovers('asks', askRule, true), false, 'sensitive file');
  assert.equal(bypassCovers('all', askRule, true), true);
  const never = decide(cfg({rules: [{command: 'rm', mode: 'never', why: 'no'}]}), 'bash', {command: 'rm -rf /'}, '/tmp');
  assert.equal(never.mode, 'never');
  assert.equal(bypassCovers('all', never, false), false);
  // A compound runs only if every asking/checking step is covered: one never step keeps it out at every level.
  const compound = decide(cfg({rules: [{command: 'rm', mode: 'never', why: 'no'}], readOnlyCommands: 'allow'}), 'bash', {command: 'ls -la && rm -rf /'}, '/tmp');
  assert.equal(bypassCovers('all', compound, false), false);
  const mixed = decide(cfg(asks), 'bash', {command: 'git add -A && ls -la'}, '/tmp');
  assert.equal(bypassCovers('asks', mixed, false), true);
  assert.equal(bypassCovers('routine', mixed, false), false, 'the git add step is an ask rule');
  // Under a trusting dial the floor can arrive as "check" with no personOnly on the decision — the
  // effect still marks it, and routine/asks may not cover it. `printenv HOME` is env-secret, no network.
  const reviewableFloor = decide(cfg({dial: 'trust-the-model', rules: [], otherCommands: 'check'}), 'bash', {command: 'printenv HOME'}, '/tmp');
  assert.equal(reviewableFloor.mode, 'check');
  assert.equal(reviewableFloor.personOnly, undefined);
  assert.equal(personOnly(reviewableFloor.effect), true);
  assert.equal(bypassCovers('routine', reviewableFloor, false), false);
  assert.equal(bypassCovers('asks', reviewableFloor, false), false);
  assert.equal(bypassCovers('all', reviewableFloor, false), true);
});

test('bypass state: prompt ends on agent_end, armed survives to the next run, session ends on a model change', () => {
  const inRun = startBypass('asks', 'prompt', true);
  assert.equal(inRun.armed, false);
  assert.equal(onAgentEnd(inRun), undefined);
  // Armed while idle: a stray agent_end doesn't disarm it, the next run picks it up and ends it.
  const armed = startBypass('asks', 'prompt', false);
  assert.equal(armed.armed, true);
  assert.equal(onAgentEnd(armed)?.armed, true);
  const running = onAgentStart(armed);
  assert.equal(running?.armed, false);
  assert.equal(onAgentEnd(running), undefined);
  const session = startBypass('asks', 'session', false);
  assert.equal(onAgentEnd(session)?.scope, 'session');
  assert.equal(onAgentStart(session)?.scope, 'session');
  assert.equal(onModelChange(session), undefined);
});

test('a prompt bypass covers calls until the run ends; a session bypass needs BYPASS and ends on a model change', async () => {
  const h = harness(asks, true);
  // The ask card's Bypass… → asks → This prompt covers the call itself and the rest of the run.
  let asked = 0;
  const picks = ['Bypass…', 'asks', 'This prompt'];
  h.ctx.ui.select = async () => { asked++; return picks.shift() ?? 'Yes, once'; };
  assert.equal(await h.call('bash', {command: 'git add -A'}), undefined, 'the bypassed call runs');
  assert.equal(asked, 3);
  assert.equal(await h.call('bash', {command: 'git add -B'}), undefined, 'covered calls skip the card');
  assert.equal(asked, 3);
  await h.hooks.agent_start({type: 'agent_start'}, h.ctx);
  await h.hooks.agent_end({type: 'agent_end', messages: []}, h.ctx);
  await h.call('bash', {command: 'git add -C'});
  assert.equal(asked, 4, 'the next prompt asks again');

  const s = harness(asks, true);
  let asked2 = 0;
  const picks2 = ['routine', 'This session (type BYPASS)'];
  s.ctx.ui.select = async () => { asked2++; return picks2.shift() ?? 'Yes, once'; };
  s.ctx.ui.input = async () => 'BYPASS';
  await s.commands.guard.handler('bypass', s.ctx);
  assert.equal(asked2, 2);
  // routine does not cover the explicit git add ask rule; "all" would.
  await s.call('bash', {command: 'git add -A'});
  assert.equal(asked2, 3, 'routine leaves ask rules asking');
  // Explicit args skip the pickers: the wider "all" level replaces routine and covers this call.
  await s.commands.guard.handler('bypass all session', s.ctx);
  assert.equal(await s.call('bash', {command: 'git add -A'}), undefined);
  assert.equal(asked2, 3, 'covered calls skip the card');
  const modelA = {provider: 'p', id: 'one'}, modelB = {provider: 'p', id: 'two'};
  await s.hooks.model_select({type: 'model_select', model: modelB, previousModel: modelA, source: 'set'}, s.ctx);
  await s.call('bash', {command: 'git add -A'});
  assert.equal(asked2, 4, 'a real model switch ends the session bypass');
});

test('a covered check call never reaches the judge', async () => {
  const h = harness({rules: [], otherCommands: 'check'}, true);
  setJudge({url: 'http://127.0.0.1:1/v1', model: 'fake'});
  setModels({audit: true});
  h.ctx.ui.select = async () => 'Yes, once';
  // Without a bypass the check-mode call consults the judge — a "decision" line lands in the audit.
  await h.call('bash', {command: 'python3 -c "print(1)"'});
  assert.ok(readFileSync(auditFile, 'utf8').includes('"decision"'), 'the checker ran');
  // Under a bypass the same call is covered before resolve: no model call, no decision entry —
  // the audit appends only the call line itself, marked with its bypass level.
  await h.commands.guard.handler('bypass routine prompt', h.ctx);
  const before = readFileSync(auditFile, 'utf8');
  assert.equal(await h.call('bash', {command: 'python3 -c "print(2)"'}), undefined, 'the bypassed call runs');
  const added = readFileSync(auditFile, 'utf8').slice(before.length);
  assert.ok(!added.includes('"decision"'), 'no checker ran for the bypassed call');
  assert.ok(added.includes('"bypass"'), 'the call is marked as bypassed');
});
