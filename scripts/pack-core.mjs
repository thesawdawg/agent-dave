/** Assemble an isolated package from the explicit npm file list. No install or publish step. */
import {execFileSync} from 'node:child_process';
import {deepStrictEqual} from 'node:assert';
import {copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const metadata = path.join(root, 'packages/dave');

export function stageCore() {
  const dir = mkdtempSync(path.join(tmpdir(), 'pi-dave-'));
  const pkg = path.join(dir, 'package');
  mkdirSync(path.join(pkg, 'lib'), {recursive: true});
  const manifest = JSON.parse(readFileSync(path.join(metadata, 'package.json'), 'utf8'));
  for (const file of ['package.json', ...manifest.files]) {
    if (!/^(package\.json|README\.md|CHANGELOG\.md|lib\/[a-z-]+\.ts)$/.test(file))
      throw new Error(`Unexpected package path ${file}`);
    const src = path.join(file.startsWith('lib/') ? path.join(root, '.pi') : metadata, file);
    if (!lstatSync(src).isFile()) throw new Error(`Expected a regular file at ${src}`);
    copyFileSync(src, path.join(pkg, file));
  }
  return pkg;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cwd = stageCore();
  const dir = path.dirname(cwd);
  const result = execFileSync('npm', ['pack', '--offline', '--ignore-scripts', '--json',
    '--cache', path.join(dir, 'cache'), '--pack-destination', dir], {cwd, encoding: 'utf8'});
  const [packed] = JSON.parse(result);
  const manifest = JSON.parse(readFileSync(path.join(cwd, 'package.json'), 'utf8'));
  deepStrictEqual(packed.files.map(file => file.path).sort(), ['package.json', ...manifest.files].sort());
  console.log(`${packed.entryCount} files, ${packed.size} bytes\n${path.join(dir, packed.filename)}`);
}
