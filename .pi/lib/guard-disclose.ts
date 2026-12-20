// What a helper model — judge, reviewer, explainer — may be told about a call: secret-looking
// values masked, the user's home folder folded to ~, and long values cut short. Everything the
// guard sends off-machine goes through here first; the raw input stays on this computer.
import { homedir } from "node:os";
import { maskSecrets } from "./guard-audit.ts";

const HOME = homedir();
const HOME_RE = HOME ? new RegExp(`(?<![\\w/])${HOME.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=/|$)`, "g") : undefined;

/** The user's home folder, as a whole path segment, folded to "~" wherever it appears. */
export function outboundFolder(cwd: string): string {
  return HOME_RE ? cwd.replace(HOME_RE, "~") : cwd;
}

/** Text about a call: secrets masked, home paths folded. */
export function outboundText(text: string): string {
  return outboundFolder(maskSecrets(text));
}

const MAX_CHARS = 400;
const MAX_DEPTH = 6;

function cut(value: unknown, depth: number): unknown {
  if (typeof value === "string") {
    const masked = outboundText(value);
    return masked.length > MAX_CHARS ? `${masked.slice(0, MAX_CHARS)}… [${masked.length - MAX_CHARS} more characters not sent]` : masked;
  }
  if (Array.isArray(value)) return depth >= MAX_DEPTH ? "[nested value not sent]" : value.map(v => cut(v, depth + 1));
  if (value && typeof value === "object") {
    if (depth >= MAX_DEPTH) return "[nested value not sent]";
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = cut(v, depth + 1);
    return out;
  }
  return value;
}

/** A tool call's input for a helper model: every string masked and shortened, nesting capped. */
export function outboundInput(input: Record<string, unknown>): Record<string, unknown> {
  return cut(input, 0) as Record<string, unknown>;
}
