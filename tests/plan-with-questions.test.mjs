import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {bundledSkillDirs} from '../.pi/lib/skill-visibility.ts';

test('plan-with-questions is bundled and its template holds a plan whose recommendations are real options', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const dir = bundledSkillDirs(root).find(d => path.basename(d) === 'plan-with-questions');
  assert.ok(dir, 'registered in package.json with a SKILL.md');
  assert.match(readFileSync(path.join(dir, 'SKILL.md'), 'utf8'), /templates\/plan-page\.html/);
  const html = readFileSync(path.join(dir, 'templates/plan-page.html'), 'utf8');
  const plan = JSON.parse(html.match(/<script type="application\/json" id="plan">([\s\S]*?)<\/script>/)[1]);
  assert.ok(plan.questions.length);
  const ids = [...plan.questions, ...plan.decided].map(q => q.id);
  assert.ok(ids.every(Boolean) && new Set(ids).size === ids.length, 'every open or decided question has its own id');
  for (const q of plan.questions)
    for (const pick of [q.recommended ?? []].flat()) assert.ok(q.options.some(o => o.label === pick), `${q.ask}: ${pick}`);
  assert.doesNotMatch(html, /(?:src|href)=["']?https?:/, 'the page works offline');
});
