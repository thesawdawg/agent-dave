// The guard's built-in protection: lists that guard.jsonc can't switch off, so a model that rewrites
// or breaks that file still can't reach them.
//   secret     never read or changed, by any tool or command: SSH keys, cloud logins, .env files…
//   guard      changes need the red card and the user typing RUN: the guard's own files, pi's config,
//              shell startup files. With nobody at the keyboard they are blocked.
//   sensitive  changes always ask: files that steer agents or run code for you (AGENTS.md, CI).
// Paths are judged as written and by where they really lead, so a symlink can't hide a secret.
import { lstatSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export type ProtectionLevel = "secret" | "guard" | "sensitive";
export type Protection = { level: ProtectionLevel; what: string };

/** Secrets under the home folder. */
const SECRET_PLACES: ReadonlyArray<readonly [string, string]> = [
  [".ssh", "SSH keys and settings"], [".aws", "AWS credentials"], [".gnupg", "GPG keys"], [".config/gh", "the GitHub CLI login"],
  [".netrc", "saved logins"], [".git-credentials", "saved git logins"], [".docker/config.json", "Docker logins"],
  [".kube/config", "Kubernetes credentials"], [".npmrc", "npm tokens"], [".pypirc", "PyPI tokens"],
  [".pi/agent/auth.json", "pi's provider keys"], [".pi/agent/models.json", "pi's provider keys"], [".pi/agent/guard-judge.json", "the judge's key"],
];
/** Secrets by file name, wherever they are. */
const SECRET_NAMES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^\.env(\..+)?$/, "environment secrets"],
  [/\.(pem|p12|pfx|key)$/, "a private key or certificate"],
  [/^id_(rsa|dsa|ecdsa|ed25519)(_sk)?$/, "an SSH private key"],
];
/** Example files that are meant to be read and shared. */
const NOT_SECRET = /^\.env\.(example|sample|template|defaults|dist)$/;
/** The guard's own files and the agent's config, in the project. */
const GUARD_PROJECT = [".pi/guard.jsonc", ".pi/guard.schema.json", ".pi/extensions", ".pi/lib", ".pi/mcp.json", ".pi/settings.json", ".pi/agents", ".pi/checks.json"];
/** pi's own settings and extensions, and shell startup files, which run code in every new shell. */
const GUARD_HOME = [".pi/agent", ".agents/skills", ".bashrc", ".bash_profile", ".bash_login", ".profile", ".zshrc", ".zprofile", ".zshenv", ".config/fish/config.fish"];
/** Files that steer agents or run code for you. */
const SENSITIVE_PROJECT = ["AGENTS.md", "CLAUDE.md", ".envrc", ".vscode", ".github/workflows", ".git/hooks"];
const RANK: Record<ProtectionLevel, number> = { secret: 0, guard: 1, sensitive: 2 };

/** The lists as the user reads them, for /guard. */
export const PROTECTION_SUMMARY = {
  secret: [...SECRET_PLACES.map(([p]) => `~/${p}`), ".env, .env.* (not .env.example)", "*.pem, *.p12, *.pfx, *.key", "id_rsa, id_ed25519 and other SSH private keys"],
  guard: [...GUARD_PROJECT, ...GUARD_HOME.map(p => `~/${p}`)],
  sensitive: SENSITIVE_PROJECT,
};

/**
 * The user's installed skills, in the folders pi and the Agent Skills convention use. Reading a skill and
 * running its scripts is how a skill works, so guard.jsonc's "installedSkills" setting lets both through; changing
 * them stays behind RUN (they sit under GUARD_HOME), or a model could write a script and then run it unasked.
 */
const SKILL_ROOTS = [".pi/agent/skills", ".agents/skills"];

const inside = (p: string, dir: string) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

/** Where a path really leads: symlinks in it resolved, even when the last part doesn't exist yet. */
export function realish(p: string, depth = 0): string {
  const rest: string[] = [];
  for (let at = p; ;) {
    try {
      lstatSync(at);
    } catch {
      const parent = path.dirname(at);
      if (parent === at) return p;
      rest.unshift(path.basename(at));
      at = parent;
      continue;
    }
    try {
      return path.join(realpathSync(at), ...rest);
    } catch {
      // A broken symlink: follow it by hand to where a write would land.
      if (depth > 8) return p;
      try { return path.join(realish(path.resolve(path.dirname(at), readlinkSync(at)), depth + 1), ...rest); } catch { return p; }
    }
  }
}

/** How one spelling of a path is protected, if it is. */
function classify(p: string, cwd: string): Protection | undefined {
  const home = os.homedir();
  const name = path.basename(p);
  for (const [place, what] of SECRET_PLACES) if (inside(p, path.join(home, place))) return { level: "secret", what };
  if (p.split(path.sep).includes(".ssh")) return { level: "secret", what: "SSH keys and settings" };
  if (!NOT_SECRET.test(name)) for (const [re, what] of SECRET_NAMES) if (re.test(name)) return { level: "secret", what };
  for (const g of GUARD_PROJECT) if (inside(p, path.join(cwd, g))) return { level: "guard", what: "the guard's own settings and code" };
  for (const g of GUARD_HOME) if (inside(p, path.join(home, g))) return { level: "guard", what: g === ".pi/agent" ? "pi's own settings and extensions" : "a shell startup file" };
  for (const s of SENSITIVE_PROJECT) if (inside(p, path.join(cwd, s))) return { level: "sensitive", what: "a file that steers agents or runs code for you" };
  return undefined;
}

/**
 * Protected things inside a folder: changing the folder (mv .pi x, rm -r ~/.pi) changes the guard's
 * files in it; reading all of it (grep -r x ~, tar ~) reads the secrets in it.
 */
export function insideProtection(abs: string, cwd: string, access: { write: boolean; readsAll: boolean }): Protection | undefined {
  const home = os.homedir();
  const dirs = [abs, realish(abs)];
  const holds = (place: string) => dirs.some(d => d !== place && inside(place, d));
  if (access.readsAll && SECRET_PLACES.some(([place]) => holds(path.join(home, place)))) return { level: "secret", what: "a folder that holds secrets" };
  if (access.write && [...GUARD_PROJECT.map(g => path.join(cwd, g)), path.join(home, ".pi/agent")].some(holds)) return { level: "guard", what: "a folder that holds the guard's own files" };
  // Deleting or moving a folder that holds a login (rm -rf ~/.config) destroys it without reading it.
  if (access.write && SECRET_PLACES.some(([place]) => holds(path.join(home, place)))) return { level: "guard", what: "a folder that holds logins or keys" };
  return undefined;
}

/** How this absolute path is protected, judged as written and by where it really leads. Strictest wins. */
export function protection(abs: string, cwd: string): Protection | undefined {
  const spellings = [abs, realish(abs)];
  const projects = [cwd, realish(cwd)];
  const found = spellings.flatMap(p => projects.map(c => classify(p, c))).filter((x): x is Protection => !!x);
  return found.sort((a, b) => RANK[a.level] - RANK[b.level])[0];
}

/** A shell glob as a regex over one path; a leading * or ? doesn't match a leading dot, as in bash. */
function shellGlobRe(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    const segmentStart = i === 0 || glob[i - 1] === "/";
    if (c === "*") re += segmentStart ? "(?!\\.)[^/]*" : "[^/]*";
    else if (c === "?") re += segmentStart ? "[^/.]" : "[^/]";
    else if (c === "[") {
      const end = glob.indexOf("]", i + 2);
      if (end < 0) { re += "\\["; continue; }
      re += "[" + glob.slice(i + 1, end).replace(/^!/, "^").replace(/\\/g, "\\\\") + "]";
      i = end;
    } else re += c.replace(/[.+^${}()|\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

/** "a{b,c}d" → ["abd", "acd"], one group at a time. */
function expandBraces(word: string, limit = 32): string[] {
  const m = /\{([^{}]*,[^{}]*)\}/.exec(word);
  if (!m) return [word];
  return m[1].split(",").flatMap(alt => expandBraces(word.slice(0, m.index) + alt + word.slice(m.index + m[0].length), limit)).slice(0, limit);
}

/** Could this glob (cat .e*, ~/.s*\/id_*, .{e,}nv) expand to a secret? Then it counts as naming one. */
export function globMayHitSecret(word: string, cwd: string): boolean {
  if (!/[*?[{]/.test(word)) return false;
  const home = os.homedir();
  return expandBraces(word).some(w => {
    const abs = path.resolve(cwd, w.replace(/^~(?=\/|$)/, home));
    const dir = path.dirname(abs);
    const base = shellGlobRe(path.basename(abs));
    if (!/[*?[]/.test(dir)) {
      if (protection(path.join(dir, "any-file"), cwd)?.level === "secret") return true;
      // What the glob would really expand to here: "cat *" skips .env (as bash does), "cat .e*" doesn't.
      let names: string[] = [];
      try { names = readdirSync(dir); } catch { return false; }
      return names.some(n => base.test(n) && protection(path.join(dir, n), cwd)?.level === "secret");
    }
    const dirs = shellGlobRe(dir);
    return SECRET_PLACES.some(([place]) => dirs.test(path.join(home, place)) || dirs.test(path.dirname(path.join(home, place))))
      || dirs.test(path.join(home, ".ssh"));
  });
}

/** Is this path in an installed-skill folder, by how it is written or by where it really leads? */
export function inSkillRoot(abs: string): boolean {
  const roots = SKILL_ROOTS.map(r => path.join(os.homedir(), r));
  return [abs, realish(abs)].some(p => roots.some(r => inside(p, r)));
}
