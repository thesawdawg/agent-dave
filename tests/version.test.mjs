import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {bumpFor, changelogEntry, commitProblem, entriesBetween, entrySummary, latestVersion, nextVersion, parseCommit, parseSemver} from '../.pi/lib/version.ts';

let n = 0;
const c = (subject, body = '') => ({hash: `abcdef${n++}234567`, subject, body});

test('commit messages: the format is enforced, git-written messages pass, and the reason is plain', () => {
  for (const ok of ['feat(guard): add /guard models', 'fix: stop asking twice', 'feat!: drop the old file', 'chore(release): v0.2.0', 'Merge branch "x"', 'Revert "feat: y"'])
    assert.equal(commitProblem(ok), undefined, ok);
  assert.match(commitProblem('updated stuff'), /start with a type/);
  assert.match(commitProblem('wip(guard): thing'), /"wip" isn't a commit type/);
  assert.match(commitProblem('feat:no space'), /space after the colon/);
  assert.match(commitProblem('feat: ' + 'x'.repeat(120)), /too long/);
  assert.match(commitProblem('# only a comment\n'), /empty/);
});

test('the bump is the highest the commits call for; docs and chores alone make none; breaking is minor while 0.x', () => {
  const v0 = parseSemver('0.1.0'), v1 = parseSemver('1.4.2');
  assert.equal(bumpFor([c('docs: x'), c('chore: y'), c('test: z')], v0), undefined);
  assert.equal(bumpFor([c('docs: x'), c('fix(a): y')], v0), 'patch');
  assert.equal(bumpFor([c('fix: y'), c('feat: z')], v0), 'minor');
  assert.equal(bumpFor([c('feat!: z')], v0), 'minor', 'breaking at 0.x');
  assert.equal(bumpFor([c('feat!: z')], v1), 'major');
  assert.equal(bumpFor([c('fix: y', 'BREAKING CHANGE: the file moved')], v1), 'major', 'a footer counts');
  assert.equal(bumpFor([c('chore(release): v1.0.0'), c('not a commit message')], v1), undefined, 'release commits and unparsable ones are ignored');
  assert.deepEqual(nextVersion(v1, 'minor'), parseSemver('1.5.0'));
  assert.deepEqual(nextVersion(v1, 'patch'), parseSemver('1.4.3'));
  assert.deepEqual(latestVersion(['v0.9.0', 'v0.10.0', 'junk', 'v0.2.1']), parseSemver('0.10.0'), 'compared as numbers');
});

test('a changelog entry lists the commits by kind with a summary, and the in-pi reader finds the newer entries', () => {
  const entry = changelogEntry(parseSemver('0.2.0'), '2026-11-15', [c('feat(guard): cards'), c('fix(setup): keep the key'), c('feat!: new file'), c('docs: words')], 'Everything reads better.');
  assert.match(entry, /^## \[0\.2\.0\] - 2026-11-15\n\nEverything reads better\./);
  assert.match(entry, /### Breaking changes\n\n- new file/);
  assert.match(entry, /### Features\n\n- \*\*guard:\*\* cards \(abcdef\d/);
  assert.match(entry, /### Fixes\n\n- \*\*setup:\*\* keep the key/);
  assert.match(entry, /Also 1 documentation, test or maintenance change\./);
  const log = `# Changelog\n\n${entry}\n## [0.1.0] - 2026-11-01\n\nFirst.\n`;
  const newer = entriesBetween(log, parseSemver('0.1.0'));
  assert.deepEqual(newer.map((e) => `${e.version.major}.${e.version.minor}.${e.version.patch}`), ['0.2.0']);
  assert.equal(entrySummary(newer[0].body), 'Everything reads better.');
  assert.deepEqual(entriesBetween(log, parseSemver('0.2.0')), []);
});

test('release.mjs cuts the version, changelog, commit and tag from the commits, and leaves other uncommitted work alone', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dave-release-'));
  const git = (...a) => execFileSync('git', a, {cwd: dir, encoding: 'utf8', env: {...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t'}}).trim();
  mkdirSync(path.join(dir, 'scripts')); mkdirSync(path.join(dir, '.pi/lib'), {recursive: true});
  cpSync('scripts/release.mjs', path.join(dir, 'scripts/release.mjs')); cpSync('.pi/lib/version.ts', path.join(dir, '.pi/lib/version.ts'));
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({name: 'x', version: '0.1.0', type: 'module'}, null, 2) + '\n');
  git('init', '-q', '-b', 'main'); git('add', '.'); git('commit', '-q', '-m', 'feat: baseline'); git('tag', '-a', 'v0.1.0', '-m', 'baseline');
  const release = (...extra) => execFileSync(process.execPath, ['scripts/release.mjs', ...extra], {cwd: dir, encoding: 'utf8'});

  writeFileSync(path.join(dir, 'notes.md'), 'a'); git('add', 'notes.md'); git('commit', '-q', '-m', 'docs: notes');
  assert.match(release(), /Nothing to release/);
  writeFileSync(path.join(dir, 'a.txt'), 'a'); git('add', 'a.txt'); git('commit', '-q', '-m', 'feat(thing): add a');
  writeFileSync(path.join(dir, 'b.txt'), 'b'); git('add', 'b.txt'); git('commit', '-q', '-m', 'fix: repair b');
  writeFileSync(path.join(dir, 'wip.txt'), 'unrelated work');
  assert.match(release('--dry-run'), /0\.1\.0 -> 0\.2\.0 \(minor\)/);
  assert.equal(JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).version, '0.1.0', 'a dry run changes nothing');
  assert.match(release('--summary', 'Adds a and repairs b.'), /Committed and tagged v0\.2\.0/);
  assert.equal(JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).version, '0.2.0');
  assert.match(readFileSync(path.join(dir, 'CHANGELOG.md'), 'utf8'), /## \[0\.2\.0\][\s\S]*Adds a and repairs b\.[\s\S]*\*\*thing:\*\* add a/);
  assert.equal(git('log', '-1', '--format=%s'), 'chore(release): v0.2.0');
  assert.equal(git('show', '--name-only', '--format=', 'HEAD').split('\n').sort().join(), 'CHANGELOG.md,package.json', 'only those two files');
  assert.equal(git('tag', '--list', 'v0.2.0'), 'v0.2.0');
  assert.match(git('status', '--short'), /\?\? wip\.txt/, 'unrelated work stays uncommitted');
  assert.match(release(), /Nothing to release/, 'and a second run has nothing to do');
  assert.ok(existsSync(path.join(dir, 'CHANGELOG.md')));
});
