#!/usr/bin/env node
// DAVE's modules and what each one lets it do on this machine, read from the files setup writes. setup.sh and
// setup-report.mjs both use it, so a module shows the same state everywhere. It only reads; nothing is connected, started or
// probed.
//   node scripts/abilities.mjs online ID…   one line per module: online, not loaded, or what needs a look
//   node scripts/abilities.mjs state ID…    ok, warn or off for those modules together (setup's progress bar)
import {spawnSync} from "node:child_process";
import {existsSync, readFileSync} from "node:fs";
import {homedir} from "node:os";
import path from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {marked, paint} from "./style.mjs";
import {isReusableMcpServer} from "./integration-reuse.mjs";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const json = (file) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return {}; } };
const text = (file) => { try { return readFileSync(file, "utf8"); } catch { return ""; } };
const run = (cmd, args) => { const r = spawnSync(cmd, args, {encoding: "utf8", cwd: ROOT}); return r.status === 0 ? r.stdout.trim() : ""; };
const onPath = (cmd) => (process.env.PATH ?? "").split(path.delimiter).some(dir => dir && existsSync(path.join(dir, cmd)));

/**
 * @typedef {object} Ability
 * @property {string} id       Short id (setup.sh names modules by it).
 * @property {string} mod      Its module file name, as setup's boot screen shows it (brain.mod).
 * @property {string} name     Its name, as setup's module panel shows it.
 * @property {"ok" | "off" | "warn"} state  ok = on, off = left out on purpose, warn = needs a look.
 * @property {string} gives    What it lets DAVE do.
 * @property {string} detail   What is set up, or what is wrong.
 * @property {string} [enable] How to switch it on, for a power that is off.
 * @property {boolean} [core]  A prerequisite rather than an ability: not counted in "N of 11 online".
 */

/**
 * Read every ability from the files setup writes.
 * @param {{agent?: string, live?: boolean}} [options] `live` also asks pi and git for versions (the closing report does).
 * @returns {Ability[]}
 */
export function readAbilities({agent = process.env.PI_CODING_AGENT_DIR || path.join(homedir(), ".pi/agent"), live = false} = {}) {
  const settings = json(path.join(agent, "settings.json")), models = json(path.join(agent, "models.json"));
  const dave = json(path.join(agent, "dave.json")), mcp = json(path.join(agent, "mcp.json"));
  const consent = json(path.join(agent, "dave-connections.json")), manifest = json(path.join(ROOT, "skills.json"));
  // pi keeps its packages in settings.json, as paths relative to the agent folder.
  const packages = (settings.packages ?? []).filter(p => typeof p === "string").map(p => path.resolve(agent, p));
  const inPi = packages.includes(ROOT);
  const factory = packages.find(p => existsSync(path.join(p, "bin/dave-factory-build.mjs")));
  const version = live ? run("git", ["describe", "--tags", "--always"]) || json(path.join(ROOT, "package.json")).version || "" : json(path.join(ROOT, "package.json")).version || "";
  const piVersion = live ? run("pi", ["--version"]).split("\n")[0] : "";
  const modelCount = Object.values(models.providers ?? {}).reduce((n, p) => n + (p.models?.length ?? 0), 0);
  const recommended = manifest.groups?.recommended?.skills ?? [];
  const haveSkills = recommended.filter(n => [path.join(homedir(), ".agents/skills"), path.join(agent, "skills")].some(d => existsSync(path.join(d, n, "SKILL.md"))));
  const hidden = dave.skills?.hide ?? [];
  const guard = existsSync(path.join(agent, "guard.jsonc"));
  const sameAgents = text(path.join(ROOT, "AGENTS.md")) === text(path.join(agent, "AGENTS.md"));
  const github = dave.github ?? {};
  const workers = dave.workers ?? {};
  const mdave = onPath("mdave");

  /** Redmine: configuration only, never probed. */
  const redmine = (() => {
    const r = dave.redmine ?? {};
    const connector = existsSync(path.join(ROOT, "mcp/redmine/node_modules/@modelcontextprotocol/sdk"));
    if (r.existingServer) {
      return isReusableMcpServer(mcp.mcpServers, r.existingServer)
        ? {state: "ok", detail: `${r.existingServer}, an existing MCP (check /mcp in pi; live access not verified)`}
        : {state: "warn", detail: "the selected MCP entry is missing, disabled or invalid: ./setup.sh --integrations"};
    }
    if (r.url) return r.mcpUrl || connector ? {state: "ok", detail: `project ${r.project || "?"}`} : {state: "warn", detail: `project ${r.project || "?"}, connector not installed: ./setup.sh --integrations`};
    return {state: "off", detail: "off (connector not downloaded)"};
  })();

  /** @type {Ability[]} In the order setup loads them. */
  const all = [
    {id: "runtime", mod: "runtime.mod", name: "NODE RUNTIME", core: true, state: "ok", gives: "runs pi and every tool DAVE uses",
      detail: `Node.js ${process.version}`},
    {id: "pi", mod: "kernel.mod", name: "PI KERNEL", core: true, state: piVersion || (!live && onPath("pi")) ? "ok" : "warn", gives: "the coding agent DAVE runs inside",
      detail: piVersion ? `pi ${piVersion}` : !live && onPath("pi") ? "pi" : "not found: open a new terminal, or run: source ~/.bashrc"},
    {id: "web", mod: "webeyes.mod", name: "WEB EYES", state: existsSync(path.join(homedir(), ".local/bin/uvx")) || onPath("uvx") ? "ok" : "warn", gives: "reads the web pages you point it at",
      detail: "fetch server through uvx", enable: "./setup.sh (installs uv)"},
    {id: "core", mod: "core.mod", name: "THE CORE", state: inPi ? "ok" : "warn", gives: "task board, plans and evidence in every project folder",
      detail: inPi ? `DAVE ${version}` : `not in pi yet: pi install ${ROOT}`},
    {id: "guard", mod: "guard.mod", name: "THE GUARD", state: guard ? "ok" : "warn", gives: "asks before risky commands, keeps secrets from the model",
      detail: guard ? `default policy; ${sameAgents ? "DAVE's AGENTS.md" : existsSync(path.join(agent, "AGENTS.dave.md")) ? "your AGENTS.md (DAVE's beside it)" : "your AGENTS.md"}` : "no policy found"},
    {id: "brain", mod: "brain.mod", name: "THE BRAIN", state: settings.defaultModel ? "ok" : "warn", gives: "thinks, plans and writes code",
      detail: settings.defaultModel ? `${settings.defaultProvider}/${settings.defaultModel} (${modelCount} model${modelCount === 1 ? "" : "s"} known)` : "no default model yet: run /model in pi"},
    {id: "upkeep", mod: "repair.mod", name: "SELF-REPAIR", state: consent.mayModify ? "ok" : "off", gives: "keeps the model list accurate, picks a model per job",
      detail: consent.mayModify ? "may tag and check your models (backed up first)" : "off", enable: "node scripts/connections.mjs allow"},
    {id: "skills", mod: "skills.mod", name: "SKILL LIBRARY", state: recommended.length && haveSkills.length === recommended.length ? "ok" : "off", gives: "opens a manual only when a task needs one",
      detail: `${haveSkills.length} of ${recommended.length} recommended${hidden.length ? `; ${hidden.length} hidden from the model` : ""}`, enable: "node scripts/skills.mjs install"},
    {id: "github", mod: "github.mod", name: "GITHUB LINK", state: github.mcpUrl || github.repository ? "ok" : "off", gives: "looks up issues, repos and Actions; drafts PRs to its own copy",
      detail: [github.mcpUrl ? "read-only lookups" : "", github.repository ? `PRs to ${github.repository}` : ""].filter(Boolean).join("; ") || "off", enable: "./setup.sh --integrations"},
    {id: "redmine", mod: "redmine.mod", name: "REDMINE LINK", state: redmine.state, gives: "reads the issues of your Redmine project", detail: redmine.detail, enable: "./setup.sh --integrations"},
    {id: "crew", mod: "crew.mod", name: "THE CREW", state: workers.max > 0 ? "ok" : "off", gives: "runs reviewers and writers alongside itself",
      detail: workers.max > 0 ? `up to ${workers.max}, ${workers.minutes} min each` : "off", enable: "./setup.sh --integrations"},
    {id: "factory", mod: "factory.mod", name: "THE FACTORY", state: factory ? "ok" : "off", gives: "Dependabot review and merge, tool-builder projects, an 8-bit view",
      detail: factory ? `from ${factory.replace(homedir(), "~")}; in pi: /factory` : "off", enable: "./setup.sh --factory"},
    {id: "control", mod: "control.mod", name: "MISSION CONTROL", state: mdave ? "ok" : "off", gives: "one dashboard and phone workspace for every agent session",
      detail: mdave ? `${(live && run("mdave", ["--version"])) || "mdave on PATH"}; dashboard: mdave` : "off", enable: "./setup.sh --manager"},
  ];
  return all;
}

/** The status tag the boot screen shows for a state. */
export const TAG = {ok: () => paint("1;32", "[  OK  ]"), warn: () => paint("1;33", "[ WARN ]"), off: () => paint("2", "[ OFF  ]")};

/**
 * What a module now lets DAVE do, or what it would have and how to load it later.
 * @param {Ability} a
 * @returns {[string, string]} the mark (◆ or ◇) and the text after it
 */
export function online(a) {
  if (a.state === "ok") return [paint("1;96", "◆"), `${paint("1;96", `${a.name} ONLINE`)}  ${paint("2", a.detail)}`];
  if (a.state === "warn") return [paint("1;33", "◆"), `${paint("1;33", `${a.name} NEEDS A LOOK`)}  ${a.detail}`];
  return [paint("2", "◇"), paint("2", `${a.name} not loaded ${"·"} later: ${a.enable ?? "./setup.sh"}`)];
}

/** The state of several modules together: ok if any is on, else warn if any needs a look, else off. */
export const combined = (list) => (list.some(a => a.state === "ok") ? "ok" : list.some(a => a.state === "warn") ? "warn" : "off");

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [command, ...ids] = process.argv.slice(2);
  // pi is asked for its version only when its own line is wanted (it takes a moment).
  const picked = readAbilities({live: ids.includes("pi")}).filter(a => ids.includes(a.id));
  if (command === "online") picked.forEach(a => marked(...online(a)));
  else if (command === "state") process.stdout.write(`${combined(picked)}\n`);
  else { process.stderr.write("usage: abilities.mjs online ID… | state ID…\n"); process.exit(1); }
}
