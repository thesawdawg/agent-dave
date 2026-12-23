/**
 * What you can do to an agent from DAVE World: open its terminal, answer its permission prompt, or send it one line.
 * manager-dave carries everything out and applies its own checks and audit log. Nothing here runs a shell.
 */
import {execFile, spawn} from 'node:child_process';
import {accessSync, constants} from 'node:fs';
import path from 'node:path';
import {record, workshopText} from './world-data.ts';

export type ActionResult = {ok: boolean; message: string};
type Program = {cmd: string; args: string[]};
export type ActionTools = {
  /** Run mdave with these arguments. Rejects with the reason it gave. */
  mdave: (args: string[]) => Promise<unknown>;
  /** Open a terminal window that runs mdave with these arguments. */
  terminal: (args: string[]) => Promise<boolean>;
};

const SESSION = /^[A-Za-z0-9][\w.-]{0,127}$/;
const REF = /^[a-f0-9]{8,64}$/;
const MESSAGE_LIMIT = 2000;
const refuse = (message: string): ActionResult => ({ok: false, message});

function mdave(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => execFile('mdave', args, {encoding: 'utf8', timeout: 10_000, windowsHide: true}, (error, _output, problem) => {
    if (!error) resolve();
    else if (error.killed) reject(new Error('manager-dave took too long. Check the terminal to see whether it arrived.'));
    else reject(new Error(workshopText(problem.replace(/^Error:\s*/, ''), 300) || 'manager-dave could not do that.'));
  }));
}

function installed(program: string): boolean {
  return (process.env.PATH ?? '').split(path.delimiter).some(folder => {
    try { accessSync(path.join(folder, program), constants.X_OK); return folder !== ''; } catch { return false; }
  });
}

/** Terminal programs and how each one takes a command, the user's own choice first. */
function terminals(command: string[]): Program[] {
  if (process.platform === 'darwin') {
    // Every argument is a fixed word or an id checked against SESSION, so there is nothing to quote.
    return [{cmd: 'osascript', args: ['-e', `tell application "Terminal" to do script "${command.join(' ')}"`, '-e', 'tell application "Terminal" to activate']}];
  }
  const own = process.env.TERMINAL;
  return [
    ...(own && installed(own) ? [{cmd: own, args: ['-e', ...command]}] : []),
    {cmd: 'ptyxis', args: ['--new-window', '--', ...command]},
    {cmd: 'gnome-terminal', args: ['--', ...command]},
    {cmd: 'konsole', args: ['-e', ...command]},
    {cmd: 'kitty', args: command},
    {cmd: 'ghostty', args: ['-e', ...command]},
    {cmd: 'alacritty', args: ['-e', ...command]},
    {cmd: 'wezterm', args: ['start', '--', ...command]},
    {cmd: 'foot', args: command},
    {cmd: 'x-terminal-emulator', args: ['-e', ...command]},
    {cmd: 'xterm', args: ['-e', ...command]},
  ].filter(program => program.cmd === own || installed(program.cmd));
}

async function openTerminal(args: string[]): Promise<boolean> {
  // Inside tmux, attaching would switch the window Pi is in instead of using the new one.
  const {TMUX: _tmux, TMUX_PANE: _pane, ...env} = process.env;
  const program = terminals(['mdave', ...args])[0];
  if (!program) return false;
  return new Promise(resolve => {
    const child = spawn(program.cmd, program.args, {stdio: 'ignore', detached: true, env});
    // Some terminals hand over to a running one and exit, others stay open as long as the window.
    const timer = setTimeout(() => { child.unref(); resolve(true); }, 1500);
    child.once('error', () => { clearTimeout(timer); resolve(false); });
    child.once('exit', code => { clearTimeout(timer); resolve(code === 0); });
  });
}

/** Carry out one action from World's page. Everything in value is untrusted. */
export async function runWorldAction(value: unknown, tools: ActionTools = {mdave, terminal: openTerminal}): Promise<ActionResult> {
  const request = record(value);
  const session = request?.session;
  if (!request || typeof session !== 'string' || !SESSION.test(session)) return refuse('World did not understand that.');
  try {
    if (request.action === 'terminal') {
      return await tools.terminal(['attach', session])
        ? {ok: true, message: 'Its terminal is opening.'}
        : refuse(`World could not open a terminal. Run this in one: mdave attach ${session}`);
    }
    if (request.action === 'answer') {
      const {choice, ref} = request;
      if ((choice !== 'once' && choice !== 'deny') || typeof ref !== 'string' || !REF.test(ref)) return refuse('World did not understand that answer.');
      await tools.mdave(['answer', '--ref', ref, '--', session, choice]);
      return {ok: true, message: choice === 'once' ? 'Allowed once.' : 'Denied.'};
    }
    if (request.action === 'message') {
      const text = typeof request.text === 'string' ? request.text.trim() : '';
      if (!text) return refuse('Write a message first.');
      if (text.length > MESSAGE_LIMIT) return refuse(`Keep it under ${MESSAGE_LIMIT} characters.`);
      if (/\p{Cc}/u.test(text)) return refuse('Send one line at a time.');
      // In an agent's input box, ! runs a command at once and / changes its settings.
      if (/^[!/]/.test(text)) return refuse('Messages that start with ! or / act like commands. Type those in its terminal.');
      await tools.mdave(['reply', '--', session, text]);
      return {ok: true, message: 'Sent.'};
    }
    return refuse('World did not understand that.');
  } catch (error) {
    return refuse(error instanceof Error ? error.message : 'manager-dave could not do that.');
  }
}
