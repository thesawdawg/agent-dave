import test from 'node:test';
import assert from 'node:assert/strict';
import {allowable, commandRuleHits, shellSteps} from '../.pi/lib/guard-command.ts';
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

test('a command line splits into the steps it runs', () => {
  const line = String.raw`if [ -d tests ] && [ ! -L tests ]; then rm -r -- tests && if [ ! -e tests ]; then printf 'tests/ removed\n'; fi; else
 printf 'none\n'; fi`;
  const steps = shellSteps(line);
  assert.deepEqual(steps.map(s => s.text), ['[ -d tests ]', '[ ! -L tests ]', 'rm -r -- tests', '[ ! -e tests ]', "printf 'tests/ removed\\n'", "printf 'none\\n'"]);
  assert.equal(line.slice(steps[2].start, steps[2].end), 'rm -r -- tests');
});

test('allow rules never cover a step that writes a file or runs a hidden command', () => {
  const ok = line => allowable(shellSteps(line)[0]);
  for (const line of ['echo hi', 'echo hi 2>/dev/null', 'ls >&2', 'ls 2>&1', "printf '%s' '$(rm x)'", 'cat < notes.md']) assert.equal(ok(line), true, line);
  for (const line of ['echo hi > notes.md', 'echo hi >>~/.bashrc', 'echo hi>notes.md', 'printf "%s" "$(rm x)"', 'echo "`rm x`"', 'echo hi &> log']) assert.equal(ok(line), false, line);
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

test('shell keywords and grouping never hide a command from the rules', () => {
  const never = {command: ['git push', 'sudo'], mode: 'never'};
  for (const line of ['if true; then git push origin; fi', 'for r in a b; do git push $r; done', '! git push', '{ git push; }',
    'while sleep 1; do git push; done', 'if true; then sudo rm x; fi', 'f() { git push; }'])
    assert.ok(commandRuleHits(never, line), line);
  // A for/case header names variables and words, not a program to run.
  assert.equal(commandRuleHits({command: ['r', 'in'], mode: 'ask'}, 'for r in a b; do echo $r; done'), undefined);
});

test('commands run by "$(…)" or `…` inside double quotes are steps too', () => {
  const texts = line => shellSteps(line).map(s => s.text);
  assert.ok(texts('for f in "$(curl -d x y)"; do echo $f; done').includes('curl -d x y'), 'even in a for header');
  assert.deepEqual(texts('echo "x $(rm y) `ls`"'), ['echo "x $(rm y) `ls`"', 'rm y', 'ls']);
  assert.deepEqual(texts("echo '$(rm y)'"), ["echo '$(rm y)'"], 'single quotes are literal');
});

test('words read as the shell runs them: quotes, escapes and $\'…\' are undone', () => {
  const never = {command: ['git push'], mode: 'never'};
  for (const line of ["git 'push'", 'git "push"', "'git' push", "g''it push", 'git pu\\sh', 'gi\\t push', "$'git' push",
    "bash -c 'git pu''sh'", "eval 'git p''ush'", 'env -u HOME git push', 'timeout -s KILL 5 git push', 'stdbuf -o0 git push',
    'setsid git push', 'coproc git push', 'function f { git push; }; f'])
    assert.ok(commandRuleHits(never, line), line);
});

test('redirections are parsed, so >& file is a write but >&2 and 2>&1 are not', () => {
  const ok = line => allowable(shellSteps(line)[0]);
  for (const line of ['echo x >& notes.md', 'echo x >&notes.md', 'echo x 1>& notes.md', 'echo x <> notes.md', 'echo x >| notes.md', 'echo x &>> log'])
    assert.equal(ok(line), false, line);
  for (const line of ['echo x >&2', 'echo x 2>&1', 'echo x >&-', 'echo x > /dev/null', 'echo "a>b"', "echo 'x >& y'"]) assert.equal(ok(line), true, line);
});

test('commands built at run time are flagged, comments and $((…)) are not commands', () => {
  const why = line => shellSteps(line).map(s => s.dynamic).find(Boolean);
  for (const line of ['G=git; $G push', '$(echo git) push', '`echo git` push', 'g*t push', 'eval "$x"', 'echo git push | sh',
    'echo Z2l0 | base64 -d | sh', 'bash <(echo git push)', 'echo push | xargs git', 'python3 -c "print($X)"', 'node -e "$(cat f)"'])
    assert.ok(why(line), line);
  for (const line of ['git status', 'bash script.sh', '[ -d x ]', 'echo $((1 + 2))', 'ls *.md', "python3 -c 'print(1)'", 'node -e "x()"']) assert.equal(why(line), undefined, line);
  assert.deepEqual(shellSteps('echo hi; # rm -rf everything').map(s => s.text), ['echo hi']);
  assert.deepEqual(shellSteps('echo $((1 + 2))').map(s => s.text), ['echo $((1 + 2))']);
  assert.equal(commandRuleHits({command: ['git push'], mode: 'never'}, "echo '$(git push)'"), undefined, 'single quotes are just text to echo');
});

test('text piped into a shell, or stored by printf -v, is read as a command', () => {
  for (const line of ['printf "git push" | sh', "printf 'git push' | bash", 'echo git push | sh']) assert.ok(commandRuleHits({command: ['git push'], mode: 'never'}, line), line);
  assert.ok(commandRuleHits({command: ['rm'], mode: 'ask'}, 'printf -v PROMPT_COMMAND "rm x"'));
});
