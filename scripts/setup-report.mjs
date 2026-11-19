#!/usr/bin/env node
// The last thing setup.sh prints: DAVE's banner and a report of what is set up on this machine. It only reads; run it any time.
//   node scripts/setup-report.mjs
import {spawnSync} from "node:child_process";
import {existsSync, readFileSync} from "node:fs";
import {homedir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {banner} from "./style.mjs";
import {isReusableMcpServer} from "./integration-reuse.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const agent = process.env.PI_CODING_AGENT_DIR || path.join(homedir(), ".pi/agent");
const color = Boolean(process.stdout.isTTY || process.env.FORCE_COLOR) && !process.env.NO_COLOR;
const paint = (code, text) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
const json = (file) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return {}; } };
const text = (file) => { try { return readFileSync(file, "utf8"); } catch { return ""; } };
const out = (cmd, args) => { const r = spawnSync(cmd, args, {encoding: "utf8", cwd: root}); return r.status === 0 ? r.stdout.trim() : ""; };

const settings = json(path.join(agent, "settings.json")), models = json(path.join(agent, "models.json")), dave = json(path.join(agent, "dave.json"));
const mcp = json(path.join(agent, "mcp.json"));
const consent = json(path.join(agent, "dave-connections.json")), manifest = json(path.join(root, "skills.json"));
const version = out("git", ["describe", "--tags", "--always"]) || json(path.join(root, "package.json")).version || "";
const piVersion = out("pi", ["--version"]).split("\n")[0];
const inPi = out("pi", ["list"]).includes(root);
const providers = Object.values(models.providers ?? {});
const modelCount = providers.reduce((n, p) => n + (p.models?.length ?? 0), 0);
const recommended = manifest.groups?.recommended?.skills ?? [];
const haveSkills = recommended.filter(n => [path.join(homedir(), ".agents/skills"), path.join(agent, "skills")].some(d => existsSync(path.join(d, n, "SKILL.md"))));
const hidden = dave.skills?.hide ?? [];
const connectorReady = existsSync(path.join(root, "mcp/redmine/node_modules/@modelcontextprotocol/sdk"));
const sameAgents = text(path.join(root, "AGENTS.md")) === text(path.join(agent, "AGENTS.md"));
// Reports configuration only — nothing is connected, started or probed.
const redmineRow = (() => {
  const r = dave.redmine ?? {};
  if (r.existingServer) {
    return isReusableMcpServer(mcp.mcpServers, r.existingServer)
      ? ["ok", "Redmine", `${r.existingServer} — existing MCP selected (check /mcp in Pi; live access not verified)`]
      : ["warn", "Redmine", "selected MCP entry missing, disabled, or invalid — rerun ./setup.sh --integrations (not verified live)"];
  }
  if (r.url) return [r.mcpUrl || connectorReady ? "ok" : "warn", "Redmine", `${r.project || "project?"}${r.mcpUrl || connectorReady ? "" : ", connector not installed: ./setup.sh --integrations"}`];
  return ["off", "Redmine", "off (connector not downloaded)"];
})();

// [state, label, detail]: ok = set up, off = left out on purpose, warn = needs a look
const rows = [
  [piVersion ? "ok" : "warn", "pi", piVersion || "not found: open a new terminal, or run: source ~/.bashrc"],
  [inPi ? "ok" : "warn", "DAVE", `${version}${inPi ? ", loads in every project folder" : ", NOT in pi yet: pi install " + root}`],
  [existsSync(path.join(agent, "guard.jsonc")) ? "ok" : "warn", "Safety guard", existsSync(path.join(agent, "guard.jsonc")) ? "default policy in place (a project's own policy replaces it)" : "no policy found"],
  [existsSync(path.join(agent, "AGENTS.md")) ? "ok" : "warn", "Instructions", sameAgents ? "DAVE's AGENTS.md" : existsSync(path.join(agent, "AGENTS.dave.md")) ? "yours kept; DAVE's saved as AGENTS.dave.md" : "yours"],
  [settings.defaultModel ? "ok" : "warn", "Model", settings.defaultModel ? `${settings.defaultProvider}/${settings.defaultModel} (${modelCount} model${modelCount === 1 ? "" : "s"} known)` : "no default yet: run /model in pi"],
  [consent.mayModify ? "ok" : "off", "Model upkeep", consent.mayModify ? "DAVE may tag and check your models (backed up first)" : "off (node scripts/connections.mjs allow)"],
  [haveSkills.length === recommended.length ? "ok" : "off", "Skills", `${haveSkills.length} of ${recommended.length} recommended installed${hidden.length ? `; ${hidden.length} hidden from the model` : ""}`],
  [dave.github?.mcpUrl || dave.github?.repository ? "ok" : "off", "GitHub", dave.github?.mcpUrl || dave.github?.repository ? [dave.github?.mcpUrl ? "read-only lookups" : "", dave.github?.repository ? `update PRs to ${dave.github.repository}` : ""].filter(Boolean).join("; ") : "off (./setup.sh --integrations)"],
  redmineRow,
  [dave.workers?.max > 0 ? "ok" : "off", "Helpers", dave.workers?.max > 0 ? `up to ${dave.workers.max} reviewers or writers, ${dave.workers.minutes} min each` : "off"],
];

const mark = {ok: paint("32", "✓"), off: paint("2", "·"), warn: paint("33", "!")};
const maxDetail = Math.max(...rows.map(([, , d]) => d.length));
const bar = "─".repeat(18 + maxDetail);
process.stdout.write("\n");
banner(readFileSync(path.join(root, "scripts/banner.txt"), "utf8").split("\n").filter(Boolean)).forEach(line => process.stdout.write(`${line}\n`));
process.stdout.write(`  ${paint("2", "Digital Assistant for Various Endeavors")}\n\n`);
process.stdout.write(`  ╭${bar}╮\n`);
for (const [state, label, detail] of rows) {
  process.stdout.write(`  │ ${mark[state]} ${paint("1", label.padEnd(14))}${state === "off" ? paint("2", detail) : detail}${" ".repeat(maxDetail - detail.length)} │\n`);
}
process.stdout.write(`  ╰${bar}╯\n`);
const problems = rows.filter(([s]) => s === "warn").length;
process.stdout.write(`\n  ${problems ? paint("33", `${problems} thing${problems === 1 ? "" : "s"} to look at (marked !).`) : paint("32", "All set.")}  ${paint("2", "· = left out on purpose")}\n`);
process.stdout.write(`\n  ${paint("1", "Start:")}  cd <your project> && pi\n`);
process.stdout.write(`  ${paint("1", "Inside pi:")}  /dave  ·  /guard  ·  /dave skills  ·  /dave models check  ·  /dave version\n\n`);
