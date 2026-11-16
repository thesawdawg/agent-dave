import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile, execFileSync} from 'node:child_process';
import {existsSync, lstatSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';

const run = promisify(execFile);
const skill = (dir, name, extra = '') => { mkdirSync(path.join(dir, name), {recursive: true}); writeFileSync(path.join(dir, name, 'SKILL.md'), `---\nname: ${name}\n${extra}---\nbody\n`); };

test('skills.mjs installs into ~/.pi/agent/skills only, never changes anything without a yes, and leaves held-back skills alone', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'dave-skills-'));
  // The source repo (a local git repo stands in for agent-skills).
  const src = path.join(home, 'src');
  for (const n of ['accessibility-audit', 'dogfood']) skill(src, n);
  const git = (...a) => execFileSync('git', a, {cwd: src, stdio: 'pipe'});
  git('init', '-q'); git('config', 'user.email', 't@e.x'); git('config', 'user.name', 't'); git('add', '.'); git('commit', '-q', '-m', 'x');

  const shared = path.join(home, '.agents/skills'), mine = path.join(home, '.pi/agent/skills');
  skill(shared, 'code-review');                       // only in the shared folder
  skill(shared, 'memory');                            // shared, and linked from pi's folder the way the old installer did
  mkdirSync(mine, {recursive: true}); symlinkSync('../../../.agents/skills/memory', path.join(mine, 'memory'));
  skill(shared, 'dave');                              // DAVE bundles its own
  skill(shared, 'system-one', 'disable-model-invocation: true\n'); // slash-only: the user's call
  const env = {...process.env, HOME: home, PI_CODING_AGENT_DIR: path.join(home, '.pi/agent'), DAVE_SKILLS_SOURCE: src, DAVE_INSTALL_SKILLS: '', DAVE_CONSOLIDATE_SKILLS: ''};
  const go = (extra = {}) => run(process.execPath, ['scripts/skills.mjs', 'setup'], {env: {...env, ...extra}});

  const quiet = await go();
  assert.match(quiet.stdout, /not changed \(no terminal to ask\)/);
  assert.match(quiet.stdout, /Missing, would be installed: accessibility-audit, dependabot-validator, dogfood/);
  assert.match(quiet.stdout, /system-one: set to slash-only/);
  assert.ok(!existsSync(path.join(mine, 'dogfood')) && existsSync(path.join(shared, 'code-review')), 'no yes, no change');

  await go({DAVE_INSTALL_SKILLS: 'yes'});
  assert.ok(lstatSync(path.join(mine, 'dogfood')).isDirectory(), 'installed as a real folder');
  assert.ok(existsSync(path.join(shared, 'code-review')) && existsSync(path.join(shared, 'dave')), 'installing does not touch the shared folder');

  await go({DAVE_INSTALL_SKILLS: 'yes', DAVE_CONSOLIDATE_SKILLS: 'yes'});
  for (const n of ['code-review', 'memory']) { assert.ok(lstatSync(path.join(mine, n)).isDirectory(), `${n} is a real folder in pi's folder`); assert.ok(!existsSync(path.join(shared, n)), `${n} left the shared folder`); }
  assert.ok(!existsSync(path.join(shared, 'dave')), "a duplicate of DAVE's bundled skill is removed");
  assert.ok(existsSync(path.join(shared, 'system-one')), 'the slash-only skill stays where it was');
});
