import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';

test('DAVE is portable as cloned: no symlinks are tracked and every skill the package declares is in the repo', () => {
  const symlinks = execFileSync('git', ['ls-files', '-s'], {encoding: 'utf8'}).split('\n').filter(line => line.startsWith('120000')).map(line => line.split('\t')[1]);
  assert.deepEqual(symlinks, []);
  for (const skill of JSON.parse(readFileSync('package.json', 'utf8')).pi.skills) assert.ok(existsSync(`${skill}/SKILL.md`), `${skill} is declared but missing`);
});
