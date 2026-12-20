import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {checkersFor, combine, endpointCount, endpointOf, parseModelSettings, pickChecker, riskOf, MODEL_DEFAULTS} from '../.pi/lib/guard-models.ts';
import {appendAudit, auditText} from '../.pi/lib/guard-audit.ts';

const work = {provider: 'ollama', id: 'qwen3.8-27b', baseUrl: 'http://192.168.1.69:8080/v1'};
const other = {provider: 'cloud', id: 'big', baseUrl: 'https://api.example.com/v1'};
const sibling = {provider: 'ollama', id: 'small-3b', baseUrl: 'http://192.168.1.69:8080/v1/'};
const catalog = new Map([work, other, sibling].map(m => [`${m.provider}/${m.id}`, m]));
const find = (provider, id) => catalog.get(`${provider}/${id}`);

test('a model may not review its own session: same model at the same address is refused', () => {
  const same = pickChecker('ollama/qwen3.8-27b', work, find);
  assert.equal(same.checker, undefined);
  assert.match(same.problem, /may not approve its own work/);
  // localhost spelled three ways is one server
  assert.equal(endpointOf({provider: 'p', id: 'm', baseUrl: 'http://127.0.0.1:8080'}), endpointOf({provider: 'p', id: 'm', baseUrl: 'http://localhost:8080/'}));
  assert.equal(pickChecker('cloud/big', work, find).independence, 'different-endpoint');
  assert.equal(pickChecker('ollama/small-3b', work, find).independence, 'same-endpoint');
  assert.match(pickChecker('ollama/nope', work, find).problem, /isn't one of pi's models/);
  assert.match(pickChecker('cloud/big', undefined, find).problem, /no current model/);
  assert.equal(endpointCount([work, sibling]), 1);
  assert.equal(endpointCount([work, other]), 2);
});

test('bad settings never loosen anything', () => {
  assert.deepEqual(parseModelSettings(undefined).settings, MODEL_DEFAULTS);
  const bad = parseModelSettings('{"modelCheck":"yes please","judge":"always","first":"both"}');
  assert.equal(bad.settings.modelCheck, 'off');
  assert.equal(bad.settings.judge, 'check-rules-only');
  assert.equal(bad.problems.length, 3);
  assert.equal(parseModelSettings('{oops').settings.modelCheck, 'off');
});

test('warnings climb with the risk, and the top level needs RUN', () => {
  const level = o => riskOf(o);
  assert.equal(level({dial: 'ask-before-anything-leaves', judgeActive: true}).confirm, 'none');
  assert.equal(level({dial: 'trust-the-model', independence: 'different-endpoint', judgeActive: true}).confirm, 'enter');
  assert.equal(level({dial: 'trust-the-model', independence: 'same-endpoint', judgeActive: true}).confirm, 'yes');
  assert.equal(level({dial: 'dave-take-the-wheel', judgeActive: true}).confirm, 'yes'); // the wheel alone, as before
  assert.equal(level({dial: 'dave-take-the-wheel', independence: 'same-endpoint', judgeActive: false}).confirm, 'RUN');
  assert.ok(level({dial: 'dave-take-the-wheel', independence: 'different-endpoint', judgeActive: false}).level
    > level({dial: 'dave-take-the-wheel', independence: 'different-endpoint', judgeActive: true}).level);
});

test('who is asked: only check decisions are eligible, and the stricter answer wins', () => {
  const ask = (settings, extra) => checkersFor({settings: {...MODEL_DEFAULTS, ...settings}, dial: 'trust-the-model', viaCheckRule: false, modelUsable: true, judgeConnected: true, ...extra});
  assert.deepEqual(ask({}), []);
  assert.deepEqual(ask({judge: 'on'}), []);
  assert.deepEqual(ask({judge: 'on', first: 'judge'}, {viaCheckRule:true}), ['judge', 'model']);
  assert.deepEqual(ask({}, {viaCheckRule: true}), ['model', 'judge']);
  assert.deepEqual(ask({judge: 'off'}, {viaCheckRule: true}), ['model']);
  assert.deepEqual(ask({}, {dial: 'ask-before-anything-leaves'}), []);
  assert.deepEqual(ask({}, {modelUsable: false, viaCheckRule: true}), ['judge']);
  assert.equal(combine(['allow', 'allow']), 'allow');
  assert.equal(combine(['allow', 'ask']), 'ask');
  assert.equal(combine(['allow', 'error']), 'ask');
  assert.equal(combine(['ask', 'never']), 'never');
  assert.equal(combine([]), 'ask');
});

test('the audit log masks secrets, cuts long text, and keeps one JSON line per entry', () => {
  assert.doesNotMatch(auditText('curl -H "Authorization: Bearer abc123def456" https://x'), /abc123def456/);
  assert.doesNotMatch(auditText('deploy --api-key=sk-abcdefghijklmnop1234'), /sk-abcdefghijklmnop1234/);
  assert.ok(auditText('x'.repeat(500)).length <= 201);
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'dave-audit-')), 'sub', 'guard-audit.jsonl');
  assert.equal(appendAudit(file, {event: 'decision', tool: 'bash', final: 'ask'}), undefined);
  assert.equal(appendAudit(file, {event: 'setting', what: 'judge', to: 'on'}), undefined);
  const lines = readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(lines.map(l => l.event), ['decision', 'setting']);
  assert.ok(lines[0].ts);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test('a public model endpoint needs TRUST typed twice; loopback and private grants keep one confirm', async () => {
  const {editTrust, parseGrants} = await import('../.pi/lib/guard-model-trust.ts');
  const pub = {provider: 'cloud', id: 'big', baseUrl: 'https://api.example.com/v1'};
  const loop = {provider: 'local', id: 'one', baseUrl: 'http://localhost:11434/v1'};
  let inputCalls = 0, typed = 'TRUST';
  const ui = () => ({select: async (_t, options) => options[0], confirm: async () => true, input: async () => { inputCalls++; return typed; }});

  const granted = await editTrust(ui(), [pub], []);
  assert.equal(granted?.trustedModel, true);
  assert.equal(granted?.allowPublic, true, 'a public grant records the extra opt-in');
  assert.equal(inputCalls, 1);

  typed = 'sure, go ahead';
  assert.equal(await editTrust(ui(), [pub], []), undefined, 'anything but TRUST changes nothing');
  assert.equal(inputCalls, 2);

  const looped = await editTrust(ui(), [loop], []);
  assert.equal(looped?.trustedModel, true);
  assert.equal(looped?.allowPublic, undefined);
  assert.equal(inputCalls, 2, 'no typed word for a loopback endpoint');

  const row = {provider: 'cloud', modelId: 'big', baseUrl: 'https://api.example.com/v1', trustedModel: true};
  const refused = parseGrants([row]);
  assert.ok(!Array.isArray(refused) && /public/.test(refused.problem), 'a public trusted grant without allowPublic is refused');
  const okList = parseGrants([{...row, allowPublic: true}]);
  assert.ok(Array.isArray(okList) && okList[0].allowPublic === true);
  assert.ok(Array.isArray(parseGrants([{provider: 'ollama', modelId: 'm', baseUrl: 'http://127.0.0.1:11434/v1', trustedModel: true}])), 'a loopback grant needs no allowPublic');
});
