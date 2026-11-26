#!/usr/bin/env node
// What each setup module has set on this machine, next to what it would be by default: the CONFIG table setup.sh shows in a
// module's panel before it moves on. It only reads (pi and mdave are asked for versions and hook status, nothing else).
//   node scripts/module-config.mjs ID…       the table for those modules (ids as in abilities.mjs)
//   node scripts/module-config.mjs check FILE  is FILE still valid JSON (or JSONC, for .jsonc)? Exit 1 with the reason if not.
import {spawnSync} from "node:child_process";
import {existsSync, readFileSync, realpathSync} from "node:fs";
import {homedir} from "node:os";
import path from "node:path";
import {pathToFileURL} from "node:url";
import {ROOT} from "./abilities.mjs";
import {Box, fail, paint, visible, wrap} from "./style.mjs";

const AGENT = process.env.PI_CODING_AGENT_DIR || path.join(homedir(), ".pi/agent");
const tilde = (p) => (p ? p.replace(homedir(), "~") : p);
const json = (file) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return {}; } };
const text = (file) => { try { return readFileSync(file, "utf8"); } catch { return ""; } };
const run = (cmd, args, env = {}) => { const r = spawnSync(cmd, args, {encoding: "utf8", env: {...process.env, ...env}}); return r.status === 0 ? r.stdout.trim() : ""; };
const which = (cmd) => (process.env.PATH ?? "").split(path.delimiter).map(d => path.join(d, cmd)).find(p => d(p));
const d = (p) => { try { return existsSync(p); } catch { return false; } };

/**
 * @typedef {object} Setting
 * @property {string} name     What it is.
 * @property {string} now      What it is set to on this machine.
 * @property {string} def      What setup would set, or "" when there is no default to compare with.
 */

/** Guard policy values, read with the guard's own JSONC parser. */
async function policy(file) {
  const {parseJsonc} = await import(pathToFileURL(path.join(ROOT, ".pi/lib/guard-config.ts")).href);
  try { return /** @type {Record<string, unknown>} */ (parseJsonc(text(file))); } catch { return null; }
}

/** @type {Record<string, () => Promise<Setting[]>>} One table per module id. */
const TABLES = {
  async runtime() {
    const node = which("node");
    return [
      {name: "Version", now: process.version, def: "22.19 or newer"},
      {name: "Location", now: tilde(node ? realpathSync(node) : "?"), def: "yours, or pi's own"},
    ];
  },
  async pi() {
    const profile = (process.env.SHELL ?? "").endsWith("/zsh") ? path.join(process.env.ZDOTDIR || homedir(), ".zshrc") : path.join(homedir(), ".bashrc");
    const line = 'export PATH="$HOME/.pi/agent/bin:$HOME/.local/bin:$PATH"';
    return [
      {name: "Version", now: run("pi", ["--version"]).split("\n")[0] || "not found", def: "newest from pi.dev"},
      {name: "Location", now: tilde(which("pi") ?? "not found"), def: "~/.pi/agent/bin/pi"},
      {name: "PATH line", now: text(profile).split("\n").includes(line) ? `in ${tilde(profile)}` : "not added", def: `in ${tilde(profile)}`},
    ];
  },
  async web() {
    const uvx = which("uvx");
    return [
      {name: "uv", now: run("uv", ["--version"]).split(" ")[1] || "not found", def: "newest from astral.sh"},
      {name: "uvx", now: tilde(uvx ?? "not found"), def: "next to pi"},
      {name: "Fetch server", now: "mcp-server-fetch, via uvx", def: "mcp-server-fetch"},
    ];
  },
  async core() {
    const settings = json(path.join(AGENT, "settings.json"));
    const packages = (settings.packages ?? []).filter(p => typeof p === "string").map(p => path.resolve(AGENT, p));
    return [
      {name: "Loaded from", now: packages.includes(ROOT) ? tilde(ROOT) : "not in pi", def: tilde(ROOT)},
      {name: "Version", now: run("git", ["-C", ROOT, "describe", "--tags", "--always"]) || json(path.join(ROOT, "package.json")).version, def: "the newest release"},
      {name: "pi packages", now: packages.map(p => path.basename(p)).join(", ") || "none", def: path.basename(ROOT)},
      {name: "Saved in", now: tilde(path.join(AGENT, "settings.json")), def: ""},
    ];
  },
  async guard() {
    const file = path.join(AGENT, "guard.jsonc");
    const template = text(path.join(ROOT, "templates/guard.jsonc")).replace("./dave/.pi/guard.schema.json", `${ROOT}/.pi/guard.schema.json`);
    const mine = await policy(file), theirs = await policy(path.join(ROOT, "templates/guard.jsonc"));
    const judge = json(path.join(AGENT, "guard-judge.json"));
    const agents = text(path.join(AGENT, "AGENTS.md"));
    return [
      {name: "Policy", now: !d(file) ? "none" : text(file) === template ? "DAVE's default" : mine ? "yours (edited)" : "yours, but it doesn't parse", def: "DAVE's default"},
      {name: "Dial", now: String(mine?.dial ?? "?"), def: String(theirs?.dial ?? "?")},
      {name: "No rule matches", now: String(mine?.otherCommands ?? "ask"), def: String(theirs?.otherCommands ?? "ask")},
      {name: "Judge", now: judge.model ? `${judge.model} at ${judge.url}` : "off", def: "off"},
      {name: "AGENTS.md", now: !agents ? "none" : agents === text(path.join(ROOT, "AGENTS.md")) ? "DAVE's" : d(path.join(AGENT, "AGENTS.dave.md")) ? "yours (DAVE's beside it)" : "yours", def: "DAVE's"},
      {name: "Saved in", now: tilde(file), def: ""},
    ];
  },
  async brain() {
    const models = json(path.join(AGENT, "models.json")), settings = json(path.join(AGENT, "settings.json"));
    const ours = models.providers?.endpoint;
    const others = Object.keys(models.providers ?? {}).filter(id => id !== "endpoint");
    const want = json(path.join(ROOT, ".pi/settings.json"));
    return [
      {name: "Endpoint", now: ours?.baseUrl ?? "not set", def: "localhost:11434"},
      {name: "API key", now: ours?.apiKey && ours.apiKey !== "ollama" ? "saved (hidden)" : ours ? "none (local)" : "not set", def: "none (local)"},
      {name: "Default model", now: settings.defaultModel ? `${settings.defaultProvider === "endpoint" ? "" : `${settings.defaultProvider}/`}${settings.defaultModel}` : "not set", def: want.defaultModel || "the first that chats"},
      {name: "Models", now: `${ours?.models?.length ?? 0} on the endpoint${others.length ? `; other providers: ${others.join(", ")}` : ""}`, def: ""},
      {name: "Saved in", now: tilde(path.join(AGENT, "models.json")), def: ""},
    ];
  },
  async upkeep() {
    const consent = json(path.join(AGENT, "dave-connections.json"));
    return [
      {name: "May edit models", now: !consent.asked ? "not set (off)" : consent.mayModify ? "allowed, with backups" : "not allowed", def: "not allowed"},
      {name: "Providers kept", now: (consent.managed ?? []).join(", ") || "none", def: "DAVE's own"},
      {name: "Saved in", now: tilde(path.join(AGENT, "dave-connections.json")), def: ""},
    ];
  },
  async skills() {
    const manifest = json(path.join(ROOT, "skills.json")), dave = json(path.join(AGENT, "dave.json"));
    const wanted = manifest.groups?.recommended?.skills ?? [];
    const have = wanted.filter(n => [path.join(homedir(), ".agents/skills"), path.join(AGENT, "skills")].some(dir => d(path.join(dir, n, "SKILL.md"))));
    const declined = dave.setup?.skills === "declined" && have.length < wanted.length;
    return [
      {name: "Recommended", now: `${have.length} of ${wanted.length} installed${declined ? " (you said no)" : ""}`, def: `all ${wanted.length}, with a yes`},
      {name: "Hidden", now: String((dave.skills?.hide ?? []).length || "none"), def: "none"},
      {name: "Folder", now: "~/.agents/skills", def: "~/.agents/skills"},
    ];
  },
  async github() {
    const g = json(path.join(AGENT, "dave.json")).github ?? {};
    return [
      {name: "GitHub lookups", now: g.mcpUrl ? `on (${g.mcpUrl.replace(/^https:\/\//, "")})` : "off", def: "off"},
      {name: "PR repository", now: g.repository || "none", def: "none"},
      ...(g.repository ? [{name: "PR branch", now: g.base || "main", def: "main"}] : []),
    ];
  },
  async redmine() {
    const r = json(path.join(AGENT, "dave.json")).redmine ?? {};
    const now = r.existingServer ? `reuse MCP ${r.existingServer}${r.project ? `, project ${r.project}` : ""}` : r.url ? `${r.url}, project ${r.project}${r.mcpUrl ? ` via ${r.mcpUrl}` : ""}` : "off";
    return [{name: "Redmine", now, def: "off"}];
  },
  async crew() {
    const w = json(path.join(AGENT, "dave.json")).workers;
    return [
      {name: "Helpers", now: w ? `${w.max} × ${w.minutes} min` : "not set", def: "2 × 15 min"},
      {name: "Saved in", now: tilde(path.join(AGENT, "dave.json")), def: ""},
    ];
  },
  async factory() {
    const settings = json(path.join(AGENT, "settings.json"));
    const where = (settings.packages ?? []).filter(p => typeof p === "string").map(p => path.resolve(AGENT, p)).find(p => d(path.join(p, "bin/dave-factory-build.mjs")));
    return [
      {name: "DAVE Factory", now: where ? `loaded from ${tilde(where)}` : "off", def: "off"},
      {name: "Source", now: process.env.DAVE_FACTORY_DIR ? tilde(process.env.DAVE_FACTORY_DIR) : process.env.DAVE_FACTORY_URL || "git@github.com:thesawdawg/dave-factory", def: "git@github.com:thesawdawg/dave-factory"},
      ...(d(path.join(homedir(), ".dave-factory/config.json")) ? [{name: "Saved in", now: "~/.dave-factory/config.json", def: ""}] : []),
    ];
  },
  async control() {
    const version = run("mdave", ["--version"]);
    if (!version) return [{name: "Mission control", now: "off", def: "off"}, {name: "Source", now: process.env.MDAVE_DIR ? tilde(process.env.MDAVE_DIR) : "PyPI 1.0+, else git@github.com:thesawdawg/manager-dave", def: ""}];
    // mdave hooks status: one row per agent, "<agent>  <state>  <file>  <last event>".
    const rows = run("mdave", ["hooks", "status"], {COLUMNS: "200"}).split("\n").slice(1)
      .map(l => l.trim().split(/\s{2,}/)).filter(c => c.length >= 2);
    const by = (state) => rows.filter(c => c[1] === state).map(c => c[0]);
    const hooks = [["on", by("installed")], ["partly", by("partial")], ["stale", by("stale")], ["off", by("absent")]]
      .filter(([, names]) => names.length).map(([s, names]) => `${s}: ${names.join(", ")}`).join("; ");
    return [
      {name: "Mission control", now: version, def: "off"},
      {name: "Hooks", now: hooks || "unknown", def: "on, if you say yes"},
    ];
  },
};

/**
 * The CONFIG table for some modules, as panel rows: SETTING, NOW (highlighted where it differs from the default), DEFAULT.
 * @param {Setting[]} settings
 * @returns {string[]}
 */
export function table(settings) {
  const box = new Box();
  const A = 15, C = Math.min(19, Math.floor(box.width / 3)), B = box.width - A - C - 2;
  // The divider names the file the settings are kept in, and the columns; "Saved in" rows are folded into it.
  const file = settings.find(s => s.name === "Saved in")?.now;
  const out = [box.rule(`CONFIG${file ? ` · ${file}` : ""}`, paint("2", "now · default"))];
  for (const s of settings.filter(x => x.name !== "Saved in")) {
    const differs = s.def && s.now !== s.def;
    // A row with no default (such as "Saved in") lets its value run on into the DEFAULT column.
    const left = wrap(s.name, A), mid = wrap(s.now, s.def ? B : B + 1 + C), right = wrap(s.def, C);
    for (let i = 0; i < Math.max(left.length, mid.length, right.length); i++) {
      const m = mid[i] ?? "";
      out.push(box.row(`${(left[i] ?? "").padEnd(A)} ${differs ? paint("1;96", m) : m}${" ".repeat(Math.max(0, B - visible(m)))} ${paint("2", right[i] ?? "")}`));
    }
  }
  return out;
}

/** Exits 1, saying why, when FILE no longer parses. */
async function check(file) {
  const raw = text(file);
  try {
    if (file.endsWith(".jsonc")) { if ((await policy(file)) === null) throw new Error("it doesn't parse as JSONC"); }
    else JSON.parse(raw);
  } catch (error) { fail(`${tilde(file)} isn't valid any more: ${error.message}`); process.exit(1); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [first, ...rest] = process.argv.slice(2);
  if (first === "check") await check(rest[0]);
  else {
    const settings = (await Promise.all([first, ...rest].filter(Boolean).map(id => TABLES[id]?.() ?? []))).flat();
    // A row shared by several modules (links.mod's "Saved in") is shown once.
    const seen = new Set();
    const unique = settings.filter(s => !seen.has(`${s.name}|${s.now}`) && seen.add(`${s.name}|${s.now}`));
    process.stdout.write(`${(unique.length ? table(unique) : [new Box().rule()]).join("\n")}\n`);
  }
}
