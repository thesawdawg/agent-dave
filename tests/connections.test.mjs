import test from 'node:test';
import assert from 'node:assert/strict';
import {classify, nameFor, tagFor} from '../.pi/lib/connections/purposes.ts';
import {planUpdate} from '../.pi/lib/connections/plan.ts';

test('purposes: tools make an agent, decision models are never chat models, a name you wrote is kept', () => {
  const agent = classify({id: 'qwen3-27b', caps: ['completion', 'tools', 'vision', 'thinking']});
  assert.equal(tagFor(agent.purposes), '[agent·vision·reasoning]');
  assert.equal(tagFor(classify({id: 'plain-7b', caps: []}).purposes), '[chat]');
  assert.equal(tagFor(classify({id: 'clef-flash-q4_k_m', caps: []}).purposes), '[decision-s1]');
  assert.equal(tagFor(classify({id: 'clef:27b', caps: ['decision']}).purposes), '[decision-s1]');
  assert.equal(tagFor(classify({id: 'jev-latest', caps: []}).purposes), '[decision]');
  assert.ok(classify({id: 'nomic-embed-text', caps: []}).drop, 'an embedding model is dropped, not tagged');
  assert.equal(nameFor(undefined, 'qwen3-27b', agent.purposes), '[agent·vision·reasoning] qwen3-27b');
  assert.equal(nameFor('[chat] qwen3-27b', 'qwen3-27b', agent.purposes), '[agent·vision·reasoning] qwen3-27b', 'an old DAVE tag is replaced, not stacked');
  assert.equal(nameFor('My favourite', 'qwen3-27b', agent.purposes), 'My favourite');
});

test('update: syncs a DAVE provider, only reports on others, repairs a bad default, and a second run changes nothing', () => {
  const models = {providers: {
    endpoint: {baseUrl: 'http://lab/api', models: [{id: 'clef-flash'}, {id: 'gone-7b'}, {id: 'big-70b', name: 'Mine', _launch: true}]},
    ollama: {baseUrl: 'http://other', models: [{id: 'old-7b'}]},
  }};
  const servers = {
    endpoint: {reachable: true, facts: [{id: 'clef-flash', caps: []}, {id: 'big-70b', caps: ['tools']}, {id: 'new-9b', caps: ['tools', 'vision']}]},
    ollama: {reachable: true, facts: [{id: 'new-ollama', caps: []}]},
  };
  const input = {models, settings: {defaultProvider: 'endpoint', defaultModel: 'clef-flash'}, servers, writable: new Set(['endpoint'])};
  const plan = planUpdate(input);

  const endpoint = plan.models.providers.endpoint.models;
  assert.deepEqual(endpoint.map((m) => m.id), ['clef-flash', 'big-70b', 'new-9b'], 'gone model removed, new one added, order kept');
  assert.equal(endpoint[0].name, '[decision-s1] clef-flash');
  assert.equal(endpoint[1].name, 'Mine', 'a name the user wrote is kept');
  assert.equal(endpoint[1]._launch, true, 'keys DAVE does not know are kept');
  assert.deepEqual(plan.models.providers.ollama, models.providers.ollama, 'a provider DAVE did not create is untouched');
  assert.deepEqual([plan.settings.defaultProvider, plan.settings.defaultModel], ['endpoint', 'big-70b'], 'the default moves off the decision model, to an agent');
  assert.ok(plan.changes.some((c) => c.provider === 'ollama' && !c.applied), 'the other provider is reported on');

  const again = planUpdate({...input, models: plan.models, settings: plan.settings});
  assert.equal(again.modelsChanged || again.settingsChanged, false, 'running it again changes nothing');
  const builtIn = planUpdate({...input, settings: {defaultProvider: 'anthropic', defaultModel: 'claude-x'}});
  assert.equal(builtIn.settings.defaultModel, 'claude-x', 'a default on a provider not in models.json is left alone');
});
