import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {appendAudit, AUDIT_FILE_NAME} from '../.pi/lib/guard-audit.ts';
import {callEntry, newTrace} from '../.pi/lib/guard-trail.ts';
import {buildWorld} from '../.pi/lib/world-data.ts';
import {publishWorld, dataScript} from '../.pi/lib/world-launch.ts';
import '../world/story.js';

const Story = globalThis.DaveStory;
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function logCall(file, facts, trace, when) {
  appendAudit(file, callEntry({tool: 'bash', cwd: '/home/u/proj', dial: 'ask-before-changes', session: 's1', blocked: false, ...facts}, trace), when);
}

test('a call stops at the gate that settled it, and the gates after it were never asked', () => {
  const walk = Story.walkCall({final: 'block', by: 'protection', protection: {what: '~/.aws/credentials', asked: false}, checks: [], answers: []});
  assert.deepEqual(walk.stops.map(s => s.state), ['decided', 'dark', 'dark', 'dark', 'dark', 'dark']);
  assert.match(walk.headline, /BLOCKED/);
  const asked = Story.walkCall({final: 'allow', by: 'you', first: {layer: 'rules', says: 'ask', source: 'rule 3', why: 'delete files'},
    checks: [{by: 'judge', who: 'j', verdict: 'ask', detail: 'unsure'}], answers: [{label: 'Yes, once', kind: 'once'}]});
  assert.deepEqual(asked.stops.map(s => s.state), ['pass', 'pass', 'pass', 'dark', 'pass', 'decided']);
  assert.equal(asked.stops[5].says, 'yes');
});

test('the audit lines become districts and sessions; torn lines and old events are skipped; only sessions with logged calls appear', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dave-world-'));
  const file = path.join(dir, AUDIT_FILE_NAME);
  const first = new Date('2026-11-14T10:00:00Z');
  logCall(file, {input: {command: 'ls'}}, Object.assign(newTrace(), {first: {layer: 'rules', says: 'allow', source: 'rule 1', why: 'look'}}), first);
  logCall(file, {input: {command: 'git push'}, blocked: true}, Object.assign(newTrace(), {first: {layer: 'rules', says: 'never', source: 'rule 2', why: 'push'}}), new Date('2026-11-14T10:05:00Z'));
  appendAudit(file, {event: 'decision', tool: 'bash'});
  writeFileSync(file, readFileSync(file, 'utf8') + '{"torn":\n');
  const world = buildWorld([`${file}.1`, file], path.join(dir, 'sessions'));
  assert.equal(world.calls, 2);
  const [district] = world.districts;
  assert.equal(district.name, 'proj');
  const [session] = district.sessions;
  assert.deepEqual([session.calls.length, session.allowed, session.blocked, session.by.rules], [2, 1, 1, 2]);
  assert.equal(Story.roofOf(session), 'blocked');
});

test('publishing copies the page and writes the data as a script that cannot end itself early', () => {
  const agent = mkdtempSync(path.join(tmpdir(), 'dave-agent-'));
  mkdirSync(agent, {recursive: true});
  logCall(path.join(agent, AUDIT_FILE_NAME), {input: {command: 'echo </script><b>'}}, newTrace(), new Date());
  const made = publishWorld(root, agent);
  for (const f of ['index.html', 'game.js', 'story.js', 'atlas.js', 'assets/sprites.png', 'assets/fonts/PressStart2P-Regular.ttf', 'data.js']) assert.ok(existsSync(path.join(made.dir, f)), f);
  const data = readFileSync(path.join(made.dir, 'data.js'), 'utf8');
  assert.doesNotMatch(data, /<\/script>/);
  assert.match(dataScript(made.world), /^window\.DAVE_WORLD = /);
});
