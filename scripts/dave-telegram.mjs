#!/usr/bin/env node
// DAVE over Telegram. Normally started by the systemd unit that scripts/telegram-setup.sh installs.
//
//   node scripts/dave-telegram.mjs run                      poll Telegram and drive pi (what the service runs)
//   node scripts/dave-telegram.mjs init                     write ~/.dave/telegram.json from DAVE_TG_TOKEN and DAVE_TG_USER
//   node scripts/dave-telegram.mjs add-project NAME FOLDER  let the chat reach one more folder
//   node scripts/dave-telegram.mjs check                    is a model provider connected? (exit 1 if not)
//   node scripts/dave-telegram.mjs status                   what is configured (the token is never shown)
//
// The token and user id come in through the environment, never as arguments, so they stay out of `ps`.
import {spawnSync} from 'node:child_process';
import {homedir} from 'node:os';
import path from 'node:path';
import {createTelegramApi} from '../.pi/lib/telegram/api.ts';
import {Bridge} from '../.pi/lib/telegram/bridge.ts';
import {CONFIG_PATH, STATE_DIR, initialConfig, loadConfig, saveConfig, withProject} from '../.pi/lib/telegram/config.ts';
import {acquireLock} from '../.pi/lib/telegram/lock.ts';
import {PiSession} from '../.pi/lib/telegram/session.ts';

const log = line => process.stderr.write(`${new Date().toISOString()} ${line}\n`);
const fail = message => { process.stderr.write(`${message}\n`); process.exit(1); };

/** The pi launcher: the managed one in ~/.pi/agent/bin when present. */
const piEnv = () => {
  const agentDir = process.env.PI_CODING_AGENT_DIR ?? path.join(homedir(), '.pi', 'agent');
  return {...process.env, PATH: `${path.join(agentDir, 'bin')}:${process.env.PATH ?? ''}`};
};

async function run() {
  const cfg = loadConfig();
  const release = acquireLock(path.join(STATE_DIR, 'bridge.lock'));
  const api = createTelegramApi(cfg.botToken);
  const link = new PiSession(cfg, log);
  const bridge = new Bridge({api, link, allowedUserIds: cfg.allowedUserIds, log});
  const stop = new AbortController();
  const quit = () => { stop.abort(); link.shutdown(); release(); };
  process.on('SIGINT', quit);
  process.on('SIGTERM', quit);
  process.on('exit', release);
  log(`DAVE Telegram bridge started as @${await api.getMe()} for ${cfg.allowedUserIds.length} user(s); projects: ${Object.keys(cfg.projects).join(', ')}`);
  await bridge.announce('DAVE is online. Send /help for commands.');
  await bridge.run(stop.signal);
  await bridge.idle();
}

async function init() {
  const token = process.env.DAVE_TG_TOKEN ?? '';
  const user = Number(process.env.DAVE_TG_USER ?? '');
  if (!Number.isSafeInteger(user) || user <= 0) fail('DAVE_TG_USER must be your numeric Telegram user id (message @userinfobot to find it).');
  let cfg;
  try { cfg = initialConfig(token, user); } catch (error) { fail(String(error.message)); }
  const username = await createTelegramApi(cfg.botToken).getMe().catch(error => fail(`Telegram rejected the token: ${error.message}`));
  saveConfig(cfg);
  console.log(`Saved ${CONFIG_PATH} (mode 600). Bot: @${username}. Reachable folder: ${cfg.projects.workspace}`);
}

function addProject([name, folder]) {
  if (!name || !folder) fail('usage: add-project NAME FOLDER');
  try {
    const cfg = withProject(loadConfig(), name, folder);
    saveConfig(cfg);
    console.log(`The chat can now switch to "${name}" (${cfg.projects[name]}). Restart the service to apply.`);
  } catch (error) { fail(String(error.message)); }
}

function check() {
  const piCommand = (() => { try { return loadConfig().piCommand; } catch { return 'pi'; } })();
  const out = spawnSync(piCommand, ['--list-models', '--offline'], {env: piEnv(), encoding: 'utf8', timeout: 30_000});
  if (out.error) fail(`could not run ${piCommand}: ${out.error.message}`);
  const rows = out.stdout.split('\n').filter(l => l.trim()).length;
  if (out.status !== 0 || rows < 2) fail('No model provider is connected on this machine. Run setup.sh (or scripts/connect.mjs) first.');
  console.log(`A provider is connected (${rows - 1} model(s) listed).`);
}

function status() {
  const cfg = loadConfig();
  console.log(JSON.stringify({configFile: CONFIG_PATH, allowedUserIds: cfg.allowedUserIds, projects: cfg.projects, piCommand: cfg.piCommand}, null, 2));
}

const [command, ...rest] = process.argv.slice(2);
const commands = {run, init, 'add-project': () => addProject(rest), check, status};
if (!commands[command]) fail('usage: dave-telegram.mjs run | init | add-project NAME FOLDER | check | status');
Promise.resolve(commands[command]()).catch(error => fail(`${error.message}`));
