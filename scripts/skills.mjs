#!/usr/bin/env node
// Install the general skills DAVE recommends from one place, thesawdawg/agent-skills, instead of keeping copies here
// (copies drift). The list is skills.json. Nothing is installed without a yes; hiding a skill from the model is separate: /dave skills.
//
//   node scripts/skills.mjs check                  which skills in skills.json are installed
//   node scripts/skills.mjs install [GROUP ...]    install the missing ones (default group: recommended), after asking
//   node scripts/skills.mjs setup                  setup.sh's step: asks once about the recommended group
// Env DAVE_INSTALL_SKILLS=yes|no answers the question without a terminal. -y/--yes skips the question for install.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(path.join(root, "skills.json"), "utf8"));
const agent = process.env.PI_CODING_AGENT_DIR || path.join(homedir(), ".pi/agent");
const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
const say = (text) => process.stdout.write(`${text}\n`);
const YES = ["yes", "y", "1", "true"];

/** Where an installed skill can live: the shared Agent Skills folder or pi's own. */
const installed = (name) => [path.join(homedir(), ".agents/skills"), path.join(agent, "skills")].some(dir => existsSync(path.join(dir, name, "SKILL.md")));
const missing = (group) => manifest.groups[group].skills.filter(name => !installed(name));

async function confirm(question) {
  const rl = createInterface({input: process.stdin, output: process.stdout});
  try { return !/^n/i.test((await rl.question(`${question} [Y/n] `)).trim()); } finally { rl.close(); }
}

/** Runs the skills installer for the missing skills of the groups; returns false when it failed. */
function install(groups) {
  const names = [...new Set(groups.flatMap(missing))];
  if (!names.length) { say("  Nothing to install: those skills are already there."); return true; }
  const args = ["--yes", manifest.installer, "add", manifest.source, "-g", "--skill", ...names, "--copy"];
  say(`  Running: npx ${args.join(" ")}`);
  const result = spawnSync("npx", args, {stdio: "inherit"});
  if (result.status !== 0) { say(`  The installer did not finish. Run it yourself: npx ${args.join(" ")}`); return false; }
  return true;
}

function check() {
  for (const [group, {why, skills}] of Object.entries(manifest.groups)) {
    const absent = skills.filter(name => !installed(name));
    say(`${group}: ${skills.length - absent.length} of ${skills.length} installed (${why})${absent.length ? `\n  missing: ${absent.join(", ")}` : ""}`);
  }
}

async function run(groups, {assumeYes}) {
  for (const group of groups) if (!manifest.groups[group]) { say(`Unknown group "${group}". Groups: ${Object.keys(manifest.groups).join(", ")}`); process.exit(1); }
  const names = [...new Set(groups.flatMap(missing))];
  if (!names.length) return say("  Skills: everything you asked for is already installed.");
  say(`  DAVE keeps its general skills in ${manifest.source} (one copy, so they cannot drift). Missing here: ${names.join(", ")}.`);
  say("  Installing them adds folders to ~/.agents/skills (shared with other agents); nothing existing is changed.");
  if (!assumeYes && !(await confirm("Install them now?"))) return say(`  Skipped. Later: node scripts/skills.mjs install ${groups.join(" ")}`);
  if (!install(groups)) process.exitCode = 1;
}

const [command = "check", ...rest] = process.argv.slice(2);
const flags = rest.filter(word => word.startsWith("-"));
const groups = rest.filter(word => !word.startsWith("-"));
if (command === "check") check();
else if (command === "install") await run(groups.length ? groups : ["recommended"], {assumeYes: flags.includes("-y") || flags.includes("--yes")});
else if (command === "setup") {
  const env = (process.env.DAVE_INSTALL_SKILLS ?? "").toLowerCase();
  if (!missing("recommended").length) say("  Skills: the recommended set is installed.");
  else if (!env && !interactive) say("  Skills: not installed (no terminal to ask). Later: node scripts/skills.mjs install");
  else if (env && !YES.includes(env)) say("  Skills: skipped (DAVE_INSTALL_SKILLS). Later: node scripts/skills.mjs install");
  else await run(["recommended"], {assumeYes: YES.includes(env)});
} else { process.stderr.write("usage: skills.mjs check | install [GROUP ...] [--yes] | setup\n"); process.exit(1); }
