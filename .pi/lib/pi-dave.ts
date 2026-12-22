/** Entry point for the standalone npm distribution. */
import type {ExtensionAPI} from '@earendil-works/pi-coding-agent';
import {readFileSync} from 'node:fs';
import {registerCore} from './dave-core.ts';
import {yieldToLoadedCopy} from './single-copy.ts';
import {notifyReadable} from './terminal-text.ts';
import {boardCard} from './board-card.ts';

const guide = [
  'DAVE Core keeps your task board in .dave/ and shares task context with your current Pi model.',
  'Keep .dave/ out of version control. Only record information you want to share with that model.',
  'Use /dave start <goal>, then /dave plan <step> and /dave status.',
  'Use /dave check to review and run the verify commands in .pi/checks.json.',
  'Without a profile, record manual results with /dave evidence <result>.',
  'Use /dave done to request review and /dave signoff to finish.',
].join('\n');

export default function piDave(pi: ExtensionAPI): void {
  if (yieldToLoadedCopy(pi, 'dave', import.meta.url)) return;
  const core = registerCore(pi, {
    checks: 'confirm',
    commands: [
      {name: 'setup', help: 'see how DAVE works and optionally start a task'},
      {name: 'version', help: 'show the installed package version'},
      {name: 'upgrade', help: 'show how to update through Pi'},
    ],
    async handle(action, _words, ctx) {
      if (action === 'version' || action === 'upgrade') {
        const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {version: string};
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
