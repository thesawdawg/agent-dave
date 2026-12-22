#!/usr/bin/env node
/**
 * Repeatable strict type check for the Pi extension sources, with no npm dependencies:
 * borrows a tsc (the repo's node_modules/.bin, PATH, or the newest npx cache) and points
 * module resolution at the installed Pi release's own node_modules — where
 * @earendil-works/*, typebox and @types/node already live — via a temporary tsconfig,
 * instead of symlinking packages into the repo. With no Pi release installed (the release
 * workflow), it uses the repo's node_modules.
 */
import {existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = process.env.HOME ?? '';

const cmpVer = (a, b) => {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
};

function findTsc() {
  const repoBin = path.join(repo, 'node_modules', '.bin', 'tsc');
  if (existsSync(repoBin)) return repoBin;
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const onPath = path.join(dir, 'tsc');
    if (existsSync(onPath)) return onPath;
  }
  const npx = path.join(home, '.npm', '_npx');
  if (!existsSync(npx)) return;
  const versionOf = dir => { try { return JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).version ?? '0'; } catch { return '0'; } };
  const newest = readdirSync(npx)
    .map(d => path.join(npx, d, 'node_modules', 'typescript'))
    .filter(dir => existsSync(path.join(dir, 'bin', 'tsc')))
    .sort((a, b) => cmpVer(versionOf(b), versionOf(a)))[0];
  if (newest) return path.join(newest, 'bin', 'tsc');
}

function findPiModules() {
  const releases = path.join(home, '.pi', 'agent', 'install', 'releases');
  const installed = existsSync(releases)
    ? readdirSync(releases, {withFileTypes: true}).filter(d => d.isDirectory()).map(d => d.name).sort(cmpVer).reverse()
    : [];
  return [...installed.map(name => path.join(releases, name, 'node_modules')), path.join(repo, 'node_modules')]
    .find(nm => existsSync(path.join(nm, '@earendil-works', 'pi-coding-agent')) && existsSync(path.join(nm, '@types', 'node')));
}

const tsc = findTsc();
if (!tsc) {
  console.error('strict types: no tsc found (looked in repo node_modules/.bin, PATH and ~/.npm/_npx/*/node_modules/typescript)');
  process.exit(2);
}
const piModules = findPiModules();
if (!piModules) {
  console.error('strict types: no Pi release found under ~/.pi/agent/install/releases or in the repo node_modules');
  process.exit(2);
}

const dir = mkdtempSync(path.join(tmpdir(), 'dave-tsc-'));
const config = path.join(dir, 'tsconfig.json');
writeFileSync(config, JSON.stringify({
  compilerOptions: {
    strict: true,
    noEmit: true,
    allowImportingTsExtensions: true,
    module: 'nodenext',
    moduleResolution: 'nodenext',
    target: 'es2022',
    skipLibCheck: true,
    types: ['node'],
    typeRoots: [path.join(piModules, '@types')],
    // ESM-mode resolution of a `paths`-mapped package never reads its package.json, so each
    // entry names the declaration file first and the package dir as the fallback.
    paths: {
      '@earendil-works/*': [path.join(piModules, '@earendil-works', '*', 'dist', 'index.d.ts'), path.join(piModules, '@earendil-works', '*')],
      'typebox': [path.join(piModules, 'typebox', 'build', 'index.d.mts'), path.join(piModules, 'typebox')],
    },
  },
  include: [
    path.join(repo, '.pi', 'extensions', '**', '*.ts'),
    path.join(repo, '.pi', 'lib', '**', '*.ts'),
    path.join(repo, 'docs', 'guard-review', 'drill', '*.ts'),
  ],
}, null, 2) + '\n');

const run = spawnSync(process.execPath, [tsc, '-p', config], {encoding: 'utf8'});
rmSync(dir, {recursive: true, force: true});
if (run.error) {
  console.error(`strict types: tsc at ${tsc} failed to run (${run.error.message})`);
  process.exit(2);
}
const out = (run.stdout ?? '') + (run.stderr ?? '');
if (out.trim()) process.stdout.write(out.endsWith('\n') ? out : out + '\n');
const errors = (out.match(/error TS/g) ?? []).length;
console.log(`strict types: ${errors} error${errors === 1 ? '' : 's'} (tsc ${tsc}; pi types ${piModules})`);
process.exit(run.status ?? 1);
