import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const pack = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../skill-packs/worker');
const skillDir = path.join(pack, 'worker-task');

/** The TYPE values offered on a `TYPE:` line, e.g. "TYPE: find | change" gives ['find', 'change']. */
const typesIn = (text) => {
  const line = text.split('\n').find(l => /^TYPE:/.test(l.trim()));
  assert.ok(line, 'a TYPE: line listing the task types');
  return line.replace(/^\s*TYPE:/, '').split('|').map(t => t.trim()).filter(Boolean);
};

test('every task type a brief can name has a playbook, and the skill and the brief template offer the same types', () => {
  const skill = readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8');
  assert.match(skill, /^---\nname: worker-task\ndescription: .+\n---\n/, 'frontmatter names the skill after its folder');

  const types = typesIn(skill);
  assert.ok(types.length > 0);
  // A weak model sent to a playbook that is not there makes one up, so a missing file is the failure that does damage.
  for (const type of types) assert.ok(existsSync(path.join(skillDir, 'playbooks', `${type}.md`)), `playbooks/${type}.md exists`);
  assert.deepEqual(typesIn(readFileSync(path.join(pack, 'README.md'), 'utf8')), types, 'the brief template lists the same types');
});
