import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile, execFileSync} from 'node:child_process';
import {existsSync, lstatSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';

const run = promisify(execFile);
const skill = (dir, name, extra = '') => { mkdirSync(path.join(dir, name), {recursive: true}); writeFileSync(path.join(dir, name, 'SKILL.md'), `---\nname: ${name}\n${extra}---\nbody\n`); };

test('skills.mjs installs into the shared folder, changes nothing without a yes, never moves a skill, and removes only extra copies', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'dave-skills-'));
  // The source repo (a local git repo stands in for agent-skills).
  const src = path.join(home, 'src');
  for (const n of ['accessibility-audit', 'pr-grill-me']) skill(src, n);
  const git = (...a) => execFileSync('git', a, {cwd: src, stdio: 'pipe'});
  git('init', '-q'); git('config', 'user.email', 't@e.x'); git('config', 'user.name', 't'); git('add', '.'); git('commit', '-q', '-m', 'x');

  const shared = path.join(home, '.agents/skills'), mine = path.join(home, '.pi/agent/skills');
  skill(shared, 'code-review');                        // fine where it is
  skill(shared, 'memory'); mkdirSync(mine, {recursive: true}); symlinkSync('../../../.agents/skills/memory', path.join(mine, 'memory')); // linked into pi's folder: fine
  skill(shared, 'system-one', 'disable-model-invocation: true\n'); // slash-only: just another installed skill
  skill(shared, 'dogfood'); skill(mine, 'dogfood');    // the same skill twice: pi would list it twice
  skill(shared, 'dave'); symlinkSync('../../../.agents/skills/dave', path.join(mine, 'dave')); // DAVE bundles its own
  const env = {...process.env, HOME: home, PI_CODING_AGENT_DIR: path.join(home, '.pi/agent'), DAVE_SKILLS_SOURCE: src, DAVE_INSTALL_SKILLS: '', DAVE_CONSOLIDATE_SKILLS: ''};
  const go = (extra = {}) => run(process.execPath, ['scripts/skills.mjs', 'setup'], {env: {...env, ...extra}});

  const quiet = await go();
  assert.match(quiet.stdout, /not changed \(no terminal to ask\)/);
  assert.match(quiet.stdout, /Missing, would be installed in ~\/\.agents\/skills: accessibility-audit,/);
  assert.match(quiet.stdout, /Already installed: .*code-review.*memory.*system-one/);
  assert.ok(!existsSync(path.join(shared, 'accessibility-audit')) && existsSync(path.join(mine, 'dogfood')), 'no yes, no change');

  await go({DAVE_INSTALL_SKILLS: 'yes'});
  assert.ok(lstatSync(path.join(shared, 'accessibility-audit')).isDirectory(), 'installed as a real folder in the shared folder');
  assert.ok(!existsSync(path.join(mine, 'accessibility-audit')), "pi's own folder gets no copy");
  assert.ok(existsSync(path.join(mine, 'dogfood')) && existsSync(path.join(shared, 'dave')), 'installing alone removes nothing');

  await go({DAVE_INSTALL_SKILLS: 'yes', DAVE_CONSOLIDATE_SKILLS: 'yes'});
  assert.ok(!existsSync(path.join(mine, 'dogfood')) && existsSync(path.join(shared, 'dogfood')), 'the extra copy goes, the shared one stays');
  assert.ok(!existsSync(path.join(shared, 'dave')) && !lstatSync(path.join(mine, 'dave'), {throwIfNoEntry: false}), "extra copies of DAVE's bundled skill are removed");
  for (const n of ['code-review', 'system-one']) assert.ok(existsSync(path.join(shared, n)), `${n} stays where it is`);
  assert.ok(lstatSync(path.join(mine, 'memory')).isSymbolicLink(), 'a link into pi\'s folder is left alone');
});
