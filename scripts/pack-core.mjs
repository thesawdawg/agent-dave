/** Assemble an isolated package from the explicit npm file list. No install or publish step. */
import {execFileSync} from 'node:child_process';
import {deepStrictEqual} from 'node:assert';
import {copyFileSync, lstatSync, writeFileSync, mkdirSync, mkdtempSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {stripTypeScriptTypes} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const metadata = name => path.join(root, 'packages', name);
const readManifest = name => JSON.parse(readFileSync(path.join(metadata(name), 'package.json'), 'utf8'));

// Node won't strip types in node_modules. Emit one JS tree for Pi and the terminal helpers.
const outputPath = file => file.replace(/\.ts$/, '.js');
function emit(src, dest) {
  if (!/\.(ts|mjs)$/.test(src)) return copyFileSync(src, dest);
  const text = readFileSync(src, 'utf8');
  const js = src.endsWith('.ts') ? stripTypeScriptTypes(text) : text;
  // Local imports are explicit relative paths. Leave bare Pi imports to the host.
  const relative = /(\bfrom\s+|\bimport\s*\(?\s*)(['"])(\.\.?\/[^'"\n]+)\.ts\2/g;
  writeFileSync(dest, js.replace(relative, '$1$2$3.js$2'));
}

function stage(name) {
  const manifest = readManifest(name);
  const dir = mkdtempSync(path.join(tmpdir(), manifest.name + '-'));
  const pkg = path.join(dir, 'package');
  mkdirSync(pkg);
  // A second Pi entry point makes Guard individually selectable in Core.
  // Both archives contain the same Guard resources, with shared helpers copied once.
  if (name === 'dave') {
    const guard = readManifest('guard');
    deepStrictEqual(manifest.pi.extensions.slice(1), guard.pi.extensions);
    deepStrictEqual(manifest.version, guard.version);
    manifest.files = [...new Set([...manifest.files, ...guard.files])];
  }
  for (const file of manifest.files) {
    const parts = file.split('/');
    if (parts.some(part => !/^[a-zA-Z0-9_.-]+$/.test(part) || part === '..' || part === '.'))
      throw new Error(`Unexpected package path ${file}`);
    let src = ['README.md', 'CHANGELOG.md', 'LICENSE'].includes(file) ? metadata(name) : root;
    for (const part of parts) {
      src = path.join(src, part);
      if (lstatSync(src).isSymbolicLink()) throw new Error(`Refusing symlink ${src}`);
    }
    if (!lstatSync(src).isFile()) throw new Error(`Expected a regular file at ${src}`);
    const dest = path.join(pkg, outputPath(file));
    mkdirSync(path.dirname(dest), {recursive: true});
    emit(src, dest);
  }
  manifest.files = manifest.files.map(outputPath);
  manifest.pi.extensions = manifest.pi.extensions.map(outputPath);
  writeFileSync(path.join(pkg, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  return pkg;
}

export const stageCore = () => stage('dave');
export const stageGuard = () => stage('guard');

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const stagePackage of [stageGuard, stageCore]) {
    const cwd = stagePackage();
    const dir = path.dirname(cwd);
    const result = execFileSync('npm', ['pack', '--offline', '--ignore-scripts', '--json',
      '--cache', path.join(dir, 'cache'), '--pack-destination', dir], {cwd, encoding: 'utf8'});
    const [packed] = JSON.parse(result);
    const manifest = JSON.parse(readFileSync(path.join(cwd, 'package.json'), 'utf8'));
    deepStrictEqual(packed.files.map(file => file.path).sort(), ['package.json', ...manifest.files].sort());
    console.log(`${packed.entryCount} files, ${packed.size} bytes\n${path.join(dir, packed.filename)}`);
  }
}
