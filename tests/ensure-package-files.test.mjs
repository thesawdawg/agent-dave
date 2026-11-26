import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, unlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {ensurePackageFiles} from '../scripts/ensure-package-files.mjs';

function fixture(git = true) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dave-resources-'));
  const put = (file, text) => {
    const target = path.join(dir, file);
    mkdirSync(path.dirname(target), {recursive: true});
    writeFileSync(target, text);
  };
  put('package.json', JSON.stringify({pi: {extensions: ['.pi/extensions/dave.ts'], skills: ['skills/dave']}}));
  put('.pi/extensions/dave.ts', 'shipped extension');
  put('.pi/lib/helper.ts', 'shipped helper');
  put('skills/dave/SKILL.md', 'shipped skill');
  for (const file of ['AGENTS.md', '.pi/guard.jsonc', '.pi/guard.schema.json', 'templates/guard.jsonc']) put(file, 'template');
  if (git) {
    execFileSync('git', ['init', '-q', dir]);
    execFileSync('git', ['-C', dir, 'add', '.']);
  }
  return {dir, put};
}

test('setup restores missing tracked resources but keeps local edits', () => {
  const {dir, put} = fixture();
  unlinkSync(path.join(dir, '.pi/lib/helper.ts'));
  unlinkSync(path.join(dir, 'skills/dave/SKILL.md'));
  put('.pi/extensions/dave.ts', 'my local extension');
  assert.deepEqual(ensurePackageFiles(dir), ['.pi/lib/helper.ts', 'skills/dave/SKILL.md']);
  assert.equal(readFileSync(path.join(dir, '.pi/lib/helper.ts'), 'utf8'), 'shipped helper');
  assert.equal(readFileSync(path.join(dir, '.pi/extensions/dave.ts'), 'utf8'), 'my local extension');
  assert.deepEqual(ensurePackageFiles(dir), []);
});

test('setup fails clearly if a required archive file has no repair source', () => {
  const {dir} = fixture(false);
  assert.deepEqual(ensurePackageFiles(dir), []);
  unlinkSync(path.join(dir, 'skills/dave/SKILL.md'));
  assert.throws(() => ensurePackageFiles(dir), /skills\/dave\/SKILL\.md/);
});

test('setup does not follow a resource symlink out of the package', () => {
  const {dir} = fixture();
  const destination = path.join(tmpdir(), path.basename(dir) + '-outside');
  const file = path.join(dir, '.pi/lib/helper.ts');
  unlinkSync(file);
  symlinkSync(destination, file);
  assert.throws(() => ensurePackageFiles(dir), /symlink.*\.pi\/lib\/helper\.ts/i);
  assert.equal(existsSync(destination), false);
});
