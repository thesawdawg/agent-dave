/**
 * The project's check profile: which commands prove a change works, in `.pi/checks.json`.
 *
 *   { "afterEdit": [ {"name": "syntax", "argv": ["python3", "-m", "compileall", "-q", "pkg"]} ],
 *     "verify":    [ {"name": "unit tests", "argv": ["python3", "-m", "unittest", "discover", "-s", "tests"],
 *                     "summary": "^(Ran |OK|FAILED)"} ],
 *     "timeoutSeconds": 120, "stopGate": true }
 *
 * "summary" is an optional regular expression: the output lines it matches become the end of the evidence line
 * ("Ran 4 tests in 0.001s; OK"), instead of whatever the last line of output happens to be.
 *
 * Commands are argv arrays run directly, with no shell, so nothing in them can chain or redirect.
 * The file is on the guard's protected list: changing it needs the user to type RUN, so the model can
 * run these checks but cannot decide what they are.
 */
import {execFile} from 'node:child_process';
import {readFileSync} from 'node:fs';
import path from 'node:path';

export const PROFILE_FILE = '.pi/checks.json';

export type Check = {name: string; argv: string[]; summary?: string};
export type Profile = {afterEdit: Check[]; verify: Check[]; timeoutMs: number; stopGate: boolean};
export type ProfileResult = {profile?: Profile; problem?: string};
export type CheckResult = {name: string; command: string; code: number | null; timedOut: boolean; seconds: number; output: string; summary: string};

const MAX_CHECKS = 10;
const MAX_ARGV = 50;
const DEFAULT_TIMEOUT_S = 120;
const MAX_TIMEOUT_S = 900;
/** Keep this much of a check's output for the model; the last lines are the useful ones. */
const OUTPUT_KEEP = 3000;

/** Validate a list of checks, throwing a plain sentence on the first mistake. */
function parseChecks(raw: unknown, where: string): Check[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_CHECKS) throw new Error(`"${where}" should be a list of at most ${MAX_CHECKS} checks`);
  return raw.map((item: unknown, i: number) => {
    const entry = item as {name?: unknown; argv?: unknown; summary?: unknown} | null;
    const argv = entry?.argv;
    if (typeof entry?.name !== 'string' || !entry.name.trim()) throw new Error(`"${where}" item ${i + 1} needs a "name"`);
    if (!Array.isArray(argv) || !argv.length || argv.length > MAX_ARGV || !argv.every(a => typeof a === 'string' && a.length > 0)) {
      throw new Error(`"${where}" item ${i + 1} ("${entry.name}") needs "argv" as a list of non-empty strings`);
    }
    if (entry.summary !== undefined) {
      try { new RegExp(String(entry.summary)); } catch { throw new Error(`"${where}" item ${i + 1} ("${entry.name}") has a "summary" that is not a valid regular expression`); }
      if (typeof entry.summary !== 'string') throw new Error(`"${where}" item ${i + 1} ("${entry.name}") needs "summary" as a string`);
    }
    return {name: entry.name.trim(), argv: argv as string[], ...(entry.summary ? {summary: entry.summary} : {})};
  });
}

/** Read and validate the profile. No file is not a problem: it just means no checks are defined. */
export function loadProfile(cwd: string): ProfileResult {
  let text: string;
  try {
    text = readFileSync(path.join(cwd, PROFILE_FILE), 'utf8');
  } catch {
    return {};
  }
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    const seconds = raw.timeoutSeconds === undefined ? DEFAULT_TIMEOUT_S : Number(raw.timeoutSeconds);
    if (!(seconds >= 1 && seconds <= MAX_TIMEOUT_S)) throw new Error(`"timeoutSeconds" should be 1 to ${MAX_TIMEOUT_S}`);
    return {profile: {
      afterEdit: parseChecks(raw.afterEdit, 'afterEdit'), verify: parseChecks(raw.verify, 'verify'),
      timeoutMs: seconds * 1000, stopGate: raw.stopGate !== false,
    }};
  } catch (error) {
    return {problem: `${PROFILE_FILE} has a mistake: ${(error as Error).message}`};
  }
}

/** Run one check in `cwd`. Never throws: a missing program or a timeout is reported in the result. */
export function runCheck(cwd: string, check: Check, timeoutMs: number, signal?: AbortSignal): Promise<CheckResult> {
  const started = Date.now();
  const command = check.argv.join(' ');
  return new Promise(resolve => {
    execFile(check.argv[0], check.argv.slice(1), {
      cwd, encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024, signal,
    }, (error, stdout, stderr) => {
      const failure = error as (NodeJS.ErrnoException & {killed?: boolean}) | null;
      const output = `${stdout}${stderr}`.trim();
      const done = (code: number | null, timedOut: boolean, text: string): void => resolve({
        name: check.name, command, code, timedOut, seconds: (Date.now() - started) / 1000,
        output: text.length > OUTPUT_KEEP ? `...${text.slice(-OUTPUT_KEEP)}` : text,
        summary: summaryOf(text, check.summary),
      });
      if (!failure) return done(0, false, output);
      if (failure.code === 'ENOENT') return done(null, false, `Command not found: ${check.argv[0]}`);
      if (failure.killed) return done(null, true, output);
      return done(typeof failure.code === 'number' ? failure.code : null, false, output || failure.message);
    });
  });
}

/** The output lines a check's "summary" pattern matches, joined; '' when it has no pattern or nothing matches. */
function summaryOf(text: string, pattern: string | undefined): string {
  if (!pattern) return '';
  const wanted = new RegExp(pattern);
  return text.split('\n').map(l => l.trim()).filter(l => l && wanted.test(l)).join('; ').slice(0, 200);
}

/** One line for the board: what ran, how it ended, and the summary lines (or, without any, the last line of output). */
export function evidenceLine(result: CheckResult): string {
  const how = result.timedOut ? 'timed out' : result.code === null ? 'did not run' : `exit ${result.code}`;
  const last = result.summary || (result.output.split('\n').map(l => l.trim()).filter(Boolean).at(-1) ?? '').slice(0, 160);
  return `${result.command} -> ${how} in ${result.seconds.toFixed(1)}s${last ? `; ${last}` : ''}`;
}

/** True when the check ran and exited zero. */
export const passed = (result: CheckResult): boolean => result.code === 0 && !result.timedOut;
