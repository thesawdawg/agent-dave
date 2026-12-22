/** Entry point for the standalone npm distribution. */
import type {ExtensionAPI} from '@earendil-works/pi-coding-agent';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {agentDir} from './connections/files.ts';
import {modelsCommand} from './connections/command.ts';
import {hideFrom, readHidden, skillsCommand, type SkillEntry} from './skill-visibility.ts';
import {isPiMcpServerName} from './mcp-server-name.mjs';
import path from 'node:path';
import {registerCore} from './dave-core.ts';
import {yieldToLoadedCopy} from './single-copy.ts';
import {notifyReadable} from './terminal-text.ts';
import {boardCard} from './board-card.ts';

const guide = [
  'Use /guard setup for your policy and /dave setup config for models, skills and integrations.',
  'DAVE Core keeps your task board in .dave/ and shares task context with your current Pi model.',
  'Keep .dave/ out of version control. Only record information you want to share with that model.',
  'Use /dave start <goal>, then /dave plan <step> and /dave status.',
  'Use /dave check to review and run the verify commands in .pi/checks.json.',
  'Without a profile, record manual results with /dave evidence <result>.',
  'Use /dave done to request review and /dave signoff to finish.',
].join('\n');

/** Print the installed helper paths. A slash command never launches a terminal or reads a key. */
function configurationGuide(): string {
  const scripts = fileURLToPath(new URL('../../scripts/', import.meta.url));
  const run = (name: string): string => `node "${path.join(scripts, name + '.mjs')}"`;
  return [
    'Use /guard setup for rules, /guard models for reviewers, /dave config for board settings.',
    'Use /dave models check to query configured providers, /dave skills to list skills.',
    'Optional terminal commands for Node 22.18 or newer',
    `Model endpoint and key     ${run('connect')} --reconfigure`,
    `Judge with hidden input    ${run('connect')} --judge`,
    `GitHub and Redmine MCP     ${run('configure-dave')}`,
    `Shared skill inventory     ${run('skills')} check`,
    `Shared skill installation  ${run('skills')} install`,
    'Connection setup contacts the selected endpoint. Enabled MCP servers can start on reload. Shared skills affect other agents.',
  ].join('\n');
}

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
  const core = registerCore(pi, {
    checks: 'confirm',
    prompt(event) {
      hideFrom((event.systemPromptOptions as {skills?: SkillEntry[]} | undefined)?.skills, readHidden());
      return redmineBinding();
    },
    commands: [
      {name: 'setup', help: 'see how DAVE works and optionally start a task'},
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
      if (action === 'setup' && words[0] === 'config') return notifyReadable(ctx, configurationGuide());
      if (action === 'version' || action === 'upgrade') {
        const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {version: string};
        notifyReadable(ctx, `pi-dave ${manifest.version}\nFor npm installations, run pi update --extensions in your terminal.`);
        return;
      }
      notifyReadable(ctx, guide);
      if (core.board.state.task) {
        core.show(ctx, boardCard(core.board.state, {savedAt: core.savedAt}));
      } else if (ctx.hasUI) {
        const goal = await ctx.ui.input('First task goal (leave blank to skip)');
        if (!goal?.trim()) return;
        await core.apply('start', goal.trim(), ctx);
        core.show(ctx, boardCard(core.board.state, {action: 'start', savedAt: core.savedAt}));
      }
    },
  });
}
