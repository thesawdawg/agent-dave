import test from 'node:test';
import assert from 'node:assert/strict';
import {appendFile, mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {appendAudit, AUDIT_FILE_NAME} from '../.pi/lib/guard-audit.ts';
import {TaskBoard} from '../.pi/lib/board.ts';
import {readWorkshop} from '../.pi/lib/world-workshop.ts';
import {WorldServer, allowWorldRequest} from '../.pi/lib/world-server.ts';
import {runWorldCommand} from '../.pi/lib/world-command.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

test('the workbench shows recorded facts and only journals for the current project', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dave-workshop-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const cwd = path.join(dir, 'garden');
  const sessionsDir = path.join(dir, 'sessions');
  await mkdir(sessionsDir);
  const started = '2026-11-14T10:00:00.000Z';
  const when = new Date('2026-11-14T10:02:00Z');
  const sessionFile = (id, folder, name) => writeFile(path.join(sessionsDir, `${id}.jsonl`), [
    {type: 'session', cwd: folder, id, timestamp: started},
    {type: 'message', message: {role: 'user', content: 'private raw prompt'}},
    {type: 'session_info', name},
  ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
  await sessionFile('s1', cwd, 'Plant the seedlings');
  await sessionFile('s2', cwd, 'Empty journal');
  await sessionFile('s3', path.join(dir, 'elsewhere'), 'private other project');
  const audit = path.join(dir, AUDIT_FILE_NAME);
  appendAudit(audit + '.1', {event: 'call', cwd, session: 's1', tool: 'read', text: 'read seeds.md', final: 'allow', by: 'rules'}, when);
  appendAudit(audit, {event: 'call', cwd, session: 's1', tool: 'bash', text: 'echo token=secret-example', final: 'block', by: 'you'}, when);
  appendAudit(audit, {event: 'call', cwd: path.join(dir, 'elsewhere'), session: 's3', tool: 'read', text: 'private other call', final: 'allow', by: 'rules'}, when);
  appendAudit(audit, {event: 'setting', cwd, private: 'private other setting'}, when);
  await appendFile(audit, '{"torn":\n');
  const board = new TaskBoard();
  board.apply('start', 'Plant the seedlings');
  board.apply('decision', 'Use cedar beds');
  board.apply('plan', 'Keep the beds watered');
  board.apply('evidence', '217 tests passed', {ran: true});
  const workshop = await readWorkshop({
    cwd, agentDir: dir, sessionsDir, board: board.state, savedAt: started,
    current: {id: 'new', title: '', started}, now: when,
  });
  assert.equal(workshop.project, 'garden');
  assert.equal(workshop.checkpoint.decision, 'Use cedar beds');
  assert.deepEqual(workshop.checkpoint.evidence, [{source: 'ran', text: '217 tests passed'}]);
  assert.equal(workshop.checkpoint.plan[0], 'Keep the beds watered');
  assert.equal(workshop.sessions[0].id, 'new');
  assert.equal(workshop.sessions.find(s => s.id === 's2').calls.length, 0);
  assert.deepEqual(workshop.sessions.find(s => s.id === 's1').calls.map(c => c.final), ['allow', 'block']);
  assert.doesNotMatch(JSON.stringify(workshop), /private raw prompt|private other|secret-example/);
});

test('workshop server accepts a scoped key and stops serving on close', async t => {
  const server = new WorldServer(path.join(root, 'world'));
  t.after(() => server.close());
  const snapshot = {project: 'Example'};
  const opened = await server.start('local', async () => snapshot);
  const url = new URL(opened.localUrl);
  assert.equal(url.hostname, '127.0.0.1');
  const page = await fetch(url);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /DAVE World/);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  const api = new URL('/api/workshop', url);
  assert.equal((await fetch(api)).status, 401);
  const headers = {Authorization: `Bearer ${url.hash.slice(1)}`};
  assert.equal((await fetch(api, {method: 'POST', headers})).status, 405);
  assert.deepEqual(await (await fetch(api, {headers})).json(), snapshot);
  assert.equal((await fetch(new URL('/package.json', url), {headers})).status, 404);
  assert.equal((await server.start('local', async () => snapshot)).localUrl, opened.localUrl);
  assert.equal(await server.close(), true);
  assert.equal(await server.close(), false);
  await assert.rejects(fetch(api, {headers}));
});

test('LAN requests require a matching host and a peer on an eligible IPv4 subnet', () => {
  const localNetworks = [{address: '192.168.4.10', cidr: '192.168.4.10/24'}];
  const args = {port: 1234, networks: localNetworks};
  assert.equal(allowWorldRequest(args, '192.168.4.10:1234', '192.168.4.17'), true);
  assert.equal(allowWorldRequest(args, 'evil.example:1234', '127.0.0.1'), false);
  assert.equal(allowWorldRequest(args, '192.168.4.10:1234', '192.168.5.17'), false);
  assert.equal(allowWorldRequest(args, '127.0.0.1:1234', '127.0.0.1'), true);
  assert.equal(allowWorldRequest({port: 1234, networks: []}, '127.0.0.1:1234', '192.168.4.17'), false);
});

test('switching from LAN to loopback closes the old listener and revokes its key', async t => {
  const server = new WorldServer(path.join(root, 'world'));
  t.after(() => server.close());
  const snapshot = async () => ({project: 'LAN fixture'});
  let lan;
  try { lan = await server.start('lan', snapshot); }
  catch (error) {
    if (!error.message.startsWith('No private IPv4 LAN address')) throw error;
    t.skip('This host has no private IPv4 interface');
    return;
  }
  const url = new URL(lan.lanUrls[0]);
  const api = new URL('/api/workshop', url);
  const headers = {Authorization: `Bearer ${url.hash.slice(1)}`};
  assert.equal((await fetch(api, {signal: AbortSignal.timeout(3000)})).status, 401);
  assert.deepEqual(await (await fetch(api, {headers, signal: AbortSignal.timeout(3000)})).json(), await snapshot());
  const local = new URL((await server.start('local', snapshot)).localUrl);
  assert.notEqual(local.hash, url.hash);
  assert.equal((await fetch(new URL('/api/workshop', local), {headers})).status, 401);
  await assert.rejects(fetch(api, {headers, signal: AbortSignal.timeout(3000)}));
});

test('open and start select LAN, soft-open selects loopback, and close is idempotent', async () => {
  const calls = [];
  const notices = [];
  const deps = {
    local: true,
    start: async mode => {
      calls.push(mode);
      return {localUrl: 'http://127.0.0.1:1234/#key', lanUrls: mode === 'lan' ? ['http://192.168.4.10:1234/#key'] : []};
    },
    close: async () => false,
    open: async () => true,
    notify: text => notices.push(text),
  };
  for (const action of ['', 'soft-open', 'open', 'start', 'close', 'open extra']) await runWorldCommand(action, deps);
  await runWorldCommand('open', {...deps, local: false});
  assert.deepEqual(calls, ['local', 'local', 'lan', 'lan']);
  assert.match(notices[2], /192\.168\.4\.10/);
  assert.match(notices[4], /already closed/);
  assert.match(notices[5], /Usage/);
  assert.match(notices[6], /local Pi terminal/);
});
