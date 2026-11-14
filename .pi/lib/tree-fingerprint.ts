/**
 * A short fingerprint of the files in a working folder, so evidence ("tests passed") can be tied to the
 * files as they were when it was recorded.
 *
 * It is git's own tree hash of the folder's contents: tracked files as they are on disk now, plus untracked
 * files that are not git-ignored. Because it hashes content, not "changes since HEAD", committing the same
 * files does not change it. `.dave/` and `.pi/guard.jsonc` are left out:
 * DAVE writes its notes and board there, and every "Always allow" answer adds a rule to the second, so
 * neither says anything about whether the code still passes its checks.
 *
 * It is built in a temporary index and a temporary object store (the real objects are only read, through
 * git's alternates), so computing it writes nothing into the repository's `.git`.
 *
 * Returns '' when no fingerprint is possible (not a git repository, git missing, or a git error).
 * Callers treat '' as "unknown" and skip the freshness check, never as a match.
 */
import {execFile} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

const GIT_TIMEOUT_MS = 30000;
/** Files DAVE's own tooling writes while it works; they never make evidence stale. */
const OWN_FILES = ['.dave', '.pi/guard.jsonc'];

/** Run git with extra environment and return trimmed stdout, or undefined when it fails for any reason. */
function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}): Promise<string | undefined> {
  return new Promise(resolve => {
    execFile('git', args, {
      cwd, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024,
      env: {...process.env, GIT_OPTIONAL_LOCKS: '0', ...env},
    }, (error, stdout) => resolve(error ? undefined : stdout.trim()));
  });
}

/** Fingerprint the working folder: 12 hex characters, or '' when unavailable. */
export async function treeFingerprint(cwd: string): Promise<string> {
  if (!cwd || (await git(cwd, ['rev-parse', '--is-inside-work-tree'])) !== 'true') return '';
  const indexPath = await git(cwd, ['rev-parse', '--git-path', 'index']);
  const objectsPath = await git(cwd, ['rev-parse', '--git-path', 'objects']);
  if (!indexPath || !objectsPath) return '';
  const scratch = mkdtempSync(path.join(tmpdir(), 'dave-tree-'));
  try {
    const env = {
      GIT_INDEX_FILE: path.join(scratch, 'index'),
      GIT_OBJECT_DIRECTORY: path.join(scratch, 'objects'),
      GIT_ALTERNATE_OBJECT_DIRECTORIES: path.resolve(cwd, objectsPath),
    };
    mkdirSync(env.GIT_OBJECT_DIRECTORY); // git refuses to find the repository if this folder is missing
    // Start from the real index so unchanged files are recognized by their stat data and not re-read.
    try { copyFileSync(path.resolve(cwd, indexPath), env.GIT_INDEX_FILE); } catch { /* no index yet: start empty */ }
    await git(cwd, ['rm', '-r', '--cached', '-q', '--ignore-unmatch', '--', ...OWN_FILES], env);
    if ((await git(cwd, ['add', '-A', '--', '.', ...OWN_FILES.map(f => `:(exclude)${f}`)], env)) === undefined) return '';
    const tree = await git(cwd, ['write-tree'], env);
    return tree && /^[0-9a-f]{40,64}$/.test(tree) ? tree.slice(0, 12) : '';
  } finally {
    rmSync(scratch, {recursive: true, force: true});
  }
}
