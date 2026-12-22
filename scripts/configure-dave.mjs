#!/usr/bin/env node
/** Configure personal DAVE integrations without storing credentials in this repo. */
import {readFile, mkdir, writeFile, chmod, rename} from 'node:fs/promises';
import {createInterface} from 'node:readline/promises';
import {execFileSync} from 'node:child_process';
import {homedir} from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {answered, fail, heading, note, ok, prompt, say} from './style.mjs';
import {isReusableMcpServer, reusableMcpServerNames} from './integration-reuse.mjs';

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

/** Load a configuration, preserving unrelated keys; refuse corrupt files without echoing their content. */
async function readJson(file) {
  let raw;
  try { raw = await readFile(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
  try { return JSON.parse(raw); }
  catch { throw new Error(`${path.basename(file)} is not valid JSON — fix or remove it, then run setup again.`); }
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
  '  Your token is never asked for or saved. Later, create a fine-grained personal access token limited to the repositories you want me to see (read access to contents, issues and Actions) and export it as DAVE_GITHUB_TOKEN before you start pi.',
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
  "  What it is for: if you keep your own copy of DAVE on GitHub, I can open a DRAFT pull request there with a reviewed update to DAVE's own package list. I never merge or push, and I ask first. It has nothing to do with the projects you work on.",
  `  What to enter: owner/repository of your copy of DAVE${remoteHint() ? `, for example ${remoteHint()} (this folder's git remote)` : ''}. Blank skips it.`,
  '  It uses the same DAVE_GITHUB_TOKEN, which then also needs write access to contents and pull requests on that repository.',
].join('\n');

const REDMINE_MODES = ['existing', 'configure', 'skip'];
const DAVE_MCP_BUILT_INS = ['dave-redmine', 'dave-github'];
const REUSE_HELP = [
  "  Pick an entry that reads the intended Redmine instance/project; DAVE will use its existing credentials and access; setup won't start/test it or grant writes.",
  '  Only server names are listed — never a command, URL, environment or description. Reuse is not permission to connect or write.',
].join('\n');

/** Collect and validate settings, then merge native MCP entries without connecting. */
export async function configure(env = process.env) {
  const directory = path.resolve(env.PI_CODING_AGENT_DIR || path.join(homedir(), '.pi/agent'));
  const configFile = path.join(directory, 'dave.json');
  const mcpFile = path.join(directory, 'mcp.json');
  const old = await readJson(configFile);
  const mcp = await readJson(mcpFile);
  let reader;
  // DAVE_KEEP=1 (setup.sh's own run): no questions; saved choices are kept and unset ones take their defaults. Its E key asks.
  const interactive = Boolean(process.stdin.isTTY) && env.DAVE_KEEP !== '1';
  /** Asks one question. `help` is printed first, once, only to a person at a terminal (not when an env var answers it, nor in scripts). */
  const ask = async (key, label, fallback = '', help = '') => {
    if (env[key] !== undefined) return env[key].trim();
    if (!interactive) return String(fallback);
    if (help) { const [first, ...rest] = help.split('\n'); heading(first); rest.forEach(line => say(line)); }
    reader ??= createInterface({input: process.stdin, output: process.stdout});
    const answer = (await reader.question(prompt(`  ${label}${fallback ? ` [${fallback}]` : ''}: `))).trim();
    answered(answer);
    return answer || String(fallback);
  };
  try {
    // Part 1: read-only GitHub across repositories. Off unless you say yes (a re-run keeps what you chose before).
    const read = /^y/i.test(await ask('DAVE_GITHUB_READ', 'Let me read GitHub for you? (y/n)', old.github?.mcpUrl ? 'y' : 'n', READ_HELP));
    const githubUrl = read ? serviceUrl(await ask('DAVE_GITHUB_MCP_URL', 'GitHub read-only service URL', old.github?.mcpUrl || 'https://api.githubcopilot.com/mcp/', "GitHub's own read-only service. Press Enter to keep the default; change it only for GitHub Enterprise.")) : '';
    // Part 2: the repository that holds your own copy of DAVE, for draft update pull requests.
    const repository = await ask('DAVE_GITHUB_REPOSITORY', 'Your copy of DAVE as owner/repository (blank to skip)', old.github?.repository || '', maintainHelp());
    if (repository && !/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error('GitHub repository must be owner/repository.');
    const base = repository ? await ask('DAVE_GITHUB_BASE', 'Branch for draft pull requests', old.github?.base || 'main', 'The branch I open draft pull requests against. Press Enter for main unless your copy uses another default branch.') : String(old.github?.base || 'main');
    if (!base || /[\s~^:?*\[\\]/.test(base) || base.includes('..') || base.startsWith('-')) throw new Error('Invalid base branch.');
    // Part 3: Redmine — reuse an existing MCP entry (consent), set up DAVE's own connector, or leave off.
    const servers = {...mcp.mcpServers};
    const priorMode = old.redmine?.existingServer ? 'existing' : (old.redmine?.url || old.redmine?.mcpUrl ? 'configure' : 'skip');
    let mode = env.DAVE_REDMINE_MODE?.trim() || (env.DAVE_REDMINE_EXISTING_MCP !== undefined ? 'existing' : '');
    if (mode && !REDMINE_MODES.includes(mode)) throw new Error('DAVE_REDMINE_MODE must be existing, configure or skip.');
    if (!mode) {
      if (interactive) {
        mode = (await ask('DAVE_REDMINE_MODE', "Redmine: reuse an existing MCP (existing), set up DAVE's connector (configure), or leave off (skip)", priorMode)).toLowerCase();
        if (!REDMINE_MODES.includes(mode)) throw new Error('Answer existing, configure or skip.');
      } else if (env.DAVE_REDMINE_URL !== undefined || env.DAVE_REDMINE_MCP_URL !== undefined) mode = 'configure';
      else mode = priorMode === 'existing' ? 'existing' : 'configure'; // unattended rerun keeps the old selection
    }
    let redmineUrl = '', project = '', redmineMcp = '', existingServer = '';
    if (mode === 'existing') {
      // Reuse is the user's own confirmation: unattended it needs the exact server ID; interactively it is
      // picked from names only. Detection never selects a server on its own.
      const candidates = reusableMcpServerNames(servers).filter(n => !DAVE_MCP_BUILT_INS.includes(n));
      let pick = env.DAVE_REDMINE_EXISTING_MCP?.trim() || '';
      if (!pick && interactive) {
        if (candidates.length) say(`  Existing MCP servers: ${candidates.join(', ')}`);
        pick = await ask('DAVE_REDMINE_EXISTING_MCP', 'MCP server to reuse for Redmine (name only)', old.redmine?.existingServer || '', REUSE_HELP);
      } else if (!pick) pick = String(old.redmine?.existingServer || '');
      if (!pick) throw new Error('Reusing a Redmine MCP needs its exact server ID: set DAVE_REDMINE_EXISTING_MCP or answer the prompt.');
      if (DAVE_MCP_BUILT_INS.includes(pick) || !isReusableMcpServer(servers, pick))
        throw new Error('Selected MCP entry is missing, disabled, or not reusable in mcp.json — rerun configuration to pick another or choose skip.');
      // Only the same previously-selected server carries its project forward; switching means asking fresh.
      project = await ask('DAVE_REDMINE_PROJECT', 'Redmine project identifier', old.redmine?.existingServer === pick ? old.redmine?.project || '' : '');
      existingServer = pick;
    } else if (mode === 'configure') {
      redmineUrl = serviceUrl(await ask('DAVE_REDMINE_URL', 'Redmine website URL (blank disables)', old.redmine?.url || ''));
      project = redmineUrl ? await ask('DAVE_REDMINE_PROJECT', 'Redmine project identifier', old.redmine?.project || '') : '';
      redmineMcp = redmineUrl ? serviceUrl(await ask('DAVE_REDMINE_MCP_URL', 'Redmine MCP bridge URL (optional; not the website URL)', old.redmine?.mcpUrl || '')) : '';
      if (redmineUrl && !project) throw new Error('Redmine requires a project identifier.');
    }
    const workers = Number(await ask('DAVE_MAX_WORKERS', 'Maximum combined reviewers and writers (0–2)', old.workers?.max ?? 2));
    const minutes = Number(await ask('DAVE_WORKER_MINUTES', 'Worker time limit in minutes', old.workers?.minutes ?? 15));
    if (!Number.isInteger(workers) || workers < 0 || workers > 2 || !Number.isInteger(minutes) || minutes < 1 || minutes > 120) throw new Error('Invalid worker limits.');
    const config = {...old, version: 1, github: {repository, base, mcpUrl: githubUrl}, redmine: {url: redmineUrl, project, mcpUrl: redmineMcp, existingServer}, workers: {max: workers, minutes, enabled: workers > 0}};
    if (githubUrl) servers['dave-github'] = {url: githubUrl, headers: {Authorization: 'Bearer ${DAVE_GITHUB_TOKEN}', 'X-MCP-Readonly': 'true'}, description: 'DAVE GitHub issues, repositories and Actions; read-only by default.'};
    else if (servers['dave-github']) servers['dave-github'] = {...servers['dave-github'], enabled: false};
    if (mode === 'configure') {
      if (redmineMcp) servers['dave-redmine'] = {url: redmineMcp, headers: {Authorization: 'Bearer ${DAVE_REDMINE_MCP_TOKEN}'}, description: 'User-configured Redmine MCP bridge; writes require Guard approval.'};
      else if (redmineUrl) servers['dave-redmine'] = {command: process.execPath, args: [fileURLToPath(new URL('../mcp/redmine/redmine-server.mjs', import.meta.url))], env: {DAVE_REDMINE_URL: redmineUrl, DAVE_REDMINE_PROJECT: project, DAVE_REDMINE_API_KEY: '${DAVE_REDMINE_API_KEY}'}, description: 'Read-only issues in the configured Redmine project.'};
      else if (servers['dave-redmine']) servers['dave-redmine'] = {...servers['dave-redmine'], enabled: false};
    } else {
      // Reuse or skip never creates dave-redmine. It is disabled only when the previous config proves it was
      // DAVE-created: a stored redmine.url plus a matching stored mcpUrl, or the bundled server path.
      const entry = servers['dave-redmine'];
      const bundledPath = typeof entry?.args?.[0] === 'string' && entry.args[0].replace(/\\/g, '/').endsWith('mcp/redmine/redmine-server.mjs');
      const provablyOurs = old.redmine?.url && ((Boolean(old.redmine?.mcpUrl) && entry?.url === old.redmine.mcpUrl) || bundledPath);
      if (entry && provablyOurs) servers['dave-redmine'] = {...entry, enabled: false};
    }
    await mkdir(directory, {recursive: true, mode: 0o700});
    // Unchanged servers are never rewritten — reuse leaves the file, credentials and all, byte-identical.
    const mcpChanged = JSON.stringify(servers) !== JSON.stringify(mcp.mcpServers ?? {});
    if (mcpChanged) await saveJson(mcpFile, {...mcp, mcpServers: servers});
    await saveJson(configFile, config);
    const tokens = [githubUrl ? 'DAVE_GITHUB_TOKEN' : '', redmineMcp ? 'DAVE_REDMINE_MCP_TOKEN' : '', redmineUrl && !redmineMcp ? 'DAVE_REDMINE_API_KEY' : ''].filter(Boolean);
    if (!interactive && env.DAVE_KEEP === '1') {
      // setup.sh's own run: one line, since CONFIG shows the values.
      ok(`${old.version ? 'Kept your saved choices' : 'Saved the defaults'} (${configFile.replace(homedir(), '~')})${tokens.length ? `. Export ${tokens.join(' / ')} before you start pi.` : ''}`);
      return;
    }
    ok(`Saved your choices to ${configFile.replace(homedir(), '~')}${mcpChanged ? ` and ${mcpFile.replace(homedir(), '~')}` : ''}`);
    note(tokens.length ? `No tokens were saved. For a service you turned on, export ${tokens.join(' / ')} before you start pi.` : 'No tokens were saved.');
    if (mode === 'existing')
      note(isReusableMcpServer(servers, existingServer) ? `Redmine: existing MCP selected (check /mcp in Pi)` : 'Redmine: selected MCP entry missing or disabled');
    if (redmineUrl && !redmineMcp) note(`Before reloading Pi, install the bridge dependencies with npm ci --ignore-scripts --prefix "${fileURLToPath(new URL('../mcp/redmine/', import.meta.url))}"`);
    note('Nothing was connected or started. Reload pi (/reload) after changing settings.');
  } finally { reader?.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  configure().catch(error => { fail(`DAVE setup: ${error.message}`); process.exitCode = 1; });
}
