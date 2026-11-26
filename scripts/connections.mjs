#!/usr/bin/env node
// Check and update DAVE's model connections: do the models still exist, what can they do, and what are they for.
//
//   node scripts/connections.mjs check [--probe]    read-only report, every provider (nothing is written)
//   node scripts/connections.mjs update [--probe] [--dry-run] [--yes]
//                                                   show the changes, ask, back up, then edit models.json and settings.json
//   node scripts/connections.mjs setup [--ask]      setup.sh's step: applies the saved answer (default: not allowed) and updates;
//                                                   --ask asks again (setup's E key), DAVE_ALLOW_CONFIG_EDITS=yes|no answers it
//   node scripts/connections.mjs allow | revoke     give or take back that permission
//
// Models get a tag in their display name (the id is never touched, pi sends it to the API as written):
//   [agent] can call tools   [chat] chat only   [vision] reads images   [reasoning] thinks
//   [decision-s1] a System One decision model (Clef)   [decision] any other decision model
// A name you wrote yourself is kept. --probe also sends each model a one-token chat request, which is slower.
// Only providers DAVE created (see "managed" in dave-connections.json) are edited; others are only reported on.
// Every write first copies the file to <file>.dave-backup-<time>. Without a terminal, --yes is needed to apply.
import os from "node:os";
import { createInterface } from "node:readline/promises";
import { agentDir, applyPlan, readConsent, writeConsent } from "../.pi/lib/connections/files.ts";
import { planUpdate } from "../.pi/lib/connections/plan.ts";
import { gather, renderCheck, renderPlan, writableProviders } from "../.pi/lib/connections/run.ts";

const args = process.argv.slice(2);
const command = args[0] ?? "check";
const flag = name => args.includes(name);
const dir = agentDir();
const interactive = process.stdin.isTTY && process.stdout.isTTY;
import {answered, fail, note, ok, prompt, say, warn} from './style.mjs';

/** Asks a yes/no question; `def` is the answer for Enter and for no terminal. */
async function confirm(question, def) {
  if (!interactive) return def;
  const rl = createInterface({input: process.stdin, output: process.stdout});
  try {
    const answer = (await rl.question(prompt(`  ${question} [${def ? 'Y/n' : 'y/N'}]: `))).trim().toLowerCase();
    answered(answer ? (answer.startsWith('y') ? 'yes' : 'no') : def ? 'yes' : 'no');
    return answer ? answer.startsWith('y') : def;
  } finally { rl.close(); }
}

async function check() {
  const g = await gather(dir, {probe: flag('--probe')});
  if (!Object.keys(g.models.providers).length) return say('No model providers in models.json yet. Run setup.sh first.');
  renderCheck(g).forEach(l => say(l));
}

async function update({setupStep = false, assumeYes = false} = {}) {
  let consent = readConsent(dir);
  if (!consent.mayModify) {
    say(consent.asked ? '  DAVE may not edit your model files (you said no). Allow it with: node scripts/connections.mjs allow' : '  DAVE has not been given permission to edit your model files. Run: node scripts/connections.mjs allow');
    return;
  }
  const g = await gather(dir, {probe: flag('--probe')});
  // Providers DAVE didn't create: ask per provider, only with a terminal, and only for this run.
  const others = Object.keys(g.models.providers).filter(id => !consent.managed.includes(id) && g.servers[id]?.reachable);
  const approved = [];
  for (const id of others) if (interactive && !flag('--yes') && !assumeYes && await confirm(`"${id}" wasn't created by DAVE. May this run edit it too?`, false)) approved.push(id);
  const plan = planUpdate({models: g.models, settings: g.settings, servers: g.servers, writable: writableProviders(consent, g.models, approved)});
  const lines = renderPlan(plan);
  Object.entries(g.servers).filter(([, v]) => !v.reachable).forEach(([id, v]) => warn(`${id}: not checked (${v.note})`));
  if (!plan.changes.length || (!plan.modelsChanged && !plan.settingsChanged)) { lines.forEach(l => say(l)); ok(setupStep ? 'Your model connections already look right.' : 'Nothing to change.'); return; }
  say(`  ${plan.modelsChanged || plan.settingsChanged ? 'Changes' : 'Notes'}:`);
  lines.forEach(l => say('   ' + l));
  if (flag('--dry-run')) return say('  (dry run: nothing written)');
  if (!interactive && !flag('--yes') && !assumeYes) return warn('No terminal to confirm on, so nothing was written. Run with --yes to apply.');
  if (!flag('--yes') && !assumeYes && !await confirm('Apply these changes? Both files are backed up first.', true)) return say('  Left everything as it was.');
  const backups = applyPlan(plan, true, dir);
  backups.forEach(b => ok(`Backup: ${b}`));
  ok('Model connections updated.');
}

async function setup() {
  const consent = readConsent(dir);
  const env = (process.env.DAVE_ALLOW_CONFIG_EDITS ?? '').toLowerCase();
  // Nobody is asked unless --ask says so: an unset answer means the default, not allowed (nothing is recorded for it).
  if (!flag('--ask') && !(env && !consent.asked)) {
    if (!consent.asked) return note('Not set, so it stays off (the default): DAVE leaves your model files alone.');
    if (!consent.mayModify) return note('Off, as you chose: DAVE leaves your model files alone.');
  } else {
    if (!env && !interactive) return say('  Model connections: not changed. To let DAVE keep them accurate, run: node scripts/connections.mjs allow');
    say("  DAVE checks that each model still exists, learns what it can do, tags it by purpose ([agent] [chat] [vision] [reasoning] [decision] [decision-s1]) and fixes a default model that is missing or can't chat.");
    say("  That means editing settings.json and models.json in " + dir.replace(os.homedir(), '~') + " (backed up first).");
    const allow = env ? ['yes', 'y', '1', 'true'].includes(env) : await confirm('May DAVE edit those two files?', Boolean(consent.mayModify));
    writeConsent({...consent, asked: true, mayModify: allow}, dir);
    if (!allow) return note("Not allowed. DAVE won't touch those files. Allow later: node scripts/connections.mjs allow");
    ok('Allowed. Change your mind any time: node scripts/connections.mjs revoke');
  }
  await update({setupStep: true, assumeYes: ['yes', 'y', '1', 'true'].includes(env)});
}

const commands = {
  check,
  update,
  setup,
  allow: async () => { writeConsent({...readConsent(dir), asked: true, mayModify: true}, dir); ok('DAVE may edit settings.json and models.json (with backups). Run: node scripts/connections.mjs update'); },
  revoke: async () => { writeConsent({...readConsent(dir), asked: true, mayModify: false}, dir); ok('DAVE will no longer edit settings.json or models.json.'); },
};
if (!commands[command]) { process.stderr.write('usage: connections.mjs check | update | setup | allow | revoke  [--probe] [--dry-run] [--yes]\n'); process.exit(1); }
commands[command]().catch(error => { fail(error.message); process.exit(1); });
