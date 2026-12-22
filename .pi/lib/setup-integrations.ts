/** Configure one integration at a time. No commands, headers or credentials go to the UI. */
import type {ExtensionContext} from '@earendil-works/pi-coding-agent';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {setupChoice} from './setup-menu.ts';
import {agentDir} from './connections/files.ts';
import {githubServer, ownsRedmine, readJson, redmineCandidates, saveJson} from '../../scripts/integration-settings.mjs';

type Settings = Record<string, unknown>;
const githubUrl = 'https://api.githubcopilot.com/mcp';

function section(value: unknown): Settings {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid settings section');
  return value as Settings;
}

async function snapshot() {
  const dir = agentDir();
  const configFile = path.join(dir, 'dave.json');
  const mcpFile = path.join(dir, 'mcp.json');
  const config = await readJson(configFile);
  const mcp = await readJson(mcpFile);
  const servers = section(mcp.mcpServers);
  const github = section(config.github);
  const redmine = section(config.redmine);
  const candidates = redmineCandidates(servers);
  const gh = section(servers['dave-github']);
  const rm = section(servers['dave-redmine']);
  return {dir, configFile, mcpFile, config, mcp, servers, github, redmine, candidates, gh, rm};
}

/** Report configuration only. A selected server may be offline or unavailable in the session. */
export async function integrationStatus(): Promise<string> {
  try {
    const {redmine, github, candidates, gh, rm} = await snapshot();
    let git = 'off', mine = 'off';
    if (github.mcpUrl) git = gh.url === github.mcpUrl && gh.enabled !== false ? 'set' : 'check MCP';
    else if (gh.enabled !== false && Object.keys(gh).length) git = 'check MCP';
    if (redmine.existingServer)
      mine = typeof redmine.existingServer === 'string' && candidates.includes(redmine.existingServer) ? 'bound' : 'check binding';
    else if (redmine.url) mine = ownsRedmine({redmine}, rm) && rm.enabled !== false ? 'set' : 'check MCP';
    else if (rm.enabled !== false && Object.keys(rm).length) mine = 'check MCP';
    return `GitHub ${git} · Redmine ${mine}`;
  } catch { return 'check dave.json and mcp.json'; }
}

export async function setupIntegrations(ctx: ExtensionContext, helper: string): Promise<string> {
  const before = await snapshot();
  const {dir, configFile, mcpFile, config, mcp, servers, github, redmine, candidates, gh, rm} = before;
  const next: Settings = {...config, version: config.version ?? 1};
  const entries = {...servers};
  const reuse = 'Reuse an existing server for Redmine';
  const forget = 'Clear the Redmine binding';
  const git = github.mcpUrl ? 'Disable DAVE GitHub access' : 'Configure GitHub read-only access';
  const advanced = 'Custom endpoints, Redmine bridge and worker limits';
  const options = [reuse, ...(redmine.existingServer || redmine.url ? [forget] : []), git, advanced, 'Back'];
  const selected = await setupChoice(ctx, 'Personal integrations · setup never starts a server', options);
  let review: string;
  if (selected === advanced) return helper;
  if (selected === reuse || selected === forget) {
    let id = '';
    if (selected === reuse) {
      if (!candidates.length) return `No reusable servers in your Pi profile.\n${helper}`;
      const pick = await setupChoice(ctx, 'Choose the server that serves your Redmine project', candidates);
      if (!pick || !candidates.includes(pick)) return '';
      id = pick;
    }
    next.redmine = {...redmine, url: '', mcpUrl: '', existingServer: id,
      project: id && redmine.existingServer === id ? redmine.project ?? '' : ''};
    review = id
      ? `Use ${id} for Redmine. Its name is shared with the model. The server keeps its existing credentials and access. Confirm it serves the intended project. This grants no permission to contact it or write.`
      : 'Clear the Redmine selection and project in DAVE. Independently configured servers stay available in Pi.';
    if (redmine.project && redmine.existingServer !== id) review += '\nClear the previous project selection.';
    if (redmine.url) review += '\nRemove the previous Redmine endpoint settings from DAVE.';
    if (ownsRedmine(config, rm) && rm.enabled !== false) {
      entries['dave-redmine'] = {...rm, enabled: false};
      review += '\nDisable the previous DAVE Redmine connector in mcp.json.';
    }
  } else if (selected === git) {
    // A matching name alone does not establish ownership. Preserve custom servers and headers.
    const {enabled, ...server} = gh;
    if (servers['dave-github'] !== undefined &&
        ((github.mcpUrl !== gh.url && enabled !== false) || !isDeepStrictEqual(server, githubServer(githubUrl))))
      return 'Custom dave-github entry found. Review mcp.json before changing it.';
    const enable = !github.mcpUrl;
    next.github = {...github, mcpUrl: enable ? githubUrl : ''};
    if (enable) entries['dave-github'] = githubServer(githubUrl);
    else if (servers['dave-github']) entries['dave-github'] = {...gh, enabled: false};
    review = enable
      ? `Add dave-github for ${githubUrl} with the read-only header. Pi can connect on reload and send DAVE_GITHUB_TOKEN to GitHub. Limit that token to read access on the repositories you intend to share. Export it outside Pi.`
      : 'Disable the DAVE GitHub connector on reload. This leaves your token and other GitHub integrations intact.';
  } else return '';

  const changeMcp = !isDeepStrictEqual(entries, servers);
  if (isDeepStrictEqual(next, config) && !changeMcp) return 'Already configured.';
  if (!await ctx.ui.confirm('Save personal integration settings?',
    `${review}\nUpdate ${changeMcp ? 'dave.json and mcp.json' : 'dave.json only'} in your Pi profile.`)) return '';
  // Never overwrite a profile that changed while the picker was open.
  const current = await snapshot();
  if (!isDeepStrictEqual(current, before)) return 'Settings changed. Reopen setup and review again.';
  await mkdir(dir, {recursive: true, mode: 0o700});
  if (changeMcp) await saveJson(mcpFile, {...mcp, mcpServers: entries});
  try { await saveJson(configFile, next); }
  catch (error) {
    if (!changeMcp) throw error;
    return 'Pi saved mcp.json but could not save dave.json. Review both files before reloading.';
  }
  return 'Saved. Use /reload when ready. Pi may start enabled MCP servers on reload.';
}
