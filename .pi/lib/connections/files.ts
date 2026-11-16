import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { ModelsFile, Plan, Settings } from "./plan.ts";

export const agentDir = (): string => process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");

/**
 * What the user allowed. `asked` is false until setup (or /dave models allow) has put the question.
 * `managed` lists the providers DAVE created and may edit; `endpoint` is the one setup always writes.
 */
export interface Consent { asked: boolean; mayModify: boolean; managed: string[] }
const CONSENT = "dave-connections.json";
const DEFAULT: Consent = { asked: false, mayModify: false, managed: ["endpoint"] };

export function readConsent(dir: string = agentDir()): Consent {
  try {
    const raw = JSON.parse(readFileSync(join(dir, CONSENT), "utf8")) as Partial<Consent>;
    return { asked: raw.asked === true, mayModify: raw.mayModify === true, managed: Array.isArray(raw.managed) ? raw.managed.filter((m): m is string => typeof m === "string") : DEFAULT.managed };
  } catch { return { ...DEFAULT, managed: [...DEFAULT.managed] }; }
}

export function writeConsent(consent: Consent, dir: string = agentDir()): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, CONSENT), JSON.stringify(consent, null, 2) + "\n", { mode: 0o600 });
}

/** Records a provider DAVE created, so a later update may edit it. Does not change the user's answer. */
export function markManaged(id: string, dir: string = agentDir()): void {
  const c = readConsent(dir);
  if (!c.managed.includes(id)) writeConsent({ ...c, managed: [...c.managed, id] }, dir);
}

function readJson<T>(file: string, empty: T): T {
  try { return JSON.parse(readFileSync(file, "utf8")) as T; } catch { return empty; }
}

export function loadModels(dir: string = agentDir()): ModelsFile {
  const raw = readJson<Partial<ModelsFile>>(join(dir, "models.json"), {});
  return { ...raw, providers: raw.providers ?? {} };
}
export const loadSettings = (dir: string = agentDir()): Settings => readJson<Settings>(join(dir, "settings.json"), {});

/** Keeps the newest five backups of a file. */
function trimBackups(file: string): void {
  const prefix = `${basename(file)}.dave-backup-`;
  const old = readdirSync(dirname(file)).filter((n) => n.startsWith(prefix)).sort();
  for (const n of old.slice(0, Math.max(0, old.length - 5))) rmSync(join(dirname(file), n), { force: true });
}

/** Copies the file to `<file>.dave-backup-<time>`, then replaces it in one step, keeping its permissions. Returns the backup's path. */
function writeWithBackup(file: string, value: unknown): string | undefined {
  const had = existsSync(file);
  const mode = had ? statSync(file).mode & 0o777 : 0o600;
  const original = had ? readFileSync(file, "utf8") : "";
  let backup: string | undefined;
  if (had) { backup = `${file}.dave-backup-${new Date().toISOString().replace(/[:.]/g, "-")}`; copyFileSync(file, backup); chmodSync(backup, 0o600); }
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + (original === "" || original.endsWith("\n") ? "\n" : ""), { mode });
  chmodSync(tmp, mode);
  renameSync(tmp, file);
  if (had) trimBackups(file);
  return backup;
}

/** Writes the parts of a plan that changed. Returns the backups made. Settings are written only when `allowSettings`. */
export function applyPlan(plan: Plan, allowSettings: boolean, dir: string = agentDir()): string[] {
  const backups: string[] = [];
  mkdirSync(dir, { recursive: true });
  if (plan.modelsChanged) { const b = writeWithBackup(join(dir, "models.json"), plan.models); if (b) backups.push(b); }
  if (plan.settingsChanged && allowSettings) { const b = writeWithBackup(join(dir, "settings.json"), plan.settings); if (b) backups.push(b); }
  return backups;
}
