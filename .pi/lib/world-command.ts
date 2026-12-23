import type {WorldLinks} from './world-server.ts';

export const WORLD_ACTIONS = [
  {value: 'open', description: 'Watch your agents at work, on this machine only'},
  {value: 'close', description: 'Stop serving DAVE World'},
];

type WorldCommand = {
  local: boolean;
  start: () => Promise<WorldLinks>;
  close: () => Promise<boolean>;
  open: (url: string) => Promise<boolean>;
  notify: (text: string, level?: 'info' | 'warning' | 'error') => void;
};

export async function runWorldCommand(args: string, env: WorldCommand): Promise<void> {
  const typed = args.trim() || 'open';
  // The network mode is gone, so its old names now all open World on this machine.
  const action = typed === 'soft-open' || typed === 'start' ? 'open' : typed;
  if (!WORLD_ACTIONS.some(item => item.value === action)) {
    env.notify('Usage: /dave world [open | close]', 'warning');
    return;
  }
  if (action === 'close') {
    env.notify(await env.close() ? 'DAVE World is closing.' : 'DAVE World is already closed.');
    return;
  }
  if (!env.local) {
    env.notify('Open DAVE World from a local Pi terminal.', 'warning');
    return;
  }
  try {
    const {localUrl} = await env.start();
    const opened = await env.open(localUrl);
    const lines = [
      'DAVE World is open on this machine only.',
      `${opened ? 'Address' : 'Open in your browser'}: ${localUrl}`,
      'It closes by itself after an hour without work. /dave world close stops it now, for every Pi session.',
    ];
    env.notify(lines.join('\n'));
  } catch (error) {
    env.notify(`DAVE World could not open. ${error instanceof Error ? error.message : String(error)}`, 'warning');
  }
}
