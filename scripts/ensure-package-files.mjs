// Pi loads local packages in place. Repair shipped files there, not in a second extension directory.
import {execFileSync} from 'node:child_process';
import {lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const defaults = ['AGENTS.md', '.pi/guard.jsonc', '.pi/guard.schema.json', 'templates/guard.jsonc'];
const shipped = ['package.json', ...defaults, '.pi/extensions', '.pi/lib', '.pi/skills', 'skills/dave', 'skill-packs/worker'];

function resource(root, relative) {
  const parts = relative.split('/');
  if (path.isAbsolute(relative) || parts.some(part => !part || part === '..' || part.includes('\\'))) {
    throw new Error(`Invalid package resource: ${relative}`);
  }
  let file = root;
  let stat;
  for (const part of parts) {
    file = path.join(file, part);
    stat = lstatSync(file, {throwIfNoEntry: false});
    if (stat?.isSymbolicLink()) throw new Error(`Refusing package resource symlink: ${relative}`);
  }
  return {file, stat};
}

function trackedFiles(root) {
  if (!lstatSync(path.join(root, '.git'), {throwIfNoEntry: false})) return [];
  try {
    return execFileSync('git', ['ls-files', '--stage', '-z', '--', ...shipped], {cwd: root, encoding: 'utf8'}).split('\0').filter(Boolean);
  } catch (error) {
    if (error.code === 'ENOENT') return []; // Archive-style validation when Git is unavailable.
    throw error;
  }
}

/** Restore missing regular files from the Git index, then validate declared package entry points. */
export function ensurePackageFiles(directory) {
  const root = realpathSync(directory);
  const restored = [];
  for (const entry of trackedFiles(root)) {
    const tab = entry.indexOf('\t');
    const [mode, object, stage] = entry.slice(0, tab).split(' ');
    if (stage !== '0' || !['100644', '100755'].includes(mode)) continue;
    const relative = entry.slice(tab + 1);
    const {file, stat} = resource(root, relative);
    if (stat?.isFile()) continue;
    if (stat) throw new Error(`Expected a regular package file: ${relative}`);
    const bytes = execFileSync('git', ['cat-file', 'blob', object], {cwd: root});
    mkdirSync(path.dirname(file), {recursive: true});
    writeFileSync(file, bytes, {flag: 'wx', mode: mode === '100755' ? 0o755 : 0o644});
    restored.push(relative);
  }

  const requireFile = relative => {
    const {file, stat} = resource(root, relative);
    if (!stat?.isFile()) throw new Error(`Missing required package file: ${relative}. Restore it from a complete agent-dave checkout.`);
    return file;
  };
  const {pi} = JSON.parse(readFileSync(requireFile('package.json'), 'utf8'));
  for (const relative of [...defaults, ...pi.extensions, ...pi.skills.map(skill => `${skill}/SKILL.md`)]) requireFile(relative);
  return restored;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const restored = ensurePackageFiles(process.argv[2] || process.cwd());
    console.log(restored.length ? `Restored missing DAVE package files: ${restored.join(', ')}` : 'DAVE package files checked');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
