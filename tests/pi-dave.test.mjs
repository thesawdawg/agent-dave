import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {stageCore, stageGuard} from '../scripts/pack-core.mjs';
import {agentDir} from './helpers/agent-dir.mjs';

test('Core setup preserves tasks and credentials and requires approval for checks', async () => {
  const pkg = stageCore();
  const manifest = JSON.parse(readFileSync(path.join(pkg, 'package.json')));
  assert.equal(manifest.name, 'pi-dave');
  assert.equal(manifest.license, 'MIT');
  assert.notEqual(manifest.private, true);
  assert.match(readFileSync(path.join(pkg, 'LICENSE'), 'utf8'), /Copyright \(c\) \d{4} thesawdawg/);
  assert.ok(manifest.keywords.includes('pi-package'));
  assert.equal(manifest.pi.extensions.length, 2);
  assert.ok(manifest.files.every(file => !file.endsWith('.ts')));
  assert.doesNotMatch(readFileSync(path.join(pkg, 'scripts/connect.mjs'), 'utf8'), /from ["'][^"']+\.ts["']/);
  assert.ok(!existsSync(path.join(pkg, 'AGENTS.md')));
  for (const dir of manifest.pi.skills)
    for (const file of ['SKILL.md', 'templates/plan-page.html']) assert.ok(existsSync(path.join(pkg, dir, file)), `${dir}/${file}`);
  const {default: load} = await import(pathToFileURL(path.join(pkg, manifest.pi.extensions[0])));
  const cwd = mkdtempSync(path.join(tmpdir(), 'pi-dave-test-'));
  const tools = {}, commands = {}, hooks = {}, notices = [];
  const events = new Map(), shutdown = [], start = [];
  const pi = {
    events: {on: (key, fn) => events.set(key, fn), emit: (key, value) => events.get(key)?.(value)},
    getCommands: () => Object.keys(commands).map(name => ({name})),
    registerTool(t) { tools[t.name] = t; },
    registerCommand(name, cmd) { commands[name] = cmd; },
    on(name, fn) {
      if (name === 'session_shutdown') shutdown.push(fn);
      else if (name === 'session_start') start.push(fn);
      else hooks[name] = fn;
    },
    appendEntry() {}, registerEntryRenderer() {}, registerMessageRenderer() {},
  };
  load(pi);
  assert.deepEqual(Object.keys(commands), ['dave']);
  assert.deepEqual(Object.keys(tools).sort(), ['dave_check', 'dave_task']);
  const ctx = {cwd, sessionManager: {getBranch: () => []}, hasUI: false, ui: {notify: text => notices.push(text)}};
  await start[0]({}, ctx);
  await commands.dave.handler('setup', ctx);
  assert.match(notices.at(-1), /Start a task/);
  assert.ok(!existsSync(path.join(cwd, '.dave')));
  const setup = (part = '') => commands.dave.handler(`setup ${part}`, ctx);
  const screens = [];
  const choices = [];
  ctx.hasUI = true;
  ctx.ui.select = async (title, options) => {
    screens.push([title, ...options].join('\n'));
    const next = choices.shift();
    if (!next) return;
    const match = options.find(option => option.startsWith(next));
    assert.ok(match, next);
    return match;
  };
  ctx.getSystemPromptOptions = () => ({skills: [{name: 'sample'}]});
  choices.push('Guided', 'Skip', 'Skip', 'Skip', 'Skip');
  await setup();
  assert.equal(choices.length, 0);
  assert.match(screens[0], /DAVE setup/);
  assert.ok(!existsSync(path.join(cwd, '.dave')));
  assert.ok(!existsSync(path.join(agentDir, 'dave.json')));
  assert.ok(commands.dave.getArgumentCompletions('setup ').some(item => item.value === 'setup status'));
  const mcp = JSON.stringify({mcpServers: {team: {command: 'secret-command', env: {KEY: 'fake-private-value'}}}});
  writeFileSync(path.join(agentDir, 'mcp.json'), mcp);
  ctx.ui.confirm = async (title, body) => { screens.push(title, body); return false; };
  choices.push('Reuse', 'team');
  await setup('integrations');
  assert.equal(choices.length, 0);
  assert.ok(!existsSync(path.join(agentDir, 'dave.json')));
  ctx.ui.confirm = async (title, body) => { screens.push(title, body); return true; };
  choices.push('Integrations', 'Reuse', 'team', 'Back', 'Skills', 'Hide', 'Task');
  ctx.ui.input = async () => 'Try Core';
  await setup();
  assert.equal(choices.length, 0);
  const settings = readFileSync(path.join(agentDir, 'dave.json'), 'utf8');
  assert.equal(JSON.parse(settings).redmine.existingServer, 'team');
  assert.deepEqual(JSON.parse(settings).skills.hide, ['sample']);
  assert.equal(readFileSync(path.join(agentDir, 'mcp.json'), 'utf8'), mcp);
  assert.doesNotMatch([settings, ...screens, ...notices].join('\n'), /secret-command|fake-private-value/);
  let prompted = false;
  ctx.ui.input = async () => { prompted = true; };
  await setup('task');
  assert.equal(prompted, false, 'An existing task must be preserved');
  ctx.hasUI = false;
  const board = () => JSON.parse(readFileSync(path.join(cwd, '.dave/task.json'))).state;
  assert.equal(board().task, 'Try Core');
  mkdirSync(path.join(cwd, '.pi'));
  const check = {name: 'sample', argv: [process.execPath, '-e', 'console.log("ok")']};
  writeFileSync(path.join(cwd, '.pi/checks.json'), JSON.stringify({verify: [check], afterEdit: [check]}));
  const run = () => tools.dave_check.execute('id', {}, undefined, undefined, ctx);
  await assert.rejects(run, /approval/);
  assert.equal(board().evidence.length, 0);
  ctx.hasUI = true;
  ctx.ui.confirm = async () => false;
  await assert.rejects(run, /approval/);
  ctx.ui.confirm = async (_, body) => body.includes(JSON.stringify(check.argv));
  await run();
  assert.match(board().evidence[0], /exit 0/);
  const {default: guard} = await import(pathToFileURL(path.join(pkg, manifest.pi.extensions[1])));
  guard(pi);
  const policy = path.join(cwd, '.pi/guard.jsonc');
  const original = '{"dial":"ask-before-changes","rules":[]}';
  writeFileSync(policy, original);
  for (const begin of start.slice(1)) await begin({}, ctx);
  assert.deepEqual(Object.keys(commands), ['dave']);
  const complete = prefix => commands.dave.getArgumentCompletions(prefix)?.map(item => item.value);
  assert.deepEqual(complete('gu'), ['guard']);
  assert.deepEqual(complete('guard policy u'), ['guard policy update']);
  ctx.hasUI = false;
  await commands.dave.handler('guard', ctx);
  assert.match(notices.at(-1), /\/dave guard dial/);
  ctx.hasUI = true;
  choices.push('Guard', 'Change approval level', 'ask-before-everything', 'This session', 'Back', 'Done');
  await setup();
  assert.equal(choices.length, 0);
  assert.ok(screens.some(text => /Guard.*project/i.test(text) && text.includes('ask-before-everything') && text.includes('Change approval level')));
  assert.equal(readFileSync(policy, 'utf8'), original);
  choices.push('Change approval level', 'ask-before-anything-leaves', 'Save in', 'Back');
  await setup('guard');
  assert.equal(JSON.parse(readFileSync(policy, 'utf8')).dial, 'ask-before-anything-leaves');
  for (const end of shutdown) await end({}, ctx);
});

test('Guard works standalone, creates policy only on approval and registers once alongside Core', async () => {
  const commands = [], hooks = [];
  const pi = {
    registerTool() {}, registerEntryRenderer() {}, appendEntry() {},
    registerCommand(name, command) { commands.push({name, command}); },
    on(name, fn) { if (name === 'tool_call') hooks.push(fn); },
  };
  for (const dir of [stageGuard(), stageCore()]) {
    const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json')));
    if (pkg.name === 'pi-dave-guard') {
      assert.equal(pkg.pi.extensions.length, 1);
      assert.equal(pkg.private, true);
    }
    const entry = pkg.pi.extensions.find(file => file.endsWith('/guard.js'));
    const {default: guard} = await import(pathToFileURL(path.join(dir, entry)));
    guard(pi);
  }
  assert.deepEqual(commands.map(cmd => cmd.name), ['guard']);
  assert.equal(hooks.length, 1);
  const ctx = {cwd: mkdtempSync(path.join(tmpdir(), 'guard-package-')), hasUI: true,
    ui: {notify() {}, confirm: async () => false}};
  const setup = () => commands[0].command.handler('setup', ctx);
  const policy = path.join(agentDir, 'guard.jsonc');
  await setup();
  assert.equal(existsSync(policy), false);
  ctx.ui.confirm = async () => true;
  await setup();
  assert.equal(readFileSync(policy, 'utf8'), readFileSync(path.join(agentDir, 'guard.base.jsonc'), 'utf8'));
  const custom = '{"rules":[{"command":"git push","mode":"never"}]}';
  writeFileSync(policy, custom);
  await setup();
  assert.equal(readFileSync(policy, 'utf8'), custom);
  assert.equal((await hooks[0]({toolName: 'bash', input: {command: 'git push'}}, ctx)).block, true);
});
