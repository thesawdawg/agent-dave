import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {stagePackage} from '../scripts/pack-core.mjs';

test('setup from the installed package keeps the existing pi, saves the model and adds dave-android', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pi-dave-android-'));
  const pkg = path.join(root, 'node_modules/pi-dave-android');
  cpSync(stagePackage('android'), pkg, {recursive: true});
  const prefix = path.join(root, 'com.termux/files/usr'), bin = path.join(prefix, 'bin'), home = path.join(root, 'home');
  for (const dir of [bin, path.join(home, 'storage/shared')]) mkdirSync(dir, {recursive: true});
  // A pretend Termux: every program setup or start may run, each writing down that it was called.
  const log = path.join(root, 'calls');
  for (const name of ['pi', 'pkg', 'curl', 'rg', 'file', 'llama-server', 'getprop', 'termux-setup-storage']) {
    writeFileSync(path.join(bin, name), `#!/bin/sh\necho "${name} $* in $PWD" >> '${log}'\necho 1.11.0\n`);
    chmodSync(path.join(bin, name), 0o755);
  }
  const env = {HOME: home, PREFIX: prefix, PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`};
  const bash = (...args) => spawnSync('bash', args, {cwd: home, env, encoding: 'utf8'});

  const setup = bash(path.join(pkg, 'scripts/android-setup.sh'), '--provider', 'local', '--model', 'Example/Tiny-GGUF:Q4_0');
  assert.equal(setup.status, 0, setup.stdout + setup.stderr);
  assert.match(setup.stdout, /dave-android start/);
  assert.equal(JSON.parse(readFileSync(path.join(home, '.dave/android/hardware.json'), 'utf8')).modelId, 'Tiny');
  assert.doesNotMatch(readFileSync(log, 'utf8'), /^(curl|pkg)/m, 'it must not replace pi or install what is there');
  assert.ok(!existsSync(path.join(home, '.bashrc')));

  // With an endpoint there is no server to start: dave-android opens pi in the folder the user is in.
  writeFileSync(path.join(home, '.dave/android/hardware.json'), JSON.stringify({provider: 'example', modelId: 'm1', ctx: 8192}));
  const start = bash(path.join(bin, 'dave-android'), 'start');
  assert.equal(start.status, 0, start.stdout + start.stderr);
  assert.ok(readFileSync(log, 'utf8').includes(`pi --model example/m1 in ${home}`));

  writeFileSync(path.join(bin, 'dave-android'), '#!/bin/sh\necho mine\n');
  assert.match(bash(path.join(pkg, 'scripts/android-setup.sh'), '--provider', 'local').stdout, /left alone/);
  assert.match(readFileSync(path.join(bin, 'dave-android'), 'utf8'), /mine/);
});
