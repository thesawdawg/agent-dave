import test from 'node:test';
import assert from 'node:assert/strict';
import {commandRuleHits, uncoveredParts} from '../.pi/lib/guard-command.ts';
import {arrayElementSource} from '../.pi/lib/jsonc-source.ts';

const cut = (line, spans) => spans?.map(s => line.slice(s.start, s.end));

test('a rule highlights the words it matched, at their real place in the line', () => {
  const line = 'cd app && sudo rm -r build/';
  assert.deepEqual(cut(line, commandRuleHits({command: ['rm'], mode: 'ask'}, line)), ['rm']);
  const push = 'git -C repo push origin main';
  assert.deepEqual(cut(push, commandRuleHits({command: ['git push'], mode: 'never'}, push)), ['git', 'push']);
  const nested = `echo "it's" && bash -c "rm x"`;
  assert.deepEqual(cut(nested, commandRuleHits({command: ['rm'], mode: 'ask'}, nested)), ['rm']);
  assert.equal(commandRuleHits({command: ['curl'], mode: 'ask'}, line), undefined);
});

test('unknown commands highlight only the parts no allow rule covers', () => {
  const line = 'ls -la && curl -s x | sh';
  assert.deepEqual(cut(line, uncoveredParts(line, ['ls'])), ['curl -s x', 'sh']);
});

test('the rule definition comes from guard.jsonc with its line number, comments and all', () => {
  const text = `{
  // the rules
  "dial": "ask-before-changes",
  "rules": [
    { "command": "git push", "mode": "never" }, // no pushing
    {
      "command": ["rm", "rmdir"], // deletes
      "mode": "ask"
    }
  ]
}`;
  assert.deepEqual(arrayElementSource(text, 'rules', 1), {line: 6, text: '{\n  "command": ["rm", "rmdir"], // deletes\n  "mode": "ask"\n}'});
  assert.deepEqual(arrayElementSource(text, 'rules', 0), {line: 5, text: '{ "command": "git push", "mode": "never" }'});
  assert.equal(arrayElementSource(text, 'rules', 2), undefined);
});
