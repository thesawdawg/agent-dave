import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, statSync} from 'node:fs';
import {mkdtemp, rm, utimes} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {WorldServer} from '../.pi/lib/world-server.ts';
import {IDLE_MS, WorldHost} from '../.pi/lib/world-host.ts';

const assets = fileURLToPath(new URL('../world', import.meta.url));

async function sessions(t, workedAt = async () => 0) {
  const dir = await mkdtemp(path.join(tmpdir(), 'dave-host-'));
  const file = path.join(dir, 'dave-world.json');
  const idle = [];
  const make = name => new WorldHost({
    file, server: new WorldServer(assets), workedAt, onIdle: () => idle.push(name), data: () => ({'/api/room': async () => name}),
  });
  const hosts = [make('one'), make('two')];
  t.after(async () => { for (const host of hosts) await host.close(); await rm(dir, {recursive: true, force: true}); });
  return {file, idle, hosts};
}
const ask = async link => {
  const url = new URL(link);
  return (await fetch(new URL('/api/room', url), {headers: {Authorization: `Bearer ${url.hash.slice(1)}`}})).json();
};

test('a second session shares World and carries it on when the first one ends', async t => {
  const {file, hosts: [one, two]} = await sessions(t);
  const {localUrl} = await one.open();
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal((await two.open()).localUrl, localUrl);
  assert.equal(await ask(localUrl), 'one');
  await one.leave();
  await two.tick();
  assert.equal(await ask(localUrl), 'two');
  // Closing from a session that does not host it ends it at the host's next check.
  assert.equal(await one.close(), true);
  await two.tick();
  await assert.rejects(ask(localUrl));
});

test('World closes after an hour without work, and an old one is not brought back', async t => {
  let worked = Date.now();
  const {file, idle, hosts: [one, two]} = await sessions(t, async () => worked);
  const {localUrl} = await one.open();
  const start = Date.now();
  worked = start + IDLE_MS / 2;
  await one.tick(start + IDLE_MS + 60_000);
  assert.equal(await ask(localUrl), 'one');
  await one.tick(start + 2 * IDLE_MS);
  assert.deepEqual(idle, ['one']);
  assert.equal(existsSync(file), false);
  await assert.rejects(ask(localUrl));

  const later = await one.open();
  await one.leave();
  const old = new Date(Date.now() - 60_000);
  await utimes(file, old, old);
  await two.tick();
  await assert.rejects(ask(later.localUrl));
});
