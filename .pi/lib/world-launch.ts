/** Browser launch for DAVE's local reports and the workshop listener. */
import {execFileSync, spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

type Launch = {cmd: string; args: string[]};

const isWsl = (): boolean => { try { return /microsoft/i.test(readFileSync('/proc/version', 'utf8')); } catch { return false; } };

function windowsPath(file: string): string | undefined {
  try { return execFileSync('wslpath', ['-w', file], {encoding: 'utf8', timeout: 3000}).trim() || undefined; } catch { return undefined; }
}

function openCommands(file: string): Launch[] {
  const url = pathToFileURL(file).href;
  if (process.platform === 'darwin') return [{cmd: 'open', args: [url]}];
  if (process.platform === 'win32') return [{cmd: 'cmd', args: ['/c', 'start', '', url]}];
  if (!isWsl()) return [{cmd: 'xdg-open', args: [url]}];
  const win = windowsPath(file);
  return [{cmd: 'wslview', args: [file]}, ...(win ? [{cmd: 'explorer.exe', args: [win]}] : []), {cmd: 'xdg-open', args: [url]}];
}

/** Open a generated workshop URL using argv-safe browser launchers. */
export function openWorldUrl(url: string): Promise<boolean> {
  if (process.platform === 'darwin') return launch([{cmd: 'open', args: [url]}]);
  const windows: Launch = {cmd: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url]};
  if (process.platform === 'win32') return launch([windows]);
  return launch([
    ...(isWsl() ? [{cmd: 'wslview', args: [url]}, windows] : []),
    {cmd: 'xdg-open', args: [url]},
  ]);
}

export function openInBrowser(file: string): Promise<boolean> {
  return launch(openCommands(file));
}

async function launch(commands: Launch[]): Promise<boolean> {
  for (const command of commands) {
    const worked = await new Promise<boolean>((resolve) => {
      try {
        const child = spawn(command.cmd, command.args, {stdio: 'ignore', detached: true});
        // A launcher that stays running may be the browser itself. Explorer sometimes exits 1 after opening a file.
        const timer = setTimeout(() => { child.unref(); resolve(true); }, 1500);
        child.once('error', () => { clearTimeout(timer); resolve(false); });
        child.once('exit', code => { clearTimeout(timer); resolve(code === 0 || command.cmd === 'explorer.exe'); });
      } catch { resolve(false); }
    });
    if (worked) return true;
  }
  return false;
}
