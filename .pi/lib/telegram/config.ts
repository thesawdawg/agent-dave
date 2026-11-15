import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

/** What the bridge needs to run. The token is a secret: it is never logged or printed. */
export interface BridgeConfig {
  botToken: string;
  /** Telegram user ids allowed to talk to DAVE. Private chats only. */
  allowedUserIds: number[];
  /** Name to folder. The first entry is the default; /project can only pick among these. */
  projects: Record<string, string>;
  /** The pi launcher; resolved on PATH when it has no slash. */
  piCommand: string;
}

export const STATE_DIR = join(process.env.DAVE_HOME ?? join(homedir(), ".dave"), "telegram");
export const CONFIG_PATH = join(process.env.DAVE_HOME ?? join(homedir(), ".dave"), "telegram.json");
/** The one folder a fresh install can reach: empty, and DAVE's own. Anything else is added on purpose. */
export const DEFAULT_WORKSPACE = join(STATE_DIR, "workspace");

const NAME = /^[a-z0-9][a-z0-9_-]{0,30}$/;
const TOKEN = /^\d{5,}:[A-Za-z0-9_-]{20,}$/;

/** Checks a parsed config file and returns it typed, or throws a message saying what is wrong. */
export function parseConfig(raw: unknown): BridgeConfig {
  const bad = (why: string): never => { throw new Error(`telegram.json: ${why}`); };
  if (typeof raw !== "object" || raw === null) return bad("expected a JSON object");
  const o = raw as Record<string, unknown>;
  if (typeof o.botToken !== "string" || !TOKEN.test(o.botToken)) bad("botToken is missing or not a Telegram bot token");
  const ids = o.allowedUserIds;
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every((n) => Number.isSafeInteger(n) && (n as number) > 0)) {
    bad("allowedUserIds must be a non-empty list of numeric Telegram user ids");
  }
  const projects = o.projects;
  if (typeof projects !== "object" || projects === null || Array.isArray(projects) || Object.keys(projects).length === 0) {
    bad("projects must name at least one folder");
  }
  for (const [name, folder] of Object.entries(projects as Record<string, unknown>)) {
    if (!NAME.test(name)) bad(`project name "${name}" must be lowercase letters, digits, - or _`);
    if (typeof folder !== "string" || !isAbsolute(folder)) bad(`project "${name}" needs an absolute folder path`);
  }
  const piCommand = o.piCommand === undefined ? "pi" : o.piCommand;
  if (typeof piCommand !== "string" || !piCommand) bad("piCommand must be a non-empty string");
  return { botToken: o.botToken as string, allowedUserIds: ids as number[], projects: projects as Record<string, string>, piCommand: piCommand as string };
}

/** The config a fresh install writes: one user, one empty workspace, nothing else reachable. */
export function initialConfig(botToken: string, userId: number): BridgeConfig {
  return parseConfig({ botToken, allowedUserIds: [userId], projects: { workspace: DEFAULT_WORKSPACE } });
}

/** Adds (or repoints) a project. The folder must already exist; the chat can never add one. */
export function withProject(cfg: BridgeConfig, name: string, folder: string): BridgeConfig {
  const full = resolve(folder);
  if (!NAME.test(name)) throw new Error(`project name "${name}" must be lowercase letters, digits, - or _`);
  if (!existsSync(full) || !statSync(full).isDirectory()) throw new Error(`${full} is not a folder`);
  return { ...cfg, projects: { ...cfg.projects, [name]: full } };
}

/** Reads the config. Refuses a file other users can read, since it holds the bot token. */
export function loadConfig(path: string = CONFIG_PATH): BridgeConfig {
  if (!existsSync(path)) throw new Error(`${path} not found; run scripts/telegram-setup.sh first`);
  if (statSync(path).mode & 0o077) throw new Error(`${path} is readable by other users; run: chmod 600 ${path}`);
  return parseConfig(JSON.parse(readFileSync(path, "utf8")));
}

/** Writes the config with mode 0600, replacing the old file in one step. */
export function saveConfig(cfg: BridgeConfig, path: string = CONFIG_PATH): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}
