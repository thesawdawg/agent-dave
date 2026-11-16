import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {hideFrom, readHidden, skillsCommand} from '../.pi/lib/skill-visibility.ts';

test('hidden skills leave the list the model reads, are kept in dave.json beside other settings, and unknown names change nothing', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dave-skills-'));
  writeFileSync(path.join(dir, 'dave.json'), JSON.stringify({version: 1, workers: {max: 2}}));
  const loaded = [{name: 'web-pentest', description: 'x'.repeat(500)}, {name: 'code-review', description: 'y'}];

  assert.match(skillsCommand(['hide', 'code-reveiw'], loaded, dir), /Not installed: code-reveiw\. Nothing changed/);
  assert.deepEqual(readHidden(dir), []);
  assert.match(skillsCommand(['hide', 'web-pentest'], loaded, dir), /Hidden: web-pentest/);
  assert.deepEqual(readHidden(dir), ['web-pentest']);
  assert.equal(JSON.parse(readFileSync(path.join(dir, 'dave.json'), 'utf8')).workers.max, 2, 'other settings are kept');

  const list = [...loaded];
  assert.equal(hideFrom(list, readHidden(dir)), 1);
  assert.deepEqual(list.map(s => s.name), ['code-review']);
  assert.match(skillsCommand(['list'], loaded, dir), /1 skills are listed.*1 hidden[\s\S]*hidden .*web-pentest/);
  skillsCommand(['show', 'web-pentest'], loaded, dir);
  assert.deepEqual(readHidden(dir), []);
});

test("DAVE's bundled skill wins when another copy with the same name was listed first", async () => {
  const {preferBundled} = await import('../.pi/lib/skill-visibility.ts');
  const dir = mkdtempSync(path.join(tmpdir(), 'dave-bundled-'));
  mkdirSync(path.join(dir, 'dave'));
  writeFileSync(path.join(dir, 'dave/SKILL.md'), '---\nname: dave\ndescription: the bundled one\n---\n');
  const listed = [{name: 'dave', description: 'elsewhere', filePath: '/home/x/.agents/skills/dave/SKILL.md', baseDir: '/home/x/.agents/skills/dave'}, {name: 'other', filePath: '/o/SKILL.md'}];
  assert.equal(preferBundled(listed, [path.join(dir, 'dave')]), 1);
  assert.deepEqual([listed[0].description, listed[0].filePath], ['the bundled one', path.join(dir, 'dave/SKILL.md')]);
  assert.equal(listed[1].filePath, '/o/SKILL.md');
  assert.equal(preferBundled(listed, [path.join(dir, 'dave')]), 0, 'already pointing at the bundled copy');
});
