#!/usr/bin/env node
// Cut a release: work out the next version from the commits since the last tag, update package.json and CHANGELOG.md, commit,
// and tag it. Run it once per push of a stage that is ready to test; it never pushes.
//
//   node scripts/release.mjs                          release what the commits call for
//   node scripts/release.mjs --summary-file notes.md  put a written summary at the top of the entry (what changed, and what it means for a user)
//   node scripts/release.mjs --summary "text"         the same, inline
//   node scripts/release.mjs --dry-run                show the version and the entry, change nothing
//
// feat = minor, fix and perf = patch, a breaking change (type! or a BREAKING CHANGE: footer) = major, or minor while the version is 0.x.
// Docs, chore, test and similar commits alone make no release. Only package.json and CHANGELOG.md are committed, so other
// uncommitted work stays as it is. Then:  git push origin main --follow-tags
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bumpFor, changelogEntry, compareSemver, formatSemver, latestVersion, nextVersion, parseSemver } from '../.pi/lib/version.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const arg = (flag) => { const i = process.argv.indexOf(flag); return i > 0 ? process.argv[i + 1] : undefined; };
const dry = process.argv.includes('--dry-run');
const die = (msg) => { console.error(`release: ${msg}`); process.exit(1); };

const pkgFile = path.join(root, 'package.json');
const pkg = JSON.parse(readFileSync(pkgFile, 'utf8'));
const current = parseSemver(pkg.version);
if (!current) die(`package.json has no usable version ("${pkg.version}").`);

const tags = git('tag', '--list', 'v[0-9]*.[0-9]*.[0-9]*').split('\n').filter(Boolean);
const last = latestVersion(tags);
if (!last) die('there is no release tag yet. Tag the baseline first, for example:  git tag -a v0.1.0 <commit> -m "DAVE 0.1.0"');
if (compareSemver(current, last) !== 0) die(`package.json says ${formatSemver(current)} but the latest tag is v${formatSemver(last)}. Make them agree first.`);

const range = `v${formatSemver(last)}..HEAD`;
const commits = git('log', range, '--format=%H%x1f%s%x1f%b%x1e').split('\x1e').map((r) => r.trim()).filter(Boolean)
  .map((r) => { const [hash, subject, body = ''] = r.split('\x1f'); return { hash, subject, body }; });
const bump = bumpFor(commits, current);
if (!bump) { console.log(`Nothing to release: the ${commits.length} commit${commits.length === 1 ? '' : 's'} since v${formatSemver(last)} are docs, tests or maintenance only.`); process.exit(0); }

const next = nextVersion(current, bump);
const summaryFile = arg('--summary-file');
const summary = arg('--summary') ?? (summaryFile ? readFileSync(summaryFile, 'utf8') : '');
const date = new Date().toISOString().slice(0, 10);
const entry = changelogEntry(next, date, commits, summary);
console.log(`${formatSemver(current)} -> ${formatSemver(next)} (${bump}), from ${commits.length} commits since v${formatSemver(last)}\n\n${entry}`);
if (!summary.trim()) console.log('(No summary given: add --summary-file to say what changed and what it means for a user.)\n');
if (dry) process.exit(0);

pkg.version = formatSemver(next);
writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n');
const logFile = path.join(root, 'CHANGELOG.md');
const header = '# Changelog\n\nAll notable changes to DAVE. Versions follow [semver](https://semver.org); commits follow [Conventional Commits](https://www.conventionalcommits.org).\n\n';
const existing = existsSync(logFile) ? readFileSync(logFile, 'utf8') : '';
const old = existing.includes('\n## [') || existing.startsWith('## [') ? existing.slice(existing.search(/^## \[/m)) : '';
writeFileSync(logFile, header + entry + (old ? '\n' + old : ''));
git('add', 'package.json', 'CHANGELOG.md');
git('commit', '-m', `chore(release): v${pkg.version}`, '--', 'package.json', 'CHANGELOG.md');
git('tag', '-a', `v${pkg.version}`, '-m', summary.trim() ? `DAVE ${pkg.version}\n\n${summary.trim()}` : `DAVE ${pkg.version}`);
console.log(`Committed and tagged v${pkg.version}. Push it with:  git push origin main --follow-tags`);
