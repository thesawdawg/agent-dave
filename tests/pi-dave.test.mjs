import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {stageCore} from '../scripts/pack-core.mjs';

test('isolated pi-dave loads just the board and checks, and requires approval without Guard', async () => {
  const pkg = stageCore();
  const manifest = JSON.parse(readFileSync(path.join(pkg, 'package.json')));
  assert.equal(manifest.name, 'pi-dave');
  assert.ok(manifest.keywords.includes('pi-package'));
  assert.equal(manifest.pi.extensions.length, 1);
  assert.ok(!existsSync(path.join(pkg, 'AGENTS.md')));
  const {default: load} = await import(pathToFileURL(path.join(pkg, manifest.pi.extensions[0])));
  const cwd = mkdtempSync(path.join(tmpdir(), 'pi-dave-test-'));
  const tools = {}, commands = {}, hooks = {}, notices = [];
  load({
    registerTool(t) { tools[t.name] = t; },
    registerCommand(name, cmd) { commands[name] = cmd; },
    on(name, fn) { hooks[name] = fn; },
    appendEntry() {}, registerEntryRenderer() {}, registerMessageRenderer() {},
  });
  assert.deepEqual(Object.keys(commands), ['dave']);
  assert.deepEqual(Object.keys(tools).sort(), ['dave_check', 'dave_task']);
  const ctx = {cwd, sessionManager: {getBranch: () => []}, hasUI: false, ui: {notify: text => notices.push(text)}};
  await hooks.session_start({}, ctx);
  await commands.dave.handler('setup', ctx);
  assert.match(notices.at(-1), /\/dave start/);
  assert.ok(!existsSync(path.join(cwd, '.dave')));
  await commands.dave.handler('start Try Core', ctx);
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
  await hooks.session_shutdown({}, ctx);
});
