import test from 'node:test';
import assert from 'node:assert/strict';
import '../world/story.js';

const Story = globalThis.DaveStory;

test('a call stops at the gate that settled it and the gates after it were skipped', () => {
  const walk = Story.walkCall({final: 'block', by: 'protection', protection: {what: '~/.aws/credentials', asked: false}, checks: [], answers: []});
  assert.deepEqual(walk.stops.map(stop => stop.state), ['decided', 'dark', 'dark', 'dark', 'dark', 'dark']);
  assert.match(walk.headline, /BLOCKED/);
  const asked = Story.walkCall({final: 'allow', by: 'you', first: {layer: 'rules', says: 'ask', source: 'rule 3', why: 'files change'},
    checks: [{by: 'judge', who: 'j', verdict: 'ask', detail: 'unsure'}], answers: [{label: 'Yes, once', kind: 'once'}]});
  assert.deepEqual(asked.stops.map(stop => stop.state), ['pass', 'pass', 'pass', 'dark', 'pass', 'decided']);
  assert.equal(asked.stops[5].says, 'yes');
});

test('the Gatehouse uses the recorded checker order', () => {
  const walk = Story.walkCall({final: 'block', by: 'model', first: {layer: 'rules', says: 'check', source: 'rule 7', why: 'writes'},
    checks: [{by: 'judge', who: 'judge', verdict: 'allow'}, {by: 'model', who: 'reviewer', verdict: 'never'}], answers: []});
  assert.deepEqual(walk.stops.slice(3).map(stop => [stop.gate.id, stop.state]), [['judge', 'pass'], ['model', 'decided'], ['you', 'dark']]);
});
