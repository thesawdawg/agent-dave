#!/usr/bin/env node
/** Configure personal DAVE integrations without storing credentials in this repo. */
import {readFile, mkdir, writeFile, chmod, rename} from 'node:fs/promises';
import {createInterface} from 'node:readline/promises';
import {execFileSync} from 'node:child_process';
import {homedir} from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {note, ok, paint, q} from './style.mjs';

/** Validate a service URL without allowing embedded credentials. */
export function serviceUrl(value) {
  if (!value) return '';
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new Error('Use HTTPS (or local HTTP), without credentials, query or fragment.');
  }
  return url.href.replace(/\/$/, '');
}

/** Load a configuration, preserving unrelated keys; refuse corrupt existing files. */
async function readJson(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
}

/** Replace one private configuration atomically in its existing directory. */
async function saveJson(file, value) {
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', {mode: 0o600, flag: 'wx'});
  await rename(temporary, file);
  await chmod(file, 0o600);
}

const READ_HELP = [
  'GitHub, part 1: looking things up (optional; the default is No)',
  '  What it is for: lets me read issues, code and Actions runs on GitHub while I work. Read-only, across all your repositories.',
  '  Which repositories I can see is decided by your token, not by anything you type here.',
  '  Your token is never asked for or saved. Later, create a fine-grained personal access token limited to the repositories you want me',
  '    to see (read access to contents, issues and Actions) and export it as DAVE_GITHUB_TOKEN before you start pi.',
].join('\n');

/** The "owner/repo" of this folder's git remote, to show as a hint (never used as an answer). */
function remoteHint() {
  try {
    const url = execFileSync('git', ['-C', fileURLToPath(new URL('..', import.meta.url)), 'remote', 'get-url', 'origin'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim();
    return url.match(/github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?$/)?.[1] ?? '';
  } catch { return ''; }
}
const maintainHelp = () => [
  'GitHub, part 2: your own copy of DAVE (optional; most people leave this blank)',
  "  What it is for: if you keep your own copy of DAVE on GitHub, I can open a DRAFT pull request there with a reviewed update to DAVE's",
  '  own package list. I never merge or push, and I ask first. It has nothing to do with the projects you work on.',
  `  What to enter: owner/repository of your copy of DAVE${remoteHint() ? `, for example ${remoteHint()} (this folder's git remote)` : ''}. Blank skips it.`,
  '  It uses the same DAVE_GITHUB_TOKEN, which then also needs write access to contents and pull requests on that repository.',
].join('\n');

/** Collect and validate settings, then merge native MCP entries without connecting. */
export async function configure(env = process.env) {
  const directory = path.resolve(env.PI_CODING_AGENT_DIR || path.join(homedir(), '.pi/agent'));
  const configFile = path.join(directory, 'dave.json');
  const mcpFile = path.join(directory, 'mcp.json');
  const old = await readJson(configFile);
  const mcp = await readJson(mcpFile);
  let reader;
  /** Asks one question. `help` is printed first, once, only to a person at a terminal (not when an env var answers it, nor in scripts). */
  const ask = async (key, label, fallback = '', help = '') => {
    if (env[key] !== undefined) return env[key].trim();
    if (!process.stdin.isTTY) return String(fallback);
    if (help) { const [first, ...rest] = help.split('\n'); console.log(`\n  ${paint('1;36', first)}${rest.length ? `\n${rest.join('\n')}` : ''}\n`); }
    reader ??= createInterface({input: process.stdin, output: process.stdout});
    return (await reader.question(q(`  ${label}${fallback ? ` [${fallback}]` : ''}: `))).trim() || String(fallback);
  };
  try {
    // Part 1: read-only GitHub across repositories. Off unless you say yes (a re-run keeps what you chose before).
    const read = /^y/i.test(await ask('DAVE_GITHUB_READ', 'Let me read GitHub for you? (y/n)', old.github?.mcpUrl ? 'y' : 'n', READ_HELP));
    const githubUrl = read ? serviceUrl(await ask('DAVE_GITHUB_MCP_URL', 'GitHub read-only service URL', old.github?.mcpUrl || 'https://api.githubcopilot.com/mcp/', "GitHub's own read-only service. Press Enter to keep the default; change it only for GitHub Enterprise.")) : '';
    // Part 2: the repository that holds your own copy of DAVE, for draft update pull requests.
    const repository = await ask('DAVE_GITHUB_REPOSITORY', 'Your copy of DAVE as owner/repository (blank to skip)', old.github?.repository || '', maintainHelp());
    if (repository && !/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error('GitHub repository must be owner/repository, for example thesawdawg/agent-dave.');
    const base = repository ? await ask('DAVE_GITHUB_BASE', 'Branch for draft pull requests', old.github?.base || 'main', 'The branch I open draft pull requests against. Press Enter for main unless your copy uses another default branch.') : String(old.github?.base || 'main');
    if (!base || /[\s~^:?*\[\\]/.test(base) || base.includes('..') || base.startsWith('-')) throw new Error('Invalid base branch.');
    const redmineUrl = serviceUrl(await ask('DAVE_REDMINE_URL', 'Redmine website URL (blank disables)', old.redmine?.url || ''));
    const project = redmineUrl ? await ask('DAVE_REDMINE_PROJECT', 'Redmine project identifier', old.redmine?.project || '') : '';
    const redmineMcp = redmineUrl ? serviceUrl(await ask('DAVE_REDMINE_MCP_URL', 'Redmine MCP bridge URL (optional; not the website URL)', old.redmine?.mcpUrl || '')) : '';
    if (redmineUrl && !project) throw new Error('Redmine requires a project identifier.');
    const workers = Number(await ask('DAVE_MAX_WORKERS', 'Maximum combined reviewers and writers (0–2)', old.workers?.max ?? 2));
    const minutes = Number(await ask('DAVE_WORKER_MINUTES', 'Worker time limit in minutes', old.workers?.minutes ?? 15));
    if (!Number.isInteger(workers) || workers < 0 || workers > 2 || !Number.isInteger(minutes) || minutes < 1 || minutes > 120) throw new Error('Invalid worker limits.');
    const config = {...old, version: 1, github: {repository, base, mcpUrl: githubUrl}, redmine: {url: redmineUrl, project, mcpUrl: redmineMcp}, workers: {max: workers, minutes, enabled: workers > 0}};
    const servers = {...mcp.mcpServers};
    if (githubUrl) servers['dave-github'] = {url: githubUrl, headers: {Authorization: 'Bearer ${DAVE_GITHUB_TOKEN}', 'X-MCP-Readonly': 'true'}, description: 'DAVE GitHub issues, repositories and Actions; read-only by default.'};
    else if (servers['dave-github']) servers['dave-github'] = {...servers['dave-github'], enabled: false};
    if (redmineMcp) servers['dave-redmine'] = {url: redmineMcp, headers: {Authorization: 'Bearer ${DAVE_REDMINE_MCP_TOKEN}'}, description: 'User-configured Redmine MCP bridge; writes require Guard approval.'};
    else if (redmineUrl) servers['dave-redmine'] = {command: process.execPath, args: [fileURLToPath(new URL('../mcp/redmine/redmine-server.mjs', import.meta.url))], env: {DAVE_REDMINE_URL: redmineUrl, DAVE_REDMINE_PROJECT: project, DAVE_REDMINE_API_KEY: '${DAVE_REDMINE_API_KEY}'}, description: 'Read-only issues in the configured Redmine project.'};
    else if (servers['dave-redmine']) servers['dave-redmine'] = {...servers['dave-redmine'], enabled: false};
    await mkdir(directory, {recursive: true, mode: 0o700});
    await saveJson(mcpFile, {...mcp, mcpServers: servers});
    await saveJson(configFile, config);
    ok(`Saved your choices to ${configFile.replace(homedir(), '~')} and ${mcpFile.replace(homedir(), '~')}`);
    note('No tokens were saved. For a service you turned on, export DAVE_GITHUB_TOKEN / DAVE_REDMINE_API_KEY (or DAVE_REDMINE_MCP_TOKEN for an external bridge) before you start pi.');
    if (redmineUrl && !redmineMcp) note('Built-in read-only Redmine bridge configured. Its packages are installed next.');
    note('Nothing was connected or started. Reload pi (/reload) after changing settings.');
  } finally { reader?.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  configure().catch(error => { console.error(`DAVE setup: ${error.message}`); process.exitCode = 1; });
}
