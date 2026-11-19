import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, writeFile, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {configure, serviceUrl} from '../scripts/configure-dave.mjs';

test('configuration merges native MCP and does not persist secrets', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dave-config-'));
  await writeFile(path.join(directory, 'mcp.json'), JSON.stringify({mcpServers: {existing: {command: 'local-server'}}}));
  const env = {PI_CODING_AGENT_DIR: directory, DAVE_GITHUB_READ: 'yes', DAVE_GITHUB_REPOSITORY: 'owner/repo', DAVE_GITHUB_BASE: 'main', DAVE_GITHUB_TOKEN: 'secret-test-value', DAVE_REDMINE_URL: 'https://redmine.example', DAVE_REDMINE_PROJECT: 'demo'};
  await configure(env);
  const text = await readFile(path.join(directory, 'mcp.json'), 'utf8');
  const mcp = JSON.parse(text);
  assert.ok(mcp.mcpServers.existing);
  assert.ok(mcp.mcpServers['dave-redmine'].args[0].endsWith('redmine-server.mjs'));
  assert.equal(mcp.mcpServers['dave-redmine'].env.DAVE_REDMINE_API_KEY, '${DAVE_REDMINE_API_KEY}');
  assert.equal(mcp.mcpServers['dave-github'].headers['X-MCP-Readonly'], 'true');
  assert.ok(!text.includes('secret-test-value'));
  assert.equal((await stat(path.join(directory, 'dave.json'))).mode & 0o777, 0o600);
  // The two GitHub answers are independent: reading without a repository of your own, and a repository without reading.
  await configure({...env, DAVE_GITHUB_REPOSITORY: ''});
  assert.notEqual(JSON.parse(await readFile(path.join(directory, 'mcp.json'))).mcpServers['dave-github'].enabled, false, 'still reads');
  await configure({...env, DAVE_GITHUB_READ: 'no'});
  assert.equal(JSON.parse(await readFile(path.join(directory, 'mcp.json'))).mcpServers['dave-github'].enabled, false);
  assert.equal(JSON.parse(await readFile(path.join(directory, 'dave.json'))).github.repository, 'owner/repo');
});
test('reusing an existing Redmine MCP keeps mcp.json byte-identical and copies no credentials', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dave-reuse-'));
  const mcpFile = path.join(directory, 'mcp.json');
  // A fake credential lives only in the original file — reuse must neither copy it nor rewrite the file.
  const original = JSON.stringify({mcpServers: {
    team_redmine: {command: 'redmine-mcp', env: {KEY: 'fake-credential-value'}},
    other: {url: 'https://mcp.example/tools'},
  }}, null, 2) + '\n';
  await writeFile(mcpFile, original);
  const env = {PI_CODING_AGENT_DIR: directory, DAVE_REDMINE_MODE: 'existing', DAVE_REDMINE_EXISTING_MCP: 'team_redmine', DAVE_GITHUB_READ: 'no', DAVE_MAX_WORKERS: '0', DAVE_WORKER_MINUTES: '15'};
  await configure(env);
  assert.equal(await readFile(mcpFile, 'utf8'), original, 'no duplicate server, no rewrite, credentials untouched');
  const dave = JSON.parse(await readFile(path.join(directory, 'dave.json'), 'utf8'));
  assert.equal(dave.redmine.existingServer, 'team_redmine');
  assert.equal(dave.redmine.url, '', 'reuse asks for no URL');
  assert.ok(!JSON.stringify(dave).includes('fake-credential-value'), 'no credentials copied to dave.json');
  await configure(env); // a rerun keeps the binding and still doesn't touch mcp.json
  assert.equal(await readFile(mcpFile, 'utf8'), original);
  assert.equal(JSON.parse(await readFile(path.join(directory, 'dave.json'), 'utf8')).redmine.existingServer, 'team_redmine');
  // A rerun with no explicit env choice at all keeps the prior selection, never re-detects.
  const bare = {PI_CODING_AGENT_DIR: directory, DAVE_GITHUB_READ: 'no', DAVE_MAX_WORKERS: '0', DAVE_WORKER_MINUTES: '15', DAVE_REDMINE_PROJECT: 'demo'};
  await configure(bare);
  assert.equal(JSON.parse(await readFile(path.join(directory, 'dave.json'), 'utf8')).redmine.existingServer, 'team_redmine');
  // Switching to a different approved server does not carry the old project forward.
  const {DAVE_REDMINE_PROJECT: _drop, ...noProject} = bare;
  await configure({...noProject, DAVE_REDMINE_MODE: 'existing', DAVE_REDMINE_EXISTING_MCP: 'other'});
  const switched = JSON.parse(await readFile(path.join(directory, 'dave.json'), 'utf8'));
  assert.equal(switched.redmine.existingServer, 'other');
  assert.equal(switched.redmine.project, '', 'a different server gets no inherited project');
});

test('switching to reuse disables the bundled connector only when it was DAVE-created', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dave-reuse-switch-'));
  const bundled = path.join('mcp', 'redmine', 'redmine-server.mjs');
  await writeFile(path.join(directory, 'mcp.json'), JSON.stringify({mcpServers: {
    'dave-redmine': {command: 'node', args: [bundled], env: {DAVE_REDMINE_API_KEY: '${DAVE_REDMINE_API_KEY}'}},
    team_redmine: {command: 'redmine-mcp'},
  }}));
  await writeFile(path.join(directory, 'dave.json'), JSON.stringify({redmine: {url: 'https://redmine.example', project: 'demo', mcpUrl: ''}}));
  await configure({PI_CODING_AGENT_DIR: directory, DAVE_REDMINE_MODE: 'existing', DAVE_REDMINE_EXISTING_MCP: 'team_redmine', DAVE_GITHUB_READ: 'no', DAVE_MAX_WORKERS: '0', DAVE_WORKER_MINUTES: '15'});
  const mcp = JSON.parse(await readFile(path.join(directory, 'mcp.json'), 'utf8'));
  assert.equal(mcp.mcpServers['dave-redmine'].enabled, false, 'the known bundled connector is stood down');
  assert.ok(mcp.mcpServers.team_redmine, 'the selected entry is left opaque and untouched');
  assert.equal(mcp.mcpServers.team_redmine.command, 'redmine-mcp');

  // An arbitrary 'dave-redmine' the user made is NOT ours: no bundled path and no stored mcpUrl to match.
  const dir2 = await mkdtemp(path.join(tmpdir(), 'dave-reuse-unowned-'));
  await writeFile(path.join(dir2, 'mcp.json'), JSON.stringify({mcpServers: {
    'dave-redmine': {command: 'something-the-user-wrote'},
    team_redmine: {command: 'redmine-mcp'},
  }}));
  await writeFile(path.join(dir2, 'dave.json'), JSON.stringify({redmine: {url: 'https://redmine.example', project: 'demo'}}));
  await configure({PI_CODING_AGENT_DIR: dir2, DAVE_REDMINE_MODE: 'existing', DAVE_REDMINE_EXISTING_MCP: 'team_redmine', DAVE_GITHUB_READ: 'no', DAVE_MAX_WORKERS: '0', DAVE_WORKER_MINUTES: '15'});
  const mcp2 = JSON.parse(await readFile(path.join(dir2, 'mcp.json'), 'utf8'));
  assert.notEqual(mcp2.mcpServers['dave-redmine'].enabled, false, 'unproven ownership leaves the entry alone');
});

test('an invalid, disabled or built-in reuse choice fails before any write, never falling back', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dave-reuse-bad-'));
  const mcpFile = path.join(directory, 'mcp.json');
  const original = JSON.stringify({mcpServers: {off: {command: 'x', enabled: false}, 'dave-redmine': {command: 'bundled'}, 'team.redmine': {command: 'fixture'}}});
  await writeFile(mcpFile, original);
  for (const bad of ['missing', 'off', 'dave-redmine', 'dave-github', 'bad name', '../escape', 'team.redmine'])
    await assert.rejects(configure({PI_CODING_AGENT_DIR: directory, DAVE_REDMINE_MODE: 'existing', DAVE_REDMINE_EXISTING_MCP: bad, DAVE_GITHUB_READ: 'no', DAVE_MAX_WORKERS: '0', DAVE_WORKER_MINUTES: '15'}), /missing or disabled|reusable/, bad);
  assert.equal(await readFile(mcpFile, 'utf8'), original, 'unchanged config on rejection');
  await assert.rejects(readFile(path.join(directory, 'dave.json')), {code: 'ENOENT'});
  await assert.rejects(configure({PI_CODING_AGENT_DIR: directory, DAVE_REDMINE_MODE: 'not-a-mode', DAVE_GITHUB_READ: 'no', DAVE_MAX_WORKERS: '0', DAVE_WORKER_MINUTES: '15'}), /existing, configure or skip/);
});

test('unsafe URLs and invalid limits fail before writing', async () => {
  for (const url of ['http://remote.example', 'https://user:secret@example.com', 'https://example.com?key=secret']) assert.throws(() => serviceUrl(url));
  const directory = await mkdtemp(path.join(tmpdir(), 'dave-invalid-'));
  await assert.rejects(configure({PI_CODING_AGENT_DIR: directory, DAVE_MAX_WORKERS: '3'}), /limits/);
  await assert.rejects(readFile(path.join(directory, 'dave.json')), {code: 'ENOENT'});
});
