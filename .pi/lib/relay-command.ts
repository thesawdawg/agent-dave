/**
 * `/dave relay`: the pi-courier bridge from inside DAVE — status, logs, restart, a prerequisites
 * check, and a setup pointer. The bridge itself is a standalone service (docs/relay.md); this
 * only wraps its CLI so the workflow stays under /dave. Read-only subs run straight through;
 * restart is confirmed by the caller first (you may be talking through the bridge you restart).
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export interface Exec {
  (cmd: string, args: string[], opts?: { timeout?: number }): Promise<{ code: number; stdout: string; stderr: string }>;
}

const COURIER = "pi-courier";
const CONFIG_FILE = path.join(homedir(), ".config", "pi-courier", "pi-courier.json");
const TIMEOUT = 15_000;
const USAGE = "/dave relay [status] | wizard | logs | restart | doctor | setup";

const out = (r: { code: number; stdout: string; stderr: string }): string => `${r.stdout}\n${r.stderr}`.trim();
const tail = (s: string, lines = 6): string => s.split("\n").slice(-lines).join("\n");

/** Did the exec fail to find the command at all (ENOENT, shell "not found")? */
const missing = (r: { code: number; stdout: string; stderr: string }) => r.code === 127 || /not found|ENOENT/i.test(out(r));

const NOT_INSTALLED = `pi-courier isn't installed on this machine. /dave relay wizard can install and configure it, or do it in a terminal: npm install -g pi-courier@1.8.2, then pi-courier setup (docs/relay.md).`;

const SETUP_STEPS = [
  "The easy path is /dave relay wizard — it writes the config and enables the service.",
  "To do it by hand in a terminal on the server (pi-courier's own wizard is interactive):",
  "  1. npm install -g pi-courier@1.8.2   (pin the reviewed version)",
  "  2. pi-courier setup                  (homeserver, bot login, E2EE on, trusted users)",
  "  3. pi-courier enable                 (systemd --user service)",
  "  4. sudo loginctl enable-linger $USER (survives logout)",
  "Homeserver choices and the risks are in docs/relay.md.",
].join("\n");

/** One doctor line per prerequisite: installed, right versions, configured, service present. */
async function doctor(exec: Exec): Promise<string> {
  const lines: string[] = [];
  const probe = async (name: string, cmd: string, args: string[], ok: (r: { code: number; stdout: string; stderr: string }) => string | undefined): Promise<void> => {
    try {
      const r = await exec(cmd, args, { timeout: TIMEOUT });
      lines.push(missing(r) ? `✗ ${name}: not found` : (ok(r) ?? `✗ ${name}: ${tail(out(r), 2) || `exited ${r.code}`}`));
    } catch (error) {
      lines.push(`✗ ${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  await probe("node", "node", ["--version"], (r) => {
    const m = /^v(\d+)\.(\d+)\.(\d+)/.exec(r.stdout.trim());
    return m && (Number(m[1]) > 22 || (Number(m[1]) === 22 && Number(m[2]) >= 19)) ? `✓ node ${r.stdout.trim()} (pi needs ≥ 22.19)` : `✗ node ${r.stdout.trim() || "?"} — pi-courier needs ≥ 22.19`;
  });
  await probe("pi", "pi", ["--version"], (r) => `✓ pi ${r.stdout.trim()}`);
  await probe(COURIER, COURIER, ["--version"], (r) => `✓ pi-courier ${r.stdout.trim()}`);
  if (existsSync(CONFIG_FILE)) {
    try {
      const parsed = JSON.parse(readFileSync(CONFIG_FILE, "utf8")) as Record<string, unknown>;
      lines.push(`✓ config ${CONFIG_FILE}${parsed.homeserver ? ` (${String(parsed.homeserver)})` : ""}`);
    } catch {
      lines.push(`✗ config ${CONFIG_FILE} exists but isn't valid JSON`);
    }
  } else {
    lines.push(`✗ no config at ${CONFIG_FILE} — run pi-courier setup on the server`);
  }
  await probe("service", "systemctl", ["--user", "is-active", COURIER], (r) =>
    r.stdout.trim() === "active" ? `✓ service active` : `✗ service ${r.stdout.trim() || "not found"} (pi-courier enable installs it)`);
  return lines.join("\n");
}

export async function relayCommand(words: string[], exec: Exec): Promise<{ text: string; warning?: boolean }> {
  const [sub = "status"] = words;
  switch (sub) {
    case "status": {
      try {
        const r = await exec(COURIER, ["status"], { timeout: TIMEOUT });
        if (missing(r)) return { text: NOT_INSTALLED, warning: true };
        const configNote = existsSync(CONFIG_FILE) ? "" : `\nNo config at ${CONFIG_FILE} yet — /dave relay setup lists the steps.`;
        return { text: `${out(r) || `pi-courier status exited ${r.code}`}${configNote}`, warning: r.code !== 0 };
      } catch (error) {
        return { text: `${NOT_INSTALLED}\n(${error instanceof Error ? error.message : String(error)})`, warning: true };
      }
    }
    case "logs": {
      try {
        const r = await exec(COURIER, ["logs"], { timeout: TIMEOUT });
        if (missing(r)) return { text: NOT_INSTALLED, warning: true };
        return { text: tail(out(r), 40) || "No logs.", warning: r.code !== 0 };
      } catch (error) {
        return { text: `Couldn't read logs: ${error instanceof Error ? error.message : String(error)}`, warning: true };
      }
    }
    case "restart": {
      // The caller confirms first: a restart ends the channel you're possibly talking on.
      try {
        const r = await exec(COURIER, ["restart"], { timeout: 30_000 });
        if (missing(r)) return { text: NOT_INSTALLED, warning: true };
        return { text: r.code === 0 ? "pi-courier restarted; the bridge takes a few seconds to come back." : `Restart exited ${r.code}: ${tail(out(r))}`, warning: r.code !== 0 };
      } catch (error) {
        return { text: `Couldn't restart: ${error instanceof Error ? error.message : String(error)}`, warning: true };
      }
    }
    case "doctor":
      return { text: await doctor(exec) };
    case "setup":
      return { text: SETUP_STEPS };
    default:
      return { text: `Unknown: ${sub}.\n${USAGE}`, warning: true };
  }
}
