#!/usr/bin/env node
// DAVE's general skills live in one place, thesawdawg/agent-skills, and are installed as plain folders (never symlinks) into
// the shared Agent Skills folder, ~/.agents/skills, which pi and other agents read. DAVE decides what the model is told about
// with /dave skills hide, so a skill can be installed and still stay out of the prompt. skills.json lists them. Nothing is
// installed or removed without a yes.
//
//   node scripts/skills.mjs check                  what is installed where, and what would clash (reads only)
//   node scripts/skills.mjs install [GROUP ...]    install the missing ones (default group: recommended) and tidy clashes
//   node scripts/skills.mjs update                 replace the installed ones with the newest copies
//   node scripts/skills.mjs setup                  setup.sh's step: asks once, and remembers a no (in dave.json, "setup")
// Env: DAVE_INSTALL_SKILLS=yes|no and DAVE_CONSOLIDATE_SKILLS=yes|no answer without a terminal. DAVE_SKILLS_SOURCE overrides the git URL.
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync} from "node:fs";
import {homedir, tmpdir} from "node:os";
import path from "node:path";
import {createInterface} from "node:readline/promises";
import {fileURLToPath} from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(path.join(root, "skills.json"), "utf8"));
const bundled = (JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).pi.skills ?? []).map(p => path.basename(p));
const agent = process.env.PI_CODING_AGENT_DIR || path.join(homedir(), ".pi/agent");
const PI_DIR = path.join(agent, "skills");
const SHARED_DIR = path.join(homedir(), ".agents/skills");
const source = process.env.DAVE_SKILLS_SOURCE || `https://github.com/${manifest.source}`;
const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
import {answered, note, ok, prompt, say, warn} from "./style.mjs";
const YES = ["yes", "y", "1", "true"];
const tilde = (p) => p.replace(homedir(), "~");

/** "none", "dir", "link" or "file" for a path, without following links. */
function kind(p) {
  try { const s = lstatSync(p); return s.isSymbolicLink() ? "link" : s.isDirectory() ? "dir" : "file"; } catch { return "none"; }
}

/** One hash for a folder's files, so two copies can be called the same or different. */
function digest(dir) {
  const hash = createHash("sha256");
  const walk = (d) => readdirSync(d, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name)).forEach(e => {
    if (e.name === ".git") return;
    const full = path.join(d, e.name);
    if (e.isDirectory()) { hash.update(`d:${path.relative(dir, full)}\n`); walk(full); } else { hash.update(`f:${path.relative(dir, full)}\n`); hash.update(readFileSync(full)); }
  });
  walk(dir);
  return hash.digest("hex");
}

/** True when the path is a link whose target is gone. */
const broken = (p) => { try { realpathSync(p); return false; } catch { return true; } };

/** Everything the precheck learns about the skills DAVE cares about. Reads only. */
function inspect(groups) {
  const wanted = new Set(groups.flatMap(g => manifest.groups[g].skills));
  const known = new Set([...Object.values(manifest.groups).flatMap(g => g.skills), ...bundled]);
  const plan = {install: [], same: [], conflicts: [], bundledDuplicates: [], ok: []};
  for (const name of known) {
    const mine = path.join(PI_DIR, name), shared = path.join(SHARED_DIR, name);
    const m = kind(mine), s = kind(shared);
    if (bundled.includes(name)) { // DAVE ships this one itself; another copy only clashes (it is preferred in the prompt, but /skill:name would load the other)
      for (const [k, p] of [[m, mine], [s, shared]]) if (k !== "none") plan.bundledDuplicates.push({name, path: p, kind: k});
      continue;
    }
    if (m === "none" && s === "none") { if (wanted.has(name)) plan.install.push(name); continue; }
    if ((m === "link" && broken(mine)) || (s === "link" && broken(shared))) { plan.conflicts.push({name}); continue; }
    if (m === "dir" && s === "dir") (digest(mine) === digest(shared) ? plan.same : plan.conflicts).push({name}); // pi would see it twice
    else plan.ok.push(name);
  }
  return plan;
}

function report(plan) {
  if (plan.ok.length) say(`  Already installed: ${plan.ok.join(", ")}`);
  if (plan.install.length) say(`  Missing, would be installed in ~/.agents/skills: ${plan.install.join(", ")}`);
  if (plan.same.length) say(`  Identical copy in ~/.pi/agent/skills too (the extra one would be removed): ${plan.same.map(m => m.name).join(", ")}`);
  if (plan.conflicts.length) say(`  Two different copies, or a broken link (left alone, decide by hand): ${plan.conflicts.map(m => m.name).join(", ")}`);
  if (plan.bundledDuplicates.length) say(`  DAVE bundles its own copy of these; the extra one would be removed: ${plan.bundledDuplicates.map(d => tilde(d.path)).join(", ")}`);
}

async function confirm(question) {
  const rl = createInterface({input: process.stdin, output: process.stdout});
  try { const yes = !/^n/i.test((await rl.question(prompt(`  ${question} [Y/n]: `))).trim()); answered(yes ? "yes" : "no"); return yes; } finally { rl.close(); }
}
async function confirmNo(question) {
  const rl = createInterface({input: process.stdin, output: process.stdout});
  try { const yes = /^y/i.test((await rl.question(prompt(`  ${question} [y/N]: `))).trim()); answered(yes ? "yes" : "no"); return yes; } finally { rl.close(); }
}
/** An answer from the env var when there is one, else from the terminal, else the default. */
async function decide(envName, question, {defaultYes}) {
  const env = (process.env[envName] ?? "").toLowerCase();
  if (env) return YES.includes(env);
  if (!interactive) return false;
  return defaultYes ? confirm(question) : confirmNo(question);
}

/** A fresh shallow copy of the source repo; the caller removes it. */
function fetchSource() {
  const dir = mkdtempSync(path.join(tmpdir(), "dave-skills-"));
  // git's own output stays out of setup's panels; its last lines are shown only when the clone fails.
  const result = spawnSync("git", ["clone", "--depth", "1", "--quiet", source, dir], {encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: {...process.env, GIT_TERMINAL_PROMPT: "0"}});
  if (result.status !== 0) { `${result.stdout ?? ""}${result.stderr ?? ""}`.trim().split("\n").slice(-4).filter(Boolean).forEach(l => note(l)); rmSync(dir, {recursive: true, force: true}); return ""; }
  return dir;
}

/** Puts a real folder (links followed, no .git) at `to`, replacing what was there. */
function place(from, to) {
  const temp = `${to}.dave-new`;
  rmSync(temp, {recursive: true, force: true});
  cpSync(from, temp, {recursive: true, dereference: true, filter: (f) => path.basename(f) !== ".git"});
  rmSync(to, {recursive: true, force: true});
  renameSync(temp, to);
}

/** Remembers the answer to setup's install question, so a re-run doesn't ask again after a no. A dave.json that doesn't parse is left alone. */
function remember(choice) {
  const file = path.join(agent, "dave.json");
  let config = {};
  if (existsSync(file)) { try { config = JSON.parse(readFileSync(file, "utf8")); } catch { return; } }
  config.setup = {...config.setup, skills: choice};
  mkdirSync(agent, {recursive: true});
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, {mode: 0o600});
}
const declined = () => { try { return JSON.parse(readFileSync(path.join(agent, "dave.json"), "utf8")).setup?.skills === "declined"; } catch { return false; } };

async function run(groups, {assumeYes = false} = {}) {
  for (const g of groups) if (!manifest.groups[g]) { say(`Unknown group "${g}". Groups: ${Object.keys(manifest.groups).join(", ")}`); process.exit(1); }
  const plan = inspect(groups);
  say("  Checking the skill folders pi reads (~/.agents/skills and ~/.pi/agent/skills):");
  report(plan);

  const yes = plan.install.length && (assumeYes || await decide("DAVE_INSTALL_SKILLS", `Install ${plan.install.length} skills into ~/.agents/skills?`, {defaultYes: true}));
  if (plan.install.length && interactive && !process.env.DAVE_INSTALL_SKILLS) remember(yes ? "installed" : "declined");
  if (yes) {
    const dir = fetchSource();
    if (!dir) { say(`  Couldn't download ${source}. Check the network, then: node scripts/skills.mjs install ${groups.join(" ")}`); process.exitCode = 1; }
    else {
      mkdirSync(SHARED_DIR, {recursive: true});
      for (const name of plan.install) {
        if (!existsSync(path.join(dir, name, "SKILL.md"))) { warn(`${name} is not in ${source}; skipped.`); continue; }
        place(path.join(dir, name), path.join(SHARED_DIR, name));
        ok(`installed ${name}`);
      }
      rmSync(dir, {recursive: true, force: true});
    }
  } else if (plan.install.length) say(`  Skipped. Later: node scripts/skills.mjs install ${groups.join(" ")}`);

  const tidy = plan.same.length + plan.bundledDuplicates.length;
  if (tidy && await decide("DAVE_CONSOLIDATE_SKILLS", "Remove the extra copies listed above? (A copy of DAVE's own skill in ~/.agents/skills would also disappear for other agents.)", {defaultYes: false})) {
    for (const s of plan.same) { rmSync(path.join(PI_DIR, s.name), {recursive: true, force: true}); ok(`removed the extra ${tilde(path.join(PI_DIR, s.name))}`); }
    for (const d of plan.bundledDuplicates) { rmSync(d.path, {recursive: true, force: true}); ok(`removed ${tilde(d.path)} (DAVE bundles ${d.name})`); }
  } else if (tidy) say("  Left as they are. Later: node scripts/skills.mjs install");
}

async function update() {
  const homes = Object.values(manifest.groups).flatMap(g => g.skills).map(n => [n, [SHARED_DIR, PI_DIR].map(d => path.join(d, n)).find(p => kind(p) === "dir")]).filter(([, p]) => p);
  if (!homes.length) return say("  No DAVE skills installed to update.");
  say(`  Would replace with the newest copies: ${homes.map(([n]) => n).join(", ")} (local edits to them are lost).`);
  if (!(await decide("DAVE_INSTALL_SKILLS", "Update them?", {defaultYes: false}))) return say("  Not updated.");
  const dir = fetchSource();
  if (!dir) { process.exitCode = 1; return; }
  for (const [n, p] of homes) if (existsSync(path.join(dir, n, "SKILL.md"))) { place(path.join(dir, n), p); ok(`updated ${n}`); }
  rmSync(dir, {recursive: true, force: true});
}

const [command = "check", ...rest] = process.argv.slice(2);
const flags = rest.filter(w => w.startsWith("-")), groups = rest.filter(w => !w.startsWith("-"));
if (command === "check") {
  for (const [g, {why, skills}] of Object.entries(manifest.groups)) {
    const have = skills.filter(n => kind(path.join(PI_DIR, n)) !== "none" || kind(path.join(SHARED_DIR, n)) !== "none");
    say(`${g}: ${have.length} of ${skills.length} installed (${why})`);
  }
  report(inspect(Object.keys(manifest.groups)));
} else if (command === "install") await run(groups.length ? groups : ["recommended"], {assumeYes: flags.includes("-y") || flags.includes("--yes")});
else if (command === "update") await update();
else if (command === "setup") {
  const env = (process.env.DAVE_INSTALL_SKILLS ?? "").toLowerCase();
  const plan = inspect(["recommended"]);
  if (!plan.install.length && !plan.same.length && !plan.bundledDuplicates.length) say("  Skills: the recommended set is installed; nothing to tidy.");
  else if (!env && !interactive) { say("  Skills: not changed (no terminal to ask). The precheck found:"); report(plan); say("  Later: node scripts/skills.mjs install"); }
  else if (!env && declined() && !plan.same.length && !plan.bundledDuplicates.length) say(`  Skills: you chose not to install the ${plan.install.length} missing ones. Later: node scripts/skills.mjs install`);
  else await run(["recommended"]);
} else { process.stderr.write("usage: skills.mjs check | install [GROUP ...] [--yes] | update | setup\n"); process.exit(1); }
