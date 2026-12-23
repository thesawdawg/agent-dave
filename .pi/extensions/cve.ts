/** The CVE tracker: /dave cve, and a background refresh with a banner when pi starts. Also ships alone as pi-dave-cve. */
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { homedir } from "node:os";
import path from "node:path";
import { cveStartup, cveTrackerCommand, type TrackerDeps } from "../lib/cve-tracker-command.ts";
import { registerDaveCommandGroup } from "../lib/dave-command-groups.ts";
import { yieldToLoadedCopy } from "../lib/single-copy.ts";
import { notifyReadable } from "../lib/terminal-text.ts";
import { openInBrowser } from "../lib/world-launch.ts";

type Choice = readonly [value: string, help: string];

const ACTIONS: readonly Choice[] = [
  ["status", "each account: on/off, counts, last refresh and error"],
  ["account", "enable personal|work LOGIN · disable personal|work"],
  ["watch", "add|remove personal|work OWNER/REPO[, ...] · list"],
  ["refresh", "refresh now · [personal|work]"],
  ["report", "open the report page · [personal|work]"],
  ["snooze", "personal|work CVE-ID DAYS(1-30) [reason]"],
  ["unsnooze", "personal|work CVE-ID"],
  ["app", "tag exposure · personal|work OWNER/REPO [path=DIR] exposure=… env=…"],
];
const ACCOUNT_CHOICES: readonly Choice[] = [["personal", "personal account"], ["work", "work account"]];
const NESTED: Record<string, readonly Choice[]> = {
  account: [["enable", "turn on background refresh (asks first)"], ["disable", "turn it off, keep saved data"]],
  watch: [["add", "watch repositories"], ["remove", "stop watching"], ["list", "both accounts"]],
};

/** What can follow the words already typed after `cve`. */
function choicesAfter(done: string[]): readonly Choice[] {
  const [action, op] = done;
  if (!done.length) return ACTIONS;
  if (done.length === 1) return NESTED[action] ?? (action !== "status" && ACTIONS.some(([name]) => name === action) ? ACCOUNT_CHOICES : []);
  return done.length === 2 && NESTED[action] && op !== "list" ? ACCOUNT_CHOICES : [];
}

export default function cve(pi: ExtensionAPI): void {
  if (yieldToLoadedCopy(pi, "cve", import.meta.url)) return;
  /** Without pi-dave there is no /dave, so messages must name the command that exists. */
  let hosted = true;
  const name = (text: string): string => hosted ? text : text.replaceAll("/dave cve", "/cve");
  const deps = (ctx: ExtensionContext): TrackerDeps => ({
    agentDir: process.env.PI_CODING_AGENT_DIR || path.join(homedir(), ".pi", "agent"),
    local: ctx.hasUI && ctx.mode === "tui",
    confirm: (title, body) => ctx.ui.confirm(title, name(body)),
    notify: (text, level) => notifyReadable(ctx, name(text), level),
    open: openInBrowser,
  });

  const command = {
    description: "track CVEs in your repos · status | account | watch | refresh | report | snooze | unsnooze | app",
    getArgumentCompletions(prefix: string) {
      const words = prefix.trimStart().split(/\s+/);
      const partial = words.pop() ?? "";
      const matches = choicesAfter(words).filter(([value]) => value.startsWith(partial));
      return matches.length ? matches.map(([value, help]) => ({ value: [...words, value].join(" "), label: value, description: help })) : null;
    },
    handler: (args: string, ctx: ExtensionCommandContext) => cveTrackerCommand(args, deps(ctx)),
  };
  const bindCommand = registerDaveCommandGroup(pi, "cve", command, () => pi.registerCommand("cve", command));

  pi.on("session_start", (_event, ctx) => {
    hosted = bindCommand();
    // Only with a person at a local TUI: the banner is for them, and nothing should run unseen in RPC or bridge sessions. Never awaited.
    if (ctx.hasUI && ctx.mode === "tui") void cveStartup(deps(ctx));
  });
}
