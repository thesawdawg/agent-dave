import test from 'node:test';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {runWorldAction} from '../.pi/lib/world-actions.ts';
import {readRoom} from '../.pi/lib/world-agents.ts';
import {WorldServer} from '../.pi/lib/world-server.ts';

test('only known actions reach manager-dave, as plain arguments', async () => {
  const ran = [];
  const tools = {mdave: async args => { ran.push(args); }, terminal: async args => { ran.push(args); return true; }};
  const act = request => runWorldAction({session: 'abc-1', ...request}, tools);
  assert.equal((await act({action: 'answer', choice: 'once', ref: '0123456789abcdef'})).ok, true);
  assert.equal((await act({action: 'message', text: ' run the tests; $(id) '})).ok, true);
  assert.equal((await act({action: 'terminal'})).ok, true);
  assert.deepEqual(ran.splice(0), [
    ['answer', '--ref', '0123456789abcdef', '--', 'abc-1', 'once'], ['reply', '--', 'abc-1', 'run the tests; $(id)'], ['attach', 'abc-1'],
  ]);
  for (const bad of [
    {action: 'answer', choice: 'always', ref: '0123456789abcdef'}, {action: 'answer', choice: 'once'}, {action: 'answer', choice: 'once', ref: '--help'},
    {action: 'message', text: '!rm -r x'}, {action: 'message', text: '/permissions'}, {action: 'message', text: 'one\ntwo'},
    {action: 'terminal', session: '--help'}, {action: 'terminal', session: 'a"; do script "x'}, {action: 'kill'},
  ]) assert.equal((await act(bad)).ok, false, JSON.stringify(bad));
  assert.deepEqual(ran, []);
});

test("only World's own page can act", async t => {
  const server = new WorldServer(fileURLToPath(new URL('../world', import.meta.url)));
  t.after(() => server.close());
  const asked = [];
  const {localUrl} = await server.start({}, undefined, async request => { asked.push(request); return {ok: true, message: 'Done.'}; });
  const url = new URL(localUrl);
  const post = headers => fetch(new URL('/api/act', url), {method: 'POST', body: '{"action":"x"}', headers: {
    Authorization: `Bearer ${url.hash.slice(1)}`, 'Content-Type': 'application/json', Origin: url.origin, ...headers,
  }}).then(response => response.status);
  assert.equal(await post({}), 200);
  assert.equal(await post({Authorization: 'Bearer wrong'}), 401);
  assert.equal(await post({Origin: 'http://evil.example'}), 403);
  assert.equal(await post({'Content-Type': 'text/plain'}), 403);
  assert.deepEqual(asked, [{action: 'x'}]);
});

test('Allow is offered only for a request that is shown whole and unaltered', async () => {
  const row = {session_id: 'a', harness: 'claude', status: 'waiting', cwd: tmpdir(), alive: true, owned: true, mdave_id: 'ab12cd', status_since: 1, tool: 'Bash', detail: 'Allow Bash: x?', prompt_ref: '0123456789abcdef', prompt: 'npm test\n--watch'};
  const offered = async change => {
    const {agents} = await readRoom({cwd: tmpdir(), agentDir: tmpdir(), current: {id: 'a', title: '', started: ''}, listSessions: async () => JSON.stringify([{...row, ...change}])});
    return agents[0].prompt && [agents[0].prompt.allow, agents[0].prompt.deny];
  };
  assert.deepEqual(await offered({}), [true, true]);
  assert.deepEqual(await offered({prompt: ''}), [false, true]);
  assert.deepEqual(await offered({prompt: 'deploy --token=supersecretvalue123'}), [false, true]);
  assert.deepEqual(await offered({prompt: 'echo \u202Etxt.exe'}), [false, true]);
  assert.deepEqual(await offered({prompt_ref: undefined}), [false, false]);
  assert.deepEqual(await offered({harness: 'pi'}), [false, false]);
  assert.equal(await offered({owned: false}), undefined);
});
