import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {levelFor, nextVersion} from '../scripts/bump-pi-dave.mjs';

const commit = (subject, files = ['.pi/lib/board.ts'], body = '') => ({hash: 'abc1234', subject, body, files});
const shipped = new Set(['.pi/lib/board.ts', 'README.md']);

test('only commits that change what pi-dave ships call for a release, at the level their type says', () => {
  const level = (version, ...commits) => levelFor(commits, shipped, version);
  assert.equal(level('1.2.3', commit('docs: x'), commit('ci: x'), commit('test: x'), commit('chore(release): pi-dave 1.2.3')), undefined);
  assert.equal(level('1.2.3', commit('feat(skills): x', ['.pi/skills/x/SKILL.md', 'docs/skills.md'])), undefined, 'a feature the package does not ship');
  assert.equal(level('1.2.3', commit('fix: x'), commit('docs: y')), 'patch');
  assert.equal(level('1.2.3', commit('refactor: x')), 'patch', 'shipped code changed');
  assert.equal(level('1.2.3', commit('Update board')), 'patch', 'no known type, but shipped code changed');
  assert.equal(level('1.2.3', commit('fix: x'), commit('feat: y')), 'minor');
  assert.equal(level('1.2.3', commit('feat!: y')), 'major');
  assert.equal(level('0.2.0-alpha.7', commit('feat!: y')), 'minor', 'breaking is minor while 0.x');
});

test('a pre-release counts up until a bigger change needs a new base version', () => {
  assert.equal(nextVersion('0.2.0-alpha.7', 'patch'), '0.2.0-alpha.8');
  assert.equal(nextVersion('0.2.0-alpha.9', 'minor'), '0.2.0-alpha.10');
  assert.equal(nextVersion('0.2.1-alpha.3', 'minor'), '0.3.0-alpha.1');
  assert.equal(nextVersion('1.0.0-beta.2', 'major'), '1.0.0-beta.3');
  assert.equal(nextVersion('1.4.2', 'patch'), '1.4.3');
  assert.equal(nextVersion('1.4.2', 'major'), '2.0.0');
  assert.throws(() => nextVersion('1.0', 'patch'), /version/);
});

test('the script writes both versions and changelogs from the commits since the tag, and nothing when there is no release', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pi-dave-bump-'));
  const env = {...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t'};
  const git = (...a) => execFileSync('git', a, {cwd: dir, encoding: 'utf8', env}).trim();
  const run = (...args) => execFileSync(process.execPath, ['scripts/bump-pi-dave.mjs', ...args], {cwd: dir, encoding: 'utf8', env, stdio: 'pipe'});
  const read = file => readFileSync(path.join(dir, file), 'utf8');
  const save = (file, text, message) => { writeFileSync(path.join(dir, file), text); git('add', '.'); git('commit', '-q', '-m', message); };
  for (const d of ['scripts', '.pi/lib', 'packages/dave', 'packages/guard', 'packages/extra']) mkdirSync(path.join(dir, d), {recursive: true});
  for (const f of ['scripts/bump-pi-dave.mjs', '.pi/lib/version.ts']) cpSync(f, path.join(dir, f));
  for (const [name, npm, ...files] of [['dave', 'pi-dave', '.pi/lib/core.ts'], ['guard', 'pi-dave-guard', '.pi/lib/guard.ts'], ['extra', 'pi-dave-extra', '.pi/lib/extra.ts', '.pi/lib/core.ts']]) {
    writeFileSync(path.join(dir, `packages/${name}/package.json`), JSON.stringify({name: npm, version: '0.2.0-alpha.7', files: ['CHANGELOG.md', ...files]}, null, 2) + '\n');
    writeFileSync(path.join(dir, `packages/${name}/CHANGELOG.md`), `# ${name}\n\n## [0.2.0-alpha.7]\n\nOld.\n`);
  }
  git('init', '-q', '-b', 'main');
  save('.pi/lib/core.ts', 'a', 'feat: baseline');
  git('tag', 'pi-dave-v0.2.0-alpha.7');

  save('notes.md', 'a', 'feat(notes): not shipped');
  assert.match(run(), /No release/);
  assert.equal(git('status', '--short'), '');

  save('.pi/lib/core.ts', 'b', 'feat(task): add a thing');
  assert.match(run(), /0\.2\.0-alpha\.7 -> 0\.2\.0-alpha\.8 \(minor\)/);
  for (const name of ['dave', 'guard']) assert.equal(JSON.parse(read(`packages/${name}/package.json`)).version, '0.2.0-alpha.8');
  assert.match(read('packages/dave/CHANGELOG.md'), /^# dave\n\n## \[0\.2\.0-alpha\.8\]\n\n- \*\*task:\*\* add a thing\n\n## \[0\.2\.0-alpha\.7\]\n\nOld\.\n$/);
  assert.match(read('packages/guard/CHANGELOG.md'), /alpha\.8\]\n\nVersion aligned with Core/);
  assert.equal(git('status', '--short').split('\n').length, 4, 'only the two manifests and changelogs');

  // An add-on has its own tag, version and changelog.
  assert.throws(() => run('extra'), /no pi-dave-extra-v0\.2\.0-alpha\.7 tag/);
  git('checkout', '-q', '.');
  git('tag', 'pi-dave-extra-v0.2.0-alpha.7');
  save('.pi/lib/extra.ts', 'a', 'fix(extra): only the add-on');
  assert.match(run('extra'), /pi-dave-extra 0\.2\.0-alpha\.7 -> 0\.2\.0-alpha\.8 \(patch\)/);
  assert.equal(git('status', '--short').split('\n').length, 2, 'only the add-on manifest and changelog');
  git('checkout', '-q', '.');
  git('tag', 'pi-dave-v0.2.0-alpha.7', '-f');
  assert.match(run(), /No release/, 'a change to the add-on alone does not release pi-dave');
  save('.pi/lib/core.ts', 'c', 'fix: shared code');
  for (const name of ['dave', 'extra']) assert.match(run(name, '--dry-run'), /\(patch\)/, 'shared code releases every package that ships it');
});
