import type {WorldLinks, WorldMode} from './world-server.ts';

export const WORLD_ACTIONS = [
  {value: 'open', description: 'Open on the LAN with a private link'},
  {value: 'start', description: 'Open on the LAN with a private link'},
  {value: 'soft-open', description: 'Open on this machine only'},
  {value: 'close', description: 'Stop serving DAVE World'},
];

type WorldCommand = {
  local: boolean;
  start: (mode: WorldMode) => Promise<WorldLinks>;
  close: () => Promise<boolean>;
  open: (url: string) => Promise<boolean>;
  notify: (text: string, level?: 'info' | 'warning' | 'error') => void;
};

export async function runWorldCommand(args: string, env: WorldCommand): Promise<void> {
  const action = args.trim() || 'soft-open';
  if (!WORLD_ACTIONS.some(item => item.value === action)) {
    env.notify('Usage: /dave world [open | start | soft-open | close]', 'warning');
    return;
  }
  if (action === 'close') {
    env.notify(await env.close() ? 'DAVE World is closed.' : 'DAVE World is already closed.');
    return;
  }
  if (!env.local) {
    env.notify('Open DAVE World from a local Pi terminal.', 'warning');
    return;
  }
  try {
    const mode = action === 'soft-open' ? 'local' : 'lan';
    const links = await env.start(mode);
    const opened = await env.open(links.localUrl);
    const lines = [
      mode === 'local' ? 'DAVE World is open on this machine only.' : 'DAVE World is open on your private IPv4 LAN. The links grant read access over HTTP.',
      `${opened ? 'On this machine' : 'Open in your browser'}: ${links.localUrl}`,
      ...links.lanUrls,
      'Use /dave world close to stop serving.',
    ];
    env.notify(lines.join('\n'));
  } catch (error) {
    env.notify(`DAVE World could not open. ${error instanceof Error ? error.message : String(error)}`, 'warning');
  }
}
