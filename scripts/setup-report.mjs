#!/usr/bin/env node
// The last thing setup.sh prints: DAVE's status screen. One row per module: its state, what it lets DAVE do, and how it is
// set up on this machine (or how to load it). It only reads; run it any time.
//   node scripts/setup-report.mjs
//   node scripts/setup-report.mjs --setup [--profile FILE] [--log FILE]   as setup.sh ends: no banner, plus its hints
//   --long   two rows per module: what it does, then how it is set up (the default is one row, to fit a laptop screen)
import {readFileSync} from "node:fs";
import {homedir} from "node:os";
import path from "node:path";
import {Box, paint} from "./style.mjs";
import {ROOT, TAG, readAbilities} from "./abilities.mjs";

/** The value after a flag, or "". */
const arg = (flag) => { const i = process.argv.indexOf(flag); return i > 0 ? process.argv[i + 1] ?? "" : ""; };
const fromSetup = process.argv.includes("--setup");
const tilde = (p) => p.replace(homedir(), "~");

const abilities = readAbilities({live: true});
const modules = abilities.filter(a => !a.core);
const on = modules.filter(a => a.state === "ok").length;
const problems = abilities.filter(a => a.state === "warn").length;

const box = new Box({style: "double", width: Math.min(72, (process.stdout.columns || 80) - 6)});
const lines = [];

if (!fromSetup) {
  const tint = ["1;36", "1;36", "1;96", "1;96", "1;94"];
  lines.push(box.top("DAVE"));
  readFileSync(path.join(ROOT, "scripts/banner.txt"), "utf8").split("\n").filter(Boolean)
    .forEach((line, i) => lines.push(box.row(paint(tint[i], line))));
  lines.push(box.row(paint("2", "Digital Assistant for Various Endeavors")));
  lines.push(box.rule());
}

// Each module takes two rows: what it lets DAVE do, then how it is set up (or how to load it).
const right = problems ? paint("1;33", `${on}/${modules.length} ONLINE · ${problems} NEED${problems === 1 ? "S" : ""} A LOOK`) : paint("1;96", `${on}/${modules.length} MODULES ONLINE`);
const status = fromSetup ? "SYSTEM READY" : "SYSTEM STATUS";
if (fromSetup) lines.push(box.top(status, right));
else lines.push(box.row(`${paint("1", status)}${" ".repeat(Math.max(1, box.width - status.length - right.replace(/\x1b\[[0-9;]*m/g, "").length))}${right}`), box.rule());
const MOD = 13, LEAD = MOD + 9, long = process.argv.includes("--long");
lines.push(box.row(paint("2", `${"MODULE".padEnd(MOD)}${"STATE".padEnd(9)}${long ? "WHAT IT DOES" : "SET UP AS"}`)));
for (const a of abilities) {
  const first = `${paint(a.state === "off" ? "2" : "1", a.mod.padEnd(MOD))}${TAG[a.state]()} `;
  const setUp = a.state === "off" ? `load: ${a.enable ?? "./setup.sh"}` : a.detail;
  if (!long) { lines.push(...box.rows(setUp, first, a.state === "warn" ? "33" : "2")); continue; }
  lines.push(...box.rows(a.gives, first, a.state === "off" ? "2" : ""));
  lines.push(...box.rows(setUp, " ".repeat(LEAD), a.state === "warn" ? "33" : "2"));
}

// What to do next.
const row = (label, text) => lines.push(...box.rows(text, paint("1", label.padEnd(9))));
lines.push(box.rule());
row("RUN", "cd <your project> && pi");
row("IN PI", "/dave · /guard · /dave skills · /dave models check");
if (abilities.find(a => a.id === "factory")?.state === "ok") row("FACTORY", "/factory · /factory build new NAME FOLDER GOAL…");
if (abilities.find(a => a.id === "control")?.state === "ok") row("CONTROL", "mdave · mdave web setup (the phone workspace)");
// A short screen (a laptop) gets the essentials only, so the whole status fits.
const tight = (process.stdout.rows || 40) < 32;
if (fromSetup && !tight) {
  row("FIRST", "Say yes when pi asks to trust a folder. The first change DAVE wants to make shows you an approval card.");
}
if (fromSetup) {
  row("MORE", `${tilde(ROOT)}/setup.sh --integrations · --factory · --manager · --judge · --update · --uninstall`);
  if (arg("--profile")) row("SHELL", `This terminal can't find pi yet: source ${tilde(arg("--profile"))}`);
  if (arg("--log")) row("LOG", tilde(arg("--log")));
}
lines.push(box.bottom());
process.stdout.write(`\n${lines.join("\n")}\n\n`);
