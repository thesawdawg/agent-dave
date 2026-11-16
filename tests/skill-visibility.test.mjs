import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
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
