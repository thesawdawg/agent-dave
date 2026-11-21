import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { fileURLToPath } from "node:url";
import { notifyReadable } from "./terminal-text.ts";

// pi refuses to load an extension whose tool names another extension already registered, and non-interactive runs exit.
// That happens whenever two copies of DAVE are in reach: the one installed for your account (install.sh, a release tag)
// and the clone you are working in. The first copy pi loads (the folder's own) keeps running; the others step aside.

const KEY = Symbol.for("agent-dave.loaded-copies");
type Registry = Map<string, string>;

/** The loaded-copies table, shared by every copy of DAVE in this pi process. */
function registry(): Registry {
  const g = globalThis as unknown as Record<symbol, Registry | undefined>;
  return (g[KEY] ??= new Map());
}

/** Claims `name` for `file`. Returns undefined when this file holds it (loading it again, as a reload does, is fine), else the file that does. */
export function claim(name: string, file: string): string | undefined {
  const held = registry().get(name);
  if (held !== undefined && held !== file) return held;
  registry().set(name, file);
  return undefined;
}

/** Gives the claim back, but only if `file` holds it. */
export function release(name: string, file: string): void {
  if (registry().get(name) === file) registry().delete(name);
}

/**
 * Call first thing in an extension. Returns true when another copy of DAVE already runs `name`: the caller should return at once,
 * registering nothing. The skipped copy says so once, in one line, instead of failing with an error per tool.
 * The claim ends with the session (/reload, /new, quit), so the next load decides again.
 */
export function yieldToLoadedCopy(pi: ExtensionAPI, name: string, moduleUrl: string): boolean {
  const file = fileURLToPath(moduleUrl);
  const other = claim(name, file);
  if (other === undefined) {
    pi.on("session_shutdown", () => release(name, file));
    return false;
  }
  pi.on("session_start", (_event, ctx) => {
    if (ctx.hasUI) notifyReadable(ctx, `DAVE (${name}) is already loaded from ${other}; the copy at ${file} stands aside.`);
  });
  return true;
}
