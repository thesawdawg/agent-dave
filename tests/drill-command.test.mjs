// /guard drill command logic: action validation, the local-terminal gate, and what each
// action starts, opens and reports. Driven through a fake env, like world-command's tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {runDrillCommand} from '../.pi/lib/drill-command.ts';

const fakeEnv = (overrides = {}) => {
  const calls = [];
  const env = {
    local: true,
    start: async (mode) => {
      calls.push(['start', mode]);
      return {localUrl: 'http://127.0.0.1:8791', lanUrls: mode === 'lan' ? ['http://192.168.1.5:8791'] : []};
    },
    close: async () => { calls.push(['close']); return true; },
    open: async (url) => { calls.push(['open', url]); return true; },
    notify: (text, level) => { calls.push(['notify', text, level]); },
    ...overrides,
  };
  return {env, calls};
};

test('an unknown action warns and changes nothing', async () => {
  const {env, calls} = fakeEnv();
  await runDrillCommand('sideways', env);
  assert.deepEqual(calls.map((c) => c[0]), ['notify']);
  assert.match(String(calls[0][1]), /Usage: \/guard drill \[open \| lan \| stop\]/);
  assert.equal(calls[0][2], 'warning');
});

test('open starts on this machine, opens the browser and reports the loopback link', async () => {
  const {env, calls} = fakeEnv();
  await runDrillCommand('', env);
  assert.deepEqual(calls.map((c) => c[0]), ['start', 'open', 'notify']);
  assert.equal(calls[0][1], 'local');
  assert.equal(calls[1][1], 'http://127.0.0.1:8791');
  assert.match(String(calls[2][1]), /this machine only/);
  assert.match(String(calls[2][1]), /http:\/\/127\.0\.0\.1:8791/);
  assert.match(String(calls[2][1]), /\/guard drill stop/);
});

test('lan starts the LAN mode and reports every private link', async () => {
  const {env, calls} = fakeEnv();
  await runDrillCommand('lan', env);
  assert.equal(calls[0][1], 'lan');
  assert.match(String(calls[2][1]), /private IPv4 LAN/);
  assert.match(String(calls[2][1]), /192\.168\.1\.5:8791/);
});

test('stop closes the server, and says so when there was none', async () => {
  const running = fakeEnv();
  await runDrillCommand('stop', running.env);
  assert.deepEqual(running.calls.map((c) => c[0]), ['close', 'notify']);
  assert.match(String(running.calls[1][1]), /closed/);
  const idleCalls = [];
  const idle = fakeEnv({close: async () => { idleCalls.push(['close']); return false; }});
  await runDrillCommand('stop', idle.env);
  assert.deepEqual(idleCalls.map((c) => c[0]), ['close']);
  assert.match(String(idle.calls[0][1]), /not running/);
});

test('without a local terminal the drill refuses instead of starting', async () => {
  const {env, calls} = fakeEnv({local: false});
  await runDrillCommand('open', env);
  assert.deepEqual(calls.map((c) => c[0]), ['notify']);
  assert.match(String(calls[0][1]), /local Pi terminal/);
});

test('a failing start is reported, not thrown', async () => {
  const {env, calls} = fakeEnv({start: async () => { throw new Error('port busy'); }});
  await runDrillCommand('open', env);
  assert.deepEqual(calls.map((c) => c[0]), ['notify']);
  assert.match(String(calls[0][1]), /port busy/);
  assert.equal(calls[0][2], 'warning');
});