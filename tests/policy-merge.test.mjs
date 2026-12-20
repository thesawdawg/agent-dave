// The policy upgrade merge: the shipped template, the version a user's file came from, and the
// user's file itself. The realistic case is Sawyer's own guard.jsonc (sanitized: it holds no
// secrets — the $schema path is his checkout's, which the merge must keep) against the template
// at 80f6b33 (what setup installed then) and the template now.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {applyUpgrade, describeKey, loosens, loosenNote, planUpgrade, readPolicy} from '../.pi/lib/policy-merge.ts';
import {findBase} from '../.pi/lib/policy-base.ts';
import {parseJsonc, validate} from '../.pi/lib/guard-config.ts';
import {decide} from '../.pi/lib/guard-decide.ts';
import {fileURLToPath} from 'node:url';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const ruleLabel = (key) => { const k = JSON.parse(key); return (k.c ?? k.f ?? k.t ?? [k.p]).join(' / '); };
const configOf = (text) => { const problems = []; const cfg = {...validate(parseJsonc(text), problems), source: 'test'}; assert.deepEqual(problems, []); return cfg; };

test('a three-way plan for a real user policy, and the merged file it writes', () => {
  const base = readPolicy(fixture('policy-base-80f6b33.jsonc'));
  const mine = readPolicy(fixture('policy-mine-sawyer.jsonc'));
  const next = readPolicy(readFileSync(new URL('../templates/guard.jsonc', import.meta.url), 'utf8'));
  const plan = planUpgrade(base, mine, next);
  const byLabel = (s) => plan.items.filter((i) => i.area === 'rule' && ruleLabel(i.key).includes(s));
  const bySetting = (k) => plan.items.find((i) => i.area === 'setting' && i.key === k);
  const kinds = (items) => items.map((i) => `${i.kind}:${i.change ?? '-'}`);

  // Upstream additions apply cleanly: git add, the split-out ssh rule, and the rewritten curl/scp lists.
  assert.deepEqual(kinds(byLabel('git add')), ['clean:add']);
  const sshOnly = plan.items.filter((i) => i.area === 'rule' && ruleLabel(i.key) === 'ssh');
  assert.deepEqual(kinds(sshOnly), ['clean:add'], 'ssh gets its own rule');
  assert.deepEqual(kinds(byLabel('sendmail')), ['clean:remove', 'clean:add'], 'ssh leaves the send list');
  const curl = byLabel('curl --data*');
  assert.ok(curl.some((i) => i.kind === 'clean' && i.change === 'remove') && curl.some((i) => i.kind === 'clean' && i.change === 'add'), 'the curl list changed upstream');
  // His .git/.ssh rule is no conflict: upstream never changed it, so his version (with ~/.pi/agent
  // added) keeps replacing it — the base rule stays removed (keep) and his goes into the kept block.
  assert.deepEqual(kinds(byLabel('.git')).sort(), ['keep:-', 'keep:-']);
  assert.deepEqual(bySetting('compoundCommands')?.kind, 'keep', 'his each-step stays');
  assert.ok(!plan.items.some((i) => i.kind === 'conflict'), 'nothing here needs a decision');

  for (const choices of [new Map(), new Map(plan.items.filter((i) => i.kind === 'conflict').map((i) => [`${i.area}:${i.key}`, 'mine']))]) {
    const out = applyUpgrade(mine, next, plan, choices);
    const raw = parseJsonc(out);
    const cfg = configOf(out);
    assert.equal(raw['$schema'], '/home/sawyer/workshop/agent-dave/.pi/guard.schema.json', 'his $schema pointer kept');
    assert.equal(raw.compoundCommands, 'each-step', 'his setting kept');
    assert.match(out, /\/\/ Your rules — kept by \/guard policy update on \d{4}-\d{2}-\d{2}\./);
    assert.ok(out.includes('"~/.pi/agent"'), 'his file rule is in the kept block');
    assert.equal(raw.rules.filter((r) => [].concat(r.file ?? []).join() === '.git,.ssh').length, 0, "the base rule his edit replaced doesn't come back");
    assert.equal(decide(cfg, 'bash', {command: 'git add -A'}, '/tmp').mode, 'ask', 'the new git add rule applies');
    assert.equal(decide(cfg, 'bash', {command: 'git push origin'}, '/tmp').mode, 'ask');
    assert.equal(decide(cfg, 'bash', {command: 'cat .env'}, '/tmp').mode, 'never');
  }

  // Loosening is flagged per matcher string: the curl list drops "curl -X*" and nothing re-covers it.
  const name = i => describeKey(i.area, i.key);
  const curlRemove = plan.items.find(i => i.change === 'remove' && name(i).includes('curl -X*'));
  assert.ok(loosens(curlRemove, plan.items));
  assert.equal(loosenNote(curlRemove, plan.items), 'curl -X* no longer asks by rule');
  const gitAdd = plan.items.find(i => name(i).includes('git add'));
  assert.ok(!loosens(gitAdd, plan.items), 'an added ask rule does not loosen');
  const sshRemove = plan.items.find(i => i.change === 'remove' && name(i).includes('ssh'));
  assert.ok(!loosens(sshRemove, plan.items), 'the ssh split re-covers every string at the same mode');
});

test('the base is remembered or recovered from template history', () => {
  const repo = fileURLToPath(new URL('..', import.meta.url));
  const fromFile = findBase(fixture('policy-mine-sawyer.jsonc'), repo, '/nonexistent/base.jsonc');
  assert.equal(fromFile.from, 'history', 'no guard.base.jsonc: the closest template in git history stands in');
  assert.ok(fromFile.base && fromFile.commit, 'a historical commit was picked');
  // With a guard.base.jsonc beside the policy, it wins outright.
  const dir = mkdtempSync(`${tmpdir()}/base-`);
  const baseFile = `${dir}/guard.base.jsonc`;
  writeFileSync(baseFile, fixture('policy-base-80f6b33.jsonc'));
  const found = findBase(fixture('policy-mine-sawyer.jsonc'), repo, baseFile);
  assert.equal(found.from, 'file');
  assert.equal(found.base.text, fixture('policy-base-80f6b33.jsonc'));
});

test('with no known base, different rules conflict and user-only rules are kept', () => {
  const mine = readPolicy('{\n "rules": [\n  { "command": "git push", "mode": "ask", "why": "mine" },\n  { "file": "mine.txt", "mode": "never", "why": "mine only" },\n ],\n "dial": "ask-before-everything",\n}');
  const next = readPolicy('{\n "rules": [\n  { "command": "git push", "mode": "never", "why": "upstream" },\n  { "command": "npm test", "mode": "ask", "why": "upstream only" },\n ],\n "dial": "ask-before-changes",\n}');
  const plan = planUpgrade(undefined, mine, next);
  assert.equal(plan.baseKnown, false);
  const find = (s) => plan.items.find((i) => i.area === 'rule' && ruleLabel(i.key) === s);
  assert.equal(find('git push')?.kind, 'conflict', 'different modes with no base');
  assert.equal(find('mine.txt')?.kind, 'keep', 'a user-only rule stays');
  assert.equal(find('npm test')?.kind, 'clean', 'an upstream-only rule is an add');
  assert.equal(plan.items.find((i) => i.area === 'setting' && i.key === 'dial')?.kind, 'conflict');

  const out = applyUpgrade(mine, next, plan, new Map([['rule:' + find('git push').key, 'mine'], ['setting:dial', 'mine']]));
  const raw = parseJsonc(out);
  configOf(out);
  assert.equal(raw.dial, 'ask-before-everything');
  assert.equal(raw.rules.find((r) => r.command === 'git push').mode, 'ask', 'mine won the conflict');
  assert.ok(raw.rules.some((r) => r.file === 'mine.txt'), 'his rule was carried over');
  // Overlap means a shared command string: a new rule listing "git push" conflicts with his own.
  const overlap = planUpgrade(undefined, mine, readPolicy('{\n "rules": [\n  { "command": ["git push", "git send-pack"], "mode": "never", "why": "overlaps push" },\n ],\n}'));
  const newRule = overlap.items.find((i) => i.area === 'rule' && ruleLabel(i.key).includes('git send-pack'));
  assert.equal(newRule?.kind, 'conflict', 'a new rule overlapping his is a conflict, not a silent add');
  assert.match(newRule?.why ?? '', /overlaps your rule/);
});
