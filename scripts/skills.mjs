#!/usr/bin/env node
// DAVE's general skills live in one place, thesawdawg/agent-skills, and are installed as plain folders into
// ~/.pi/agent/skills (never symlinks, never ~/.agents/skills). skills.json lists them. Nothing is installed, moved or
// removed without a yes. Hiding a skill from the model is separate: /dave skills.
//
//   node scripts/skills.mjs check                  what is installed where, and what would conflict (reads only)
//   node scripts/skills.mjs install [GROUP ...]    install the missing ones (default group: recommended) and tidy duplicates
//   node scripts/skills.mjs update                 replace the installed ones with the newest copies
//   node scripts/skills.mjs setup                  setup.sh's step: asks once
// Env: DAVE_INSTALL_SKILLS=yes|no and DAVE_CONSOLIDATE_SKILLS=yes|no answer without a terminal (consolidating needs its own yes,
// because it removes folders from ~/.agents/skills, which other agents read). DAVE_SKILLS_SOURCE overrides the git URL.
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync} from "node:fs";
import {homedir, tmpdir} from "node:os";
import path from "node:path";
import {createInterface} from "node:readline/promises";
import {fileURLToPath} from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(path.join(root, "skills.json"), "utf8"));
const bundled = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).pi.skills.map(p => path.basename(p));
const agent = process.env.PI_CODING_AGENT_DIR || path.join(homedir(), ".pi/agent");
const PI_DIR = path.join(agent, "skills");
const SHARED_DIR = path.join(homedir(), ".agents/skills");
const source = process.env.DAVE_SKILLS_SOURCE || `https://github.com/${manifest.source}`;
const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
const say = (text = "") => process.stdout.write(`${text}\n`);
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

/** Skill names the user hid from the model (dave.json), or whose SKILL.md turns automatic use off. Moving these is the user's call. */
function hiddenList() { try { return JSON.parse(readFileSync(path.join(agent, "dave.json"), "utf8")).skills?.hide ?? []; } catch { return []; } }
function holdsBack(name, dir) {
  if (hiddenList().includes(name)) return "hidden from the model";
  try { if (/^disable-model-invocation:\s*true\s*$/m.test(readFileSync(path.join(dir, "SKILL.md"), "utf8").split(/^---\s*$/m)[1] ?? "")) return "set to slash-only"; } catch { /* unreadable: not held */ }
  return "";
}

/** Everything the precheck learns about the skills DAVE cares about. Reads only. */
function inspect(groups) {
  const wanted = new Set(groups.flatMap(g => manifest.groups[g].skills));
  const known = new Set([...Object.values(manifest.groups).flatMap(g => g.skills), ...bundled]);
  const plan = {install: [], move: [], same: [], conflicts: [], bundledDuplicates: [], held: [], ok: []};
  for (const name of known) {
    const mine = path.join(PI_DIR, name), shared = path.join(SHARED_DIR, name);
    const m = kind(mine), s = kind(shared);
    if (bundled.includes(name)) { // DAVE ships this one itself; any other copy only causes a name clash
      for (const [k, p] of [[m, mine], [s, shared]]) if (k !== "none") plan.bundledDuplicates.push({name, path: p, kind: k});
      continue;
    }
    if (m === "none" && s === "none") { if (wanted.has(name)) plan.install.push(name); continue; }
    if (m === "dir" && s === "none") { plan.ok.push(name); continue; }
    const holdDir = m === "none" ? shared : mine;
    const held = holdsBack(name, holdDir);
    if (held) { plan.held.push({name, why: held, where: m === "none" ? "~/.agents/skills" : tilde(mine)}); continue; }
    let from = shared;
    if (m === "link") { try { from = realpathSync(mine); } catch { plan.conflicts.push({name}); continue; } } // a broken link: leave it for the user
    if (m === "link" || (m === "none" && s === "dir")) plan.move.push({name, from});
    else if (m === "dir" && s === "dir") (digest(mine) === digest(shared) ? plan.same : plan.conflicts).push({name});
    else if (s === "link") plan.conflicts.push({name});
  }
  return plan;
}

function report(plan) {
  if (plan.ok.length) say(`  In ~/.pi/agent/skills already: ${plan.ok.join(", ")}`);
  if (plan.install.length) say(`  Missing, would be installed: ${plan.install.join(", ")}`);
  if (plan.move.length) say(`  Elsewhere (a link, or ~/.agents/skills); would move into ~/.pi/agent/skills: ${plan.move.map(m => m.name).join(", ")}`);
  if (plan.same.length) say(`  In both places, identical (the ~/.agents/skills copy would be removed): ${plan.same.map(m => m.name).join(", ")}`);
  if (plan.conflicts.length) say(`  In both places and different (left alone, decide by hand): ${plan.conflicts.map(m => m.name).join(", ")}`);
  if (plan.bundledDuplicates.length) say(`  DAVE bundles its own copy; these only clash with it: ${plan.bundledDuplicates.map(d => tilde(d.path)).join(", ")}`);
  if (plan.held.length) say(`  Left where they are (${plan.held.map(h => `${h.name}: ${h.why}`).join("; ")}). Moving them needs your decision.`);
}

async function confirm(question) {
  const rl = createInterface({input: process.stdin, output: process.stdout});
  try { return !/^n/i.test((await rl.question(`${question} [Y/n] `)).trim()); } finally { rl.close(); }
}
async function confirmNo(question) {
  const rl = createInterface({input: process.stdin, output: process.stdout});
  try { return /^y/i.test((await rl.question(`${question} [y/N] `)).trim()); } finally { rl.close(); }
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
  const result = spawnSync("git", ["clone", "--depth", "1", "--quiet", source, dir], {stdio: "inherit"});
  if (result.status !== 0) { rmSync(dir, {recursive: true, force: true}); return ""; }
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

async function run(groups, {assumeYes = false} = {}) {
  for (const g of groups) if (!manifest.groups[g]) { say(`Unknown group "${g}". Groups: ${Object.keys(manifest.groups).join(", ")}`); process.exit(1); }
  const plan = inspect(groups);
  say("  Checking the skill folders pi reads (~/.pi/agent/skills and ~/.agents/skills):");
  report(plan);
  mkdirSync(PI_DIR, {recursive: true});

  if (plan.install.length && (assumeYes || await decide("DAVE_INSTALL_SKILLS", `Install ${plan.install.length} skills into ~/.pi/agent/skills?`, {defaultYes: true}))) {
    const dir = fetchSource();
    if (!dir) { say(`  Couldn't download ${source}. Check the network, then: node scripts/skills.mjs install ${groups.join(" ")}`); process.exitCode = 1; }
    else {
      for (const name of plan.install) {
        if (!existsSync(path.join(dir, name, "SKILL.md"))) { say(`  ! ${name} is not in ${source}; skipped.`); continue; }
        place(path.join(dir, name), path.join(PI_DIR, name));
        say(`  ✓ installed ${name}`);
      }
      rmSync(dir, {recursive: true, force: true});
    }
  } else if (plan.install.length) say(`  Skipped. Later: node scripts/skills.mjs install ${groups.join(" ")}`);

  const tidy = plan.move.length + plan.same.length + plan.bundledDuplicates.length;
  if (tidy && await decide("DAVE_CONSOLIDATE_SKILLS", "Tidy these so each skill is in one place? (This removes folders from ~/.agents/skills, which other agents read.)", {defaultYes: false})) {
    for (const m of plan.move) { place(m.from, path.join(PI_DIR, m.name)); if (m.from.startsWith(SHARED_DIR)) rmSync(m.from, {recursive: true, force: true}); say(`  ✓ moved ${m.name} into ~/.pi/agent/skills`); }
    for (const s of plan.same) { rmSync(path.join(SHARED_DIR, s.name), {recursive: true, force: true}); say(`  ✓ removed the duplicate ${tilde(path.join(SHARED_DIR, s.name))}`); }
    for (const d of plan.bundledDuplicates) { rmSync(d.path, {recursive: true, force: true}); say(`  ✓ removed ${tilde(d.path)} (DAVE bundles ${d.name})`); }
  } else if (tidy) say("  Left as they are. Later: node scripts/skills.mjs install");
  if (plan.held.length) say(`  Not moved, waiting for your decision: ${plan.held.map(h => h.name).join(", ")}`);
}

async function update() {
  const names = Object.values(manifest.groups).flatMap(g => g.skills).filter(n => kind(path.join(PI_DIR, n)) === "dir");
  if (!names.length) return say("  No DAVE skills in ~/.pi/agent/skills to update.");
  say(`  Would replace with the newest copies: ${names.join(", ")} (local edits to them are lost).`);
  if (!(await decide("DAVE_INSTALL_SKILLS", "Update them?", {defaultYes: false}))) return say("  Not updated.");
  const dir = fetchSource();
  if (!dir) { process.exitCode = 1; return; }
  for (const n of names) if (existsSync(path.join(dir, n, "SKILL.md"))) { place(path.join(dir, n), path.join(PI_DIR, n)); say(`  ✓ updated ${n}`); }
  rmSync(dir, {recursive: true, force: true});
}

const [command = "check", ...rest] = process.argv.slice(2);
const flags = rest.filter(w => w.startsWith("-")), groups = rest.filter(w => !w.startsWith("-"));
if (command === "check") {
  for (const [g, {why, skills}] of Object.entries(manifest.groups)) {
    const have = skills.filter(n => kind(path.join(PI_DIR, n)) !== "none" || kind(path.join(SHARED_DIR, n)) !== "none");
    say(`${g}: ${have.length} of ${skills.length} found (${why})`);
  }
  report(inspect(Object.keys(manifest.groups)));
} else if (command === "install") await run(groups.length ? groups : ["recommended"], {assumeYes: flags.includes("-y") || flags.includes("--yes")});
else if (command === "update") await update();
else if (command === "setup") {
  const env = (process.env.DAVE_INSTALL_SKILLS ?? "").toLowerCase();
  const plan = inspect(["recommended"]);
  if (!plan.install.length && !plan.move.length && !plan.same.length && !plan.bundledDuplicates.length) say("  Skills: the recommended set is in ~/.pi/agent/skills; nothing to tidy.");
  else if (!env && !interactive) { say("  Skills: not changed (no terminal to ask). The precheck found:"); report(plan); say("  Later: node scripts/skills.mjs install"); }
  else await run(["recommended"]);
} else { process.stderr.write("usage: skills.mjs check | install [GROUP ...] [--yes] | update | setup\n"); process.exit(1); }
