#!/usr/bin/env node
// Work out a package's next version from the commits since its last tag and write it to its manifest and changelog.
// The release workflow runs this on main; it never commits, tags or pushes. To see what a merge would do:
//
//   node scripts/bump-pi-dave.mjs --dry-run              pi-dave, whose Guard keeps the same version
//   node scripts/bump-pi-dave.mjs <folder> --dry-run     an add-on, by its folder in packages/
//
// Only commits that touch a file the package ships count. Of those, docs, test, ci, style and release commits make no release;
// a breaking change is major (minor while 0.x), feat is minor and anything else is a patch.
import {execFileSync} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {bumpFor, parseCommit, parseSemver} from '../.pi/lib/version.ts';

/** @typedef {{hash: string, subject: string, body: string, files: string[]}} Commit */
/** @typedef {'major' | 'minor' | 'patch'} Level */

const QUIET = new Set(['docs', 'test', 'ci', 'style']);
const PACKAGE_FILES = new Set(['README.md', 'CHANGELOG.md', 'LICENSE']);
const VERSION = /^(\d+\.\d+\.\d+)(?:-([a-z]+)\.(\d+))?$/;

/** @param {string} version */
function parseVersion(version) {
  const match = VERSION.exec(version);
  const base = match && parseSemver(match[1]);
  if (!match || !base) throw new Error(`Unexpected package version: ${version}`);
  return {base, channel: match[2], count: Number(match[3])};
}

/**
 * The commits that change what a user of the package gets.
 * @param {Commit[]} commits
 * @param {Set<string>} shipped repository paths that end up in the package
 */
export function releasable(commits, shipped) {
  return commits.filter(({subject, body, files}) => {
    if (!files.some(file => shipped.has(file))) return false;
    const parsed = parseCommit(subject, body);
    if (!parsed) return true; // no known type: a needless patch is better than a change that never ships
    if (parsed.type === 'chore' && parsed.scope === 'release') return false;
    return parsed.breaking || !QUIET.has(parsed.type);
  });
}

/**
 * @param {Commit[]} commits
 * @param {Set<string>} shipped
 * @param {string} version the current version
 * @returns {Level | undefined}
 */
export function levelFor(commits, shipped, version) {
  const counted = releasable(commits, shipped);
  return counted.length ? bumpFor(counted, parseVersion(version).base) ?? 'patch' : undefined;
}

/**
 * The next version. A pre-release counts up (alpha.7 to alpha.8) while its base version already covers the change.
 * @param {string} version
 * @param {Level} level
 */
export function nextVersion(version, level) {
  const {base: {major, minor, patch}, channel, count} = parseVersion(version);
  const covered = level === 'patch' || (patch === 0 && (level === 'minor' || minor === 0));
  if (channel && covered) return `${major}.${minor}.${patch}-${channel}.${count + 1}`;
  const next = level === 'major' ? `${major + 1}.0.0` : level === 'minor' ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;
  return channel ? `${next}-${channel}.1` : next;
}

/** @param {Commit[]} commits */
const bullets = commits => commits.map(({subject, body}) => {
  const parsed = parseCommit(subject, body);
  if (!parsed) return `- ${subject}`;
  return `- ${parsed.breaking ? 'Breaking: ' : ''}${parsed.scope ? `**${parsed.scope}:** ` : ''}${parsed.description}`;
}).join('\n');

function main() {
  const root = fileURLToPath(new URL('../', import.meta.url));
  /** @param {...string} args */
  const git = (...args) => execFileSync('git', args, {cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024});
  /** @param {string} name */
  const load = name => {
    const file = path.join(root, 'packages', name, 'package.json');
    /** @type {{name: string, version: string, files: string[]}} */
    const manifest = JSON.parse(readFileSync(file, 'utf8'));
    const files = manifest.files.map(f => PACKAGE_FILES.has(f) ? `packages/${name}/${f}` : f);
    return {name, file, manifest, shipped: new Set([...files, `packages/${name}/package.json`])};
  };
  const folder = process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? 'dave';
  if (folder === 'guard') throw new Error('Guard is released with pi-dave. Run this without a folder.');
  const packages = folder === 'dave' ? [load('dave'), load('guard')] : [load(folder)];
  const {name: product, version} = packages[0].manifest;
  if (packages.some(p => p.manifest.version !== version)) throw new Error('The dave and guard packages have different versions. Make them agree first.');
  const tag = `${product}-v${version}`;
  if (!git('tag', '--list', tag).trim()) throw new Error(`There is no ${tag} tag, so ${version} has not been released yet.`);

  const log = git('log', '--no-merges', '--no-renames', '--name-only', '--format=%x1e%H%x1f%s%x1f%b%x1f', `${tag}..HEAD`);
  const commits = log.split('\x1e').slice(1).map(record => {
    const [hash, subject, body, files] = record.split('\x1f');
    return {hash, subject, body, files: files.split('\n').filter(Boolean)};
  });
  // The pack script decides how shipped files are written, so a change to it reaches users too.
  const shipped = new Set([...packages.flatMap(p => [...p.shipped]), 'scripts/pack-core.mjs']);
  const level = levelFor(commits, shipped, version);
  if (!level) {
    console.log(`No release: none of the ${commits.length} commits since ${product} ${version} change what the package ships.`);
    return;
  }

  const next = nextVersion(version, level);
  console.log(`${product} ${version} -> ${next} (${level})\n\n${bullets(releasable(commits, shipped))}`);
  if (process.argv.includes('--dry-run')) return;
  for (const {name, file, manifest, shipped: own} of packages) {
    const text = name === folder ? bullets(releasable(commits, shipped))
      : bullets(releasable(commits, own)) || 'Version aligned with Core. Standalone Guard behavior is unchanged.';
    writeFileSync(file, JSON.stringify({...manifest, version: next}, null, 2) + '\n');
    const changelog = path.join(root, 'packages', name, 'CHANGELOG.md');
    const old = readFileSync(changelog, 'utf8');
    const at = old.search(/^## \[/m);
    if (at < 0) throw new Error(`${changelog} has no version entry to add above.`);
    writeFileSync(changelog, `${old.slice(0, at)}## [${next}]\n\n${text}\n\n${old.slice(at)}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
