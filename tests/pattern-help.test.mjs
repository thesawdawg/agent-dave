import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {describePattern, patternChoices, previewMatches, riskNote} from '../.pi/lib/guard-pattern-help.ts';
import {parseGuide} from '../.pi/lib/pattern-guide.ts';
import {agentDir, resetAgentDir, setUserPolicyText} from './helpers/agent-dir.mjs';
import guard from '../.pi/extensions/guard.ts';

function folder() {
  const cwd = mkdtempSync(path.join(tmpdir(), 'dave-pattern-'));
  mkdirSync(path.join(cwd, 'docs'));
  for (const f of ['a.md', 'b.md', 'c.txt']) writeFileSync(path.join(cwd, 'docs', f), 'x');
  return cwd;
}

test('patterns are offered in plain words, described, and previewed against real files; broad changes get a warning', () => {
  const cwd = folder();
  const read = patternChoices('bash', {command: 'cat docs/a.md'}, cwd).map(c => c.label);
  assert.match(read[1], /^Recommended: Any \.md file in `docs` — cat docs\/\*\.md$/, 'a reading command recommends the same file type');
  const remove = patternChoices('bash', {command: 'rm docs/a.md'}, cwd).map(c => c.label);
  assert.match(remove[0], /^Recommended: Only this exact command/, 'a deleting command recommends the exact call');
  assert.deepEqual(patternChoices('bash', {command: 'npm test && rm -rf x'}, cwd), [], 'several steps: no pattern can cover it');
  assert.equal(patternChoices('bash', {command: 'npm test'}, cwd).length, 1, 'no file argument: only the exact call');

  const wide = {tool: 'bash', glob: 'rm docs/*.md'};
  assert.equal(describePattern(wide), 'Run `rm` on any .md file in `docs`, and nothing else: no other program, flag or number of arguments.');
  const preview = previewMatches(wide, cwd);
  assert.deepEqual([preview.count, preview.examples], [2, ['rm docs/a.md', 'rm docs/b.md']]);
  assert.match(riskNote(wide, 'allow'), /changes or deletes files/);
  assert.equal(riskNote(wide, 'never'), '', 'denying needs no warning');
  assert.equal(riskNote({tool: 'bash', glob: 'cat docs/*.md'}, 'allow'), '');
});

test('a model suggestion is only a proposal: a pattern that does not fit the call is refused, a fitting one is shown and kept only on a yes', async () => {
  resetAgentDir();
  const cwd = folder();
  mkdirSync(path.join(cwd, '.pi'));
  writeFileSync(path.join(cwd, '.pi/guard.jsonc'), JSON.stringify({rules: [{command: 'cat', mode: 'ask'}], otherCommands: 'ask', noOneToAsk: 'never'}, null, 2));
  const hooks = {}, notes = [], asked = [];
  guard({on: (n, f) => {hooks[n] = f;}, registerCommand() {}, getAllTools: () => [], registerEntryRenderer() {}, registerTool() {}, appendEntry() {}});
  const replies = ['PATTERN: cat other/*.md\nWHY: wrong folder', 'PATTERN: cat docs/*.md\nWHY: any markdown file in docs'];
  const answers = ['Allow a pattern…', 'Suggest one for me (AI)…', 'Suggest one for me (AI)…', l => l.find(x => x.startsWith('Save for this session'))];
  const ctx = {cwd, hasUI: true, model: {provider: 'p', id: 'm'},
    modelRegistry: {find: () => undefined, complete: async () => ({stopReason: 'stop', content: [{type: 'text', text: replies.shift()}]})},
    ui: {notify: m => notes.push(m), editor: async () => undefined, select: async (prompt, labels) => { asked.push({prompt, labels}); const a = answers.shift(); return typeof a === 'function' ? a(labels) : a; }}};
  assert.equal(await hooks.tool_call({toolName: 'bash', input: {command: 'cat docs/a.md'}}, ctx), undefined);
  assert.ok(notes.some(n => /doesn't fit the pattern rules or this call/.test(n)), 'the first suggestion was refused');
  const review = asked.at(-1).prompt;
  assert.match(review, /Allow: Run `cat` on any \.md file in `docs`/);
  assert.match(review, /2 files match here right now/);
  assert.match(review, /suggested by p\/m · AI-written, can be wrong/);
  assert.equal(await hooks.tool_call({toolName: 'bash', input: {command: 'cat docs/b.md'}}, ctx), undefined, 'the saved pattern covers the next file');
  assert.equal(asked.length, 4, 'and nothing was asked about it');
  assert.deepEqual(parseGuide('PATTERN: `cat *.md`\nWHY: x'), {glob: 'cat *.md', why: 'x'});
});
