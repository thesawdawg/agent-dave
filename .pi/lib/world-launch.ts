/**
 * `/dave world`: write the 8-bit page next to the user's other DAVE files and open it in a browser.
 *
 * The page is DAVE's own `world/` folder (HTML, script, styles, sprites, the pixel font) copied to ~/.pi/agent/dave-world/,
 * plus `data.js` with the sessions. The data is a script, not a JSON file, because browsers won't `fetch` local files.
 * Nothing is sent anywhere and nothing keeps running afterwards.
 */
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { AUDIT_FILE_NAME } from "./guard-audit.ts";
import { buildWorld, type World } from "./world-data.ts";

export const WORLD_DIR_NAME = "dave-world";

export type Published = { dir: string; index: string; world: World };

/** The page's data file. `<` is escaped so a command containing `</script>` can't end the script early. */
export function dataScript(world: World): string {
  return `window.DAVE_WORLD = ${JSON.stringify(world).replace(/</g, "\\u003c").replace(/[\u2028\u2029]/g, " ")};\n`;
}

/** Copy the page from the package and write the data. Throws if the package has no world folder. */
export function publishWorld(packageRoot: string, agentDir: string, now: Date = new Date()): Published {
  const source = path.join(packageRoot, "world");
  if (!existsSync(path.join(source, "index.html"))) throw new Error(`the page is missing from this copy of DAVE (${source})`);
  const dir = path.join(agentDir, WORLD_DIR_NAME);
  mkdirSync(dir, { recursive: true });
  cpSync(source, dir, { recursive: true, force: true });
  const audit = path.join(agentDir, AUDIT_FILE_NAME);
  const world = buildWorld([`${audit}.1`, audit], path.join(agentDir, "sessions"), now);
  writeFileSync(path.join(dir, "data.js"), dataScript(world), "utf8");
  return { dir, index: path.join(dir, "index.html"), world };
}

const isWsl = (): boolean => { try { return /microsoft/i.test(readFileSync("/proc/version", "utf8")); } catch { return false; } };

/** Where a Windows program can find a file that lives in WSL (\\wsl.localhost\...), or undefined outside WSL. */
export function windowsPath(file: string): string | undefined {
  try { return execFileSync("wslpath", ["-w", file], { encoding: "utf8", timeout: 3000 }).trim() || undefined; } catch { return undefined; }
}

/** The commands that may open a page on this machine, best first. */
export function openCommands(file: string, platform: NodeJS.Platform = process.platform, wsl: boolean = platform === "linux" && isWsl()): { cmd: string; args: string[] }[] {
  const url = pathToFileURL(file).href;
  if (platform === "darwin") return [{ cmd: "open", args: [url] }];
  if (platform === "win32") return [{ cmd: "cmd", args: ["/c", "start", "", url] }];
  const win = wsl ? windowsPath(file) : undefined;
  return [...(wsl ? [{ cmd: "wslview", args: [file] }, ...(win ? [{ cmd: "explorer.exe", args: [win] }] : [])] : []), { cmd: "xdg-open", args: [url] }];
}

/** Try each way of opening the page until one works; resolves to true if one did. Never throws. */
export async function openInBrowser(file: string): Promise<boolean> {
  for (const command of openCommands(file)) {
    const worked = await new Promise<boolean>((resolve) => {
      try {
        const child = spawn(command.cmd, command.args, { stdio: "ignore", detached: true });
        // A launcher that exits 0 opened it; one that is still running after a moment is the browser itself. explorer.exe exits 1 even when it worked.
        const timer = setTimeout(() => { child.unref(); resolve(true); }, 1500);
        child.once("error", () => { clearTimeout(timer); resolve(false); });
        child.once("exit", (code) => { clearTimeout(timer); resolve(code === 0 || command.cmd === "explorer.exe"); });
      } catch { resolve(false); }
    });
    if (worked) return true;
  }
  return false;
}
