/** Entry point for the standalone npm distribution. */
import type {ExtensionAPI} from '@earendil-works/pi-coding-agent';
import {readFileSync} from 'node:fs';
import {agentDir} from './connections/files.ts';
import {modelsCommand} from './connections/command.ts';
import {hideFrom, readHidden, skillsCommand, type SkillEntry} from './skill-visibility.ts';
import {isPiMcpServerName} from './mcp-server-name.mjs';
import path from 'node:path';
import {registerCore} from './dave-core.ts';
import {yieldToLoadedCopy} from './single-copy.ts';
import {notifyReadable} from './terminal-text.ts';

/** Only the explicitly selected MCP identifier belongs in the prompt, never connection details. */
function redmineBinding(): string {
  try {
    const settings = JSON.parse(readFileSync(path.join(agentDir(), 'dave.json'), 'utf8')) as {redmine?: {existingServer?: unknown}};
    const id = settings.redmine?.existingServer;
    if (!id) return '';
    return isPiMcpServerName(id)
      ? `For Redmine use only MCP server ${id} with user permission. If unavailable, report the gap and continue locally.\n`
      : 'The saved Redmine binding is invalid. Report the gap and continue locally without using another server.\n';
  } catch { return ''; }
}

export default function piDave(pi: ExtensionAPI): void {
  if (yieldToLoadedCopy(pi, 'dave', import.meta.url)) return;
  registerCore(pi, {
    checks: 'confirm',
    prompt(event) {
      hideFrom((event.systemPromptOptions as {skills?: SkillEntry[]} | undefined)?.skills, readHidden());
      return redmineBinding();
    },
    commands: [
      {name: 'models', help: 'check | update | allow | revoke'},
      {name: 'skills', help: 'list | hide NAME | show NAME'},
      {name: 'version', help: 'show the installed package version'},
      {name: 'upgrade', help: 'show how to update through Pi'},
    ],
    async handle(action, words, ctx) {
      if (action === 'models') return modelsCommand(words, {
        confirm: (title, body) => ctx.ui.confirm(title, body),
        notify: (text, level) => notifyReadable(ctx, text, level),
      });
      if (action === 'skills') {
        const {skills} = ctx.getSystemPromptOptions() as {skills?: SkillEntry[]};
        return notifyReadable(ctx, skillsCommand(words, skills ?? []));
      }
      if (action === 'version' || action === 'upgrade') {
        const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {version: string};
        notifyReadable(ctx, `pi-dave ${manifest.version}\nFor npm installations, run pi update --extensions in your terminal.`);
      }
    },
  });
}
