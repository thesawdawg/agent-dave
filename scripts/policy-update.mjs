#!/usr/bin/env node
// Merge guard policy upgrades without pi: the same three-way merge /guard policy update uses,
// as a terminal flow. setup.sh --update runs it; --check (or no terminal) only reports.
//   node scripts/policy-update.mjs --agent-dir DIR --repo DIR [--check]

import {createInterface} from 'node:readline/promises';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {findBase} from '../.pi/lib/policy-base.ts';
import {applyUpgrade, describeKey, planUpgrade, readPolicy} from '../.pi/lib/policy-merge.ts';
import {writeUpgrade} from '../.pi/lib/policy-write.ts';

const argv = process.argv.slice(2);
const arg = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const agentDir = arg('--agent-dir');
const repo = arg('--repo');
if (!agentDir || !repo) {
  console.error('usage: policy-update.mjs --agent-dir DIR --repo DIR [--check]');
  process.exit(2);
}
const checkOnly = argv.includes('--check') || !process.stdin.isTTY;
const policyFile = path.join(agentDir, 'guard.jsonc');
const baseFile = path.join(agentDir, 'guard.base.jsonc');
const templateFile = path.join(repo, 'templates', 'guard.jsonc');

if (!existsSync(policyFile)) { console.log(`no ${policyFile} — nothing to update`); process.exit(0); }
const mine = readPolicy(readFileSync(policyFile, 'utf8'));
const next = readPolicy(readFileSync(templateFile, 'utf8'));
const found = findBase(mine.text, repo, baseFile);
const plan = planUpgrade(found.base, mine, next);
const waiting = plan.items.filter(i => i.kind !== 'keep');
const conflicts = plan.items.filter(i => i.kind === 'conflict');
const cleans = waiting.length - conflicts.length;
if (!waiting.length) { console.log('guard policy: up to date'); process.exit(0); }
console.log(`guard policy: ${waiting.length} upgrades waiting (${conflicts.length} conflicts); run /guard policy update in pi`);
if (checkOnly) process.exit(0);

// A conflict's side as it would appear in the file: the rule's source, or the setting's value.
const side = (doc, c) => c.area === 'rule'
  ? doc.rules.find(r => r.key === c.key)?.source ?? '(absent)'
  : JSON.stringify(doc.settings[c.key] ?? '(absent)');
const line = i => {
  const name = describeKey(i.area, i.key);
  if (i.kind === 'clean') return `${i.change}: ${i.area} ${name}`;
  if (i.kind === 'keep') return `keep: ${i.area} ${name}`;
  return `${choices.get(`${i.area}:${i.key}`) === 'next' ? 'upgrade' : 'keep'}: ${i.area} ${name}`;
};

const rl = createInterface({input: process.stdin, output: process.stdout});
// Ctrl+D or a cut stream answers a question by throwing AbortError — a cancel, not a crash.
const ask = q => rl.question(q).catch(() => undefined);
const baseNote = found.from === 'history' ? `matched your template at commit ${found.commit.slice(0, 10)}`
  : found.from === 'file' ? 'matched your template from guard.base.jsonc'
  : 'no base found: every difference is a conflict';
console.log(`  ${cleans} apply cleanly · ${conflicts.length} conflict with rules or settings you changed (${baseNote})`);
const choices = new Map();
const answer = ((await ask('[a] accept all upgrades  [r] review conflicts  [k] keep mine on conflicts  [s] skip  ')) ?? 's').trim().toLowerCase();
if (answer === 'a') for (const c of conflicts) choices.set(`${c.area}:${c.key}`, 'next');
else if (answer === 'k') for (const c of conflicts) choices.set(`${c.area}:${c.key}`, 'mine');
else if (answer === 'r') {
  let bulk;
  for (const c of conflicts) {
    if (bulk) { choices.set(`${c.area}:${c.key}`, bulk); continue; }
    console.log(`\n${describeKey(c.area, c.key)}: ${c.why}`);
    console.log(`  yours:   ${side(mine, c)}`);
    console.log(`  upgrade: ${side(next, c)}`);
    const pick = ((await ask('[m]ine / [u]pgrade / [A]ll upgrades / [M]ine for all  ')) ?? 'm').trim();
    if (pick === 'u') choices.set(`${c.area}:${c.key}`, 'next');
    else if (pick === 'A') { choices.set(`${c.area}:${c.key}`, 'next'); bulk = 'next'; }
    else if (pick === 'M') { choices.set(`${c.area}:${c.key}`, 'mine'); bulk = 'mine'; }
    else choices.set(`${c.area}:${c.key}`, 'mine');
  }
} else { rl.close(); console.log('skipped — nothing written'); process.exit(0); }

const merged = applyUpgrade(mine, next, plan, choices);
console.log('\nchanges:');
for (const i of plan.items) console.log(`  ${line(i)}`);
const go = ((await ask(`write ${policyFile}? (a backup is saved first) [y/N] `)) ?? 'n').trim().toLowerCase();
rl.close();
if (go !== 'y' && go !== 'yes') { console.log('skipped — nothing written'); process.exit(0); }
const backup = writeUpgrade(policyFile, merged, baseFile, next.text);
console.log(`wrote ${policyFile}\n  backup: ${backup}\n  base:   ${baseFile}`);
