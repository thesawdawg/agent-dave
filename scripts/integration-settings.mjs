/** Shared storage and ownership rules for the terminal helper and the Pi dashboard. */
import {readFile, writeFile, chmod, rename} from 'node:fs/promises';
import path from 'node:path';
import {reusableMcpServerNames} from './integration-reuse.mjs';

/** Load a configuration, preserving unrelated keys; refuse corrupt files without echoing their content. */
export async function readJson(file) {
  let raw;
  try { raw = await readFile(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  }
  catch { throw new Error(`${path.basename(file)} is not valid JSON — repair it, then run setup again.`); }
}

/** Replace one private configuration atomically in its existing directory. */
export async function saveJson(file, value) {
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', {mode: 0o600, flag: 'wx'});
  await rename(temporary, file);
  await chmod(file, 0o600);
}

export function githubServer(githubUrl) {
  return {url: githubUrl, headers: {Authorization: 'Bearer ${DAVE_GITHUB_TOKEN}', 'X-MCP-Readonly': 'true'}, description: 'DAVE GitHub issues, repositories and Actions; read-only by default.'};
}

export function ownsRedmine(old, entry) {
  const bundled = typeof entry?.args?.[0] === 'string' && entry.args[0].replaceAll('\\', '/').endsWith('mcp/redmine/redmine-server.mjs');
  return Boolean(old.redmine?.url && ((old.redmine.mcpUrl && entry?.url === old.redmine.mcpUrl) || bundled));
}

export function redmineCandidates(servers) {
  return reusableMcpServerNames(servers).filter(name => !['dave-redmine', 'dave-github'].includes(name));
}
