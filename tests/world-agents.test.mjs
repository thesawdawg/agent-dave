import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {readRoom} from '../.pi/lib/world-agents.ts';

async function scratch(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'dave-room-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  for (const folder of ['garden/.git', 'garden/src', 'invoices', 'sessions/one']) await mkdir(path.join(dir, folder), {recursive: true});
  return dir;
}
const current = {id: 'now', title: 'This one', started: '2026-12-23T10:00:00.000Z'};

test('agents from manager-dave share a room per project, and conversation text stays out', async t => {
  const dir = await scratch(t);
  const garden = path.join(dir, 'garden');
  const row = {harness: 'claude', status_since: 1798014716.3, alive: true, tool: '', detail: '', last_message: 'private reply', owned: false, mdave_id: '', title: '', name: ''};
  const rows = [
    {...row, session_id: 'a', status: 'waiting', cwd: path.join(garden, 'src'), tool: 'Bash', detail: 'deploy token=secret-example', owned: true, mdave_id: 'ab12cd'},
    {...row, session_id: 'b', status: 'working', cwd: garden, detail: 'private request'},
    {...row, session_id: 'c', status: 'working', cwd: path.join(dir, 'invoices'), tool: 'Bash', detail: 'npm test'},
    {...row, session_id: 'd', status: 'stopped', cwd: garden},
  ];
  const room = await readRoom({cwd: garden, agentDir: dir, current, listSessions: async () => JSON.stringify(rows)});
  const by = Object.fromEntries(room.agents.map(agent => [agent.id, agent]));
  assert.equal(room.source, 'manager-dave');
  assert.deepEqual(Object.keys(by), ['a', 'b', 'c', 'now']);
  assert.equal(by.a.project, by.b.project);
  assert.notEqual(by.a.project, by.c.project);
  assert.deepEqual([by.a.state, by.a.attach, by.b.doing, by.c.doing], ['waiting', 'ab12cd', 'thinking', 'testing']);
  assert.equal(new Set(room.agents.map(agent => agent.nick)).size, 4);
  assert.doesNotMatch(JSON.stringify(room), /private|secret-example/);
});

test('without manager-dave, a Pi session shows its state and tool but not its text', async t => {
  const dir = await scratch(t);
  const cwd = path.join(dir, 'garden');
  const session = (id, message) => writeFile(path.join(dir, 'sessions/one', `x_${id}.jsonl`), [
    {type: 'session', id, cwd}, {type: 'message', message},
  ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
  await session('s1', {role: 'assistant', stopReason: 'toolUse', content: [{type: 'text', text: 'private'}, {type: 'toolCall', name: 'edit', arguments: {path: 'private'}}]});
  await session('s2', {role: 'assistant', stopReason: 'stop', content: [{type: 'text', text: 'private'}]});
  const read = now => readRoom({cwd, agentDir: dir, current, now, listSessions: async () => undefined});
  const room = await read(new Date());
  assert.equal(room.source, 'pi');
  assert.deepEqual(room.agents.map(agent => [agent.id, agent.state, agent.doing]), [['now', 'idle', ''], ['s1', 'working', 'editing'], ['s2', 'idle', '']]);
  assert.doesNotMatch(JSON.stringify(room), /private/);
  const later = await read(new Date(Date.now() + 10 * 60_000));
  assert.equal(later.agents.find(agent => agent.id === 's1').state, 'unsure');
});
