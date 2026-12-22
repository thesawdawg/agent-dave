// /guard drill: start, stop or expose the drill server on the LAN. Pure command logic with an
// injected env, the same shape as world-command.ts, so tests drive it without a server or a UI.
import type {DrillLinks, DrillMode} from '../../docs/guard-review/drill/server.ts';

export const DRILL_ACTIONS = [
  {value: 'open', description: 'Start the drill on this machine and open it'},
  {value: 'lan', description: 'Start the drill on the LAN so other devices can play'},
  {value: 'stop', description: 'Stop the drill server'},
];

export type DrillCommand = {
  local: boolean;
  start: (mode: DrillMode) => Promise<DrillLinks>;
  close: () => Promise<boolean>;
  open: (url: string) => Promise<boolean>;
  notify: (text: string, level?: 'info' | 'warning' | 'error') => void;
};

export async function runDrillCommand(args: string, env: DrillCommand, slash = "/guard"): Promise<void> {
  const action = args.trim() || 'open';
  if (!DRILL_ACTIONS.some((item) => item.value === action)) {
    env.notify(`Usage: ${slash} drill [open | lan | stop]`, 'warning');
    return;
  }
  if (action === 'stop') {
    env.notify((await env.close()) ? 'The guard drill is closed.' : 'The guard drill was not running.');
    return;
  }
  if (!env.local) {
    env.notify(`Run ${slash} drill from a local Pi terminal.`, 'warning');
    return;
  }
  try {
    const mode: DrillMode = action === 'lan' ? 'lan' : 'local';
    const links = await env.start(mode);
    const opened = await env.open(links.localUrl);
    const lines = [
      mode === 'lan'
        ? 'The guard drill is open on your private IPv4 LAN. Anyone on the LAN can play; every answer still saves to this machine.'
        : 'The guard drill is open on this machine only.',
      `${opened ? 'On this machine' : 'Open in your browser'}: ${links.localUrl}`,
      ...(mode === 'lan' ? links.lanUrls : []),
      `${slash} drill stop to end it.`,
    ];
    env.notify(lines.join('\n'));
  } catch (error) {
    env.notify(`The guard drill could not start. ${error instanceof Error ? error.message : String(error)}`, 'warning');
  }
}
