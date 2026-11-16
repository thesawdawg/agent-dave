import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';

const run = promisify(execFile);

test('skills.mjs installs only what is missing, only after a yes, and says so without a terminal', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'dave-skills-'));
  mkdirSync(path.join(home, '.agents/skills/code-review'), {recursive: true});
  writeFileSync(path.join(home, '.agents/skills/code-review/SKILL.md'), 'x');
  const bin = path.join(home, 'bin'); mkdirSync(bin);
  const record = path.join(home, 'npx-args');
  writeFileSync(path.join(bin, 'npx'), `#!/bin/sh\necho "$@" > ${record}\n`); chmodSync(path.join(bin, 'npx'), 0o755);
  const env = {...process.env, HOME: home, PI_CODING_AGENT_DIR: path.join(home, 'agent'), PATH: `${bin}:${process.env.PATH}`};

  const quiet = await run(process.execPath, ['scripts/skills.mjs', 'setup'], {env: {...env, DAVE_INSTALL_SKILLS: ''}});
  assert.match(quiet.stdout, /not installed \(no terminal to ask\)/);
  assert.ok(!existsSync(record), 'no yes, no install');

  await run(process.execPath, ['scripts/skills.mjs', 'setup'], {env: {...env, DAVE_INSTALL_SKILLS: 'yes'}});
  const args = readFileSync(record, 'utf8');
  assert.match(args, /^--yes skills@1\.6\.0 add thesawdawg\/agent-skills -g --skill accessibility-audit /);
  assert.ok(!args.includes('code-review'), 'a skill that is already installed is left alone');
  assert.ok(!args.includes('commit-documentor'), 'extras are not installed by setup');
});
