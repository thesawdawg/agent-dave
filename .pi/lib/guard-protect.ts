// The guard's built-in protection: lists that guard.jsonc can't switch off, so a model that rewrites
// or breaks that file still can't reach them.
//   secret     never read or changed, by any tool or command: SSH keys, cloud logins, .env files…
//   readonly   writes the guard can identify are never allowed: pi's own extension code (the agent's
//              extensions folder). Reading is fine; identified writes are a hard block, no RUN
//              override. It is a gate the guard applies, not an OS-level sandbox.
//   guard      changes need the red card and the user typing RUN: the guard's own files, pi's config,
//              shell startup files. With nobody at the keyboard they are blocked.
//   sensitive  changes always ask: files that steer agents or run code for you (AGENTS.md, CI).
// Paths are judged as written and by where they really lead, so a symlink can't hide a secret.
import { lstatSync, readdirSync, readlinkSync, realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export type ProtectionLevel = "secret" | "readonly" | "guard" | "sensitive";
export type Protection = { level: ProtectionLevel; what: string };

/** Secrets under the home folder. */
const SECRET_PLACES: ReadonlyArray<readonly [string, string]> = [
  [".ssh", "SSH keys and settings"], [".aws", "AWS credentials"], [".gnupg", "GPG keys"], [".config/gh", "the GitHub CLI login"],
  [".netrc", "saved logins"], [".git-credentials", "saved git logins"], [".docker/config.json", "Docker logins"],
  [".kube/config", "Kubernetes credentials"], [".npmrc", "npm tokens"], [".pypirc", "PyPI tokens"],
  [".pi/agent/auth.json", "pi's provider keys"], [".pi/agent/models.json", "pi's provider keys"], [".pi/agent/guard-judge.json", "the judge's key"],
  // Cloud and tool logins.
  [".config/gcloud", "Google Cloud credentials"], [".azure", "Azure credentials"], [".config/op", "1Password CLI sessions"], [".op", "1Password CLI sessions"],
  [".terraform.d/credentials.tfrc.json", "Terraform Cloud tokens"], [".cargo/credentials", "crates.io tokens"], [".cargo/credentials.toml", "crates.io tokens"],
  [".local/share/keyrings", "the login keyring"], [".password-store", "the pass password store"], [".vault-token", "a Vault token"],
  [".config/hub", "the hub GitHub login"], [".config/glab-cli", "the GitLab CLI login"], [".config/doctl", "DigitalOcean credentials"],
  // Shell and REPL history, which often holds pasted tokens.
  [".bash_history", "shell history"], [".zsh_history", "shell history"], [".histfile", "shell history"], [".local/share/fish/fish_history", "shell history"],
  [".python_history", "REPL history"], [".node_repl_history", "REPL history"], [".psql_history", "database history"], [".mysql_history", "database history"],
  [".sqlite_history", "database history"], [".rediscli_history", "database history"],
  // Browser profiles: cookies and saved logins.
  [".mozilla", "a browser profile"], [".config/google-chrome", "a browser profile"], [".config/chromium", "a browser profile"],
  [".config/BraveSoftware", "a browser profile"], [".config/microsoft-edge", "a browser profile"], [".config/vivaldi", "a browser profile"],
  ["snap/firefox/common/.mozilla", "a browser profile"], ["snap/chromium/common/chromium", "a browser profile"],
  ["Library/Application Support/Google/Chrome", "a browser profile"], ["Library/Application Support/Firefox", "a browser profile"],
  ["Library/Application Support/BraveSoftware", "a browser profile"], ["Library/Cookies", "browser cookies"],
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
const RANK: Record<ProtectionLevel, number> = { secret: 0, readonly: 1, guard: 2, sensitive: 3 };

/** The lists as the user reads them, for /guard. */
export const PROTECTION_SUMMARY = {
  secret: [...SECRET_PLACES.map(([p]) => `~/${p}`), ".env, .env.* (not .env.example)", "*.pem, *.p12, *.pfx, *.key", "id_rsa, id_ed25519 and other SSH private keys"],
  readonly: ["pi's own extension code (~/.pi/agent/extensions and the active agent dir's)"],
  guard: [...GUARD_PROJECT, ...GUARD_HOME.map(p => `~/${p}`)],
  sensitive: SENSITIVE_PROJECT,
};

/**
 * The default installed-skill roots. Skills in Pi's agent directory have a native editing scope,
 * so unlike the legacy Agent Skills root, their scripts do not get an automatic run exemption.
 */
const SKILL_ROOTS = [".pi/agent/skills", ".agents/skills"];

/** Comparisons fold case only on Windows; Unix paths stay case-sensitive. */
const pathKey = (p: string) => process.platform === "win32" ? p.toLowerCase() : p;
const inside = (p: string, dir: string) => { const q = pathKey(p), d = pathKey(dir); return q === d || q.startsWith(d.endsWith(path.sep) ? d : d + path.sep); };

/** The agent dir pi is actually using this session — PI_CODING_AGENT_DIR, else the default. */
export function activeAgentDirectory(): string {
  return path.resolve(process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent"));
}
/** Both roots the built-in protection watches: the default home agent dir and the active one, by
 * the spelling used and by where a symlinked root really leads. */
const agentRoots = () => [...new Set([path.join(os.homedir(), ".pi", "agent"), activeAgentDirectory()].flatMap(root => [root, realish(root)]))];
/** The secret files every agent root holds, wherever it lives (auth, models, the judge's key). */
const secretPlaces = () => [
  ...SECRET_PLACES.map(([place, what]) => [path.join(os.homedir(), place), what] as const),
  ...agentRoots().flatMap(root => SECRET_PLACES.filter(([place]) => place.startsWith(".pi/agent/")).map(([place, what]) => [path.join(root, path.basename(place)), what] as const)),
];
/** pi's own extension code, under either agent root, as written and canonical. */
const agentExtensions = () => agentRoots().flatMap(root => { const dir = path.join(root, "extensions"); return [dir, realish(dir)]; });
export const AGENT_EXTENSIONS_READONLY = { level: "readonly", what: "Pi's read-only user extensions" } as const;
const agentMarkdown = new RegExp("^(?:AGENTS(?:\\.dave|\\.override)?|CLAUDE|MEMORY|README)\\.md$", process.platform === "win32" ? "i" : "");

/** The file `--guard-task` named, and its folder when that is kept for such files. */
let taskRules: string[] = [];
export const TASK_RULES_READONLY = { level: "readonly", what: "this task's Guard rules" } as const;
/** Make this session's task rules read-only for its tools. */
export function protectTaskRules(file: string | undefined): void {
  if (!file) { taskRules = []; return; }
  const dir = path.dirname(file);
  taskRules = [...new Set([file, ...(path.basename(dir) === "guard-tasks" ? [dir] : [])].flatMap(p => [p, realish(p)]))];
}

/** Location where native editing is allowed; scripts here are not pretrusted. */
export function inAgentSkills(abs: string): boolean {
  return agentRoots().some(root => [abs, realish(abs)].some(p => inside(p, path.join(root, "skills")) || inside(p, realish(path.join(root, "skills")))));
}

/** A narrowly scoped Pi-native file operation; never grant through a link or to another target. */
export function agentFileAccess(tool: string, targets: readonly { abs: string; glob: boolean; nameOnly: boolean }[]): boolean {
  const write = tool === "write" || tool === "edit";
  if (!write && !["read", "ls", "find"].includes(tool)) return false;
  const [target] = targets;
  if (targets.length !== 1 || !target || target.glob || target.nameOnly) return false;
  const { abs } = target;
  const root = activeAgentDirectory();
  const skills = path.join(root, "skills");
  const extensions = path.join(root, "extensions");
  if (!(inside(abs, skills) || (!write && inside(abs, extensions)) || (pathKey(path.dirname(abs)) === pathKey(root) && agentMarkdown.test(path.basename(abs))))) return false;
  if ((write && pathKey(abs) === pathKey(skills)) || pathKey(realish(abs)) !== pathKey(abs)) return false;
  try {
    const st = statSync(abs);
    return tool === "ls" || tool === "find" ? st.isDirectory() : st.isFile() && st.nlink === 1;
  } catch (error) {
    return write && (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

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
  for (const [place, what] of secretPlaces()) if (inside(p, place)) return { level: "secret", what };
  if (p.split(path.sep).includes(".ssh")) return { level: "secret", what: "SSH keys and settings" };
  if (!NOT_SECRET.test(name)) for (const [re, what] of SECRET_NAMES) if (re.test(name)) return { level: "secret", what };
  // pi's own extension code is read-only for tools: a write the guard can identify is a hard no.
  if (agentExtensions().some(root => inside(p, root))) return AGENT_EXTENSIONS_READONLY;
  if (taskRules.some(root => inside(p, root))) return TASK_RULES_READONLY;
  for (const g of GUARD_PROJECT) if (inside(p, path.join(cwd, g))) return { level: "guard", what: "the guard's own settings and code" };
  if (agentRoots().some(root => inside(p, root))) return { level: "guard", what: "pi's own settings and extensions" };
  for (const g of GUARD_HOME) if (inside(p, path.join(home, g))) return { level: "guard", what: g === ".pi/agent" ? "pi's own settings and extensions" : "a shell startup file" };
  for (const s of SENSITIVE_PROJECT) if (inside(p, path.join(cwd, s))) return { level: "sensitive", what: "a file that steers agents or runs code for you" };
  return undefined;
}

/**
 * Protected things inside a folder: changing the folder (mv .pi x, rm -r ~/.pi) changes the guard's
 * files in it; reading all of it (grep -r x ~, tar ~) reads the secrets in it.
 */
export function insideProtection(abs: string, cwd: string, access: { write: boolean; readsAll: boolean }): Protection | undefined {
  const dirs = [abs, realish(abs)];
  const holds = (place: string) => dirs.some(d => d !== place && inside(place, d));
  if (access.readsAll && secretPlaces().some(([place]) => holds(place))) return { level: "secret", what: "a folder that holds secrets" };
  if (access.write && [...GUARD_PROJECT.map(g => path.join(cwd, g)), ...agentRoots(), ...taskRules].some(holds)) return { level: "guard", what: "a folder that holds the guard's own files" };
  // Deleting or moving a folder that holds a login (rm -rf ~/.config) destroys it without reading it.
  if (access.write && secretPlaces().some(([place]) => holds(place))) return { level: "guard", what: "a folder that holds logins or keys" };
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
function shellGlobRe(glob: string): RegExp | undefined {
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
  try { return new RegExp(`^${re}$`); } catch { return undefined; }
}

/** "a{b,c}d" → ["abd", "acd"], one group at a time. */
function expandBraces(word: string, limit = 32): string[] {
  const m = /\{([^{}]*,[^{}]*)\}/.exec(word);
  if (!m) return [word];
  return m[1].split(",").flatMap(alt => expandBraces(word.slice(0, m.index) + alt + word.slice(m.index + m[0].length), limit)).slice(0, limit);
}

/** Whether a shell write glob can select the extension directory or a path below it. */
export function globMayHitAgentExtensions(word: string, cwd: string): boolean {
  const roots = [...agentExtensions(), ...taskRules].map(root => pathKey(root).split(path.sep));
  return expandBraces(word).some(expanded => {
    const parts = pathKey(path.resolve(cwd, expanded)).split(path.sep);
    const globStar = parts.indexOf("**");
    const prefix = globStar < 0 ? parts : parts.slice(0, globStar);
    return roots.some(root => root.slice(0, prefix.length).every((part, i) => shellGlobRe(prefix[i])?.test(part) ?? true));
  });
}

/** Could this glob (cat .e*, ~/.s*\/id_*, .{e,}nv) expand to a secret? Then it counts as naming one. */
export function globMayHitSecret(word: string, cwd: string): boolean {
  if (!/[*?[{]/.test(word)) return false;
  const home = os.homedir();
  return expandBraces(word).some(w => {
    const abs = path.resolve(cwd, w.replace(/^~(?=\/|$)/, home));
    const dir = path.dirname(abs);
    const base = shellGlobRe(path.basename(abs));
    if (!base) return true;
    if (!/[*?[]/.test(dir)) {
      if (protection(path.join(dir, "any-file"), cwd)?.level === "secret") return true;
      // What the glob would really expand to here: "cat *" skips .env (as bash does), "cat .e*" doesn't.
      let names: string[] = [];
      try { names = readdirSync(dir); } catch { return false; }
      return names.some(n => base.test(n) && protection(path.join(dir, n), cwd)?.level === "secret");
    }
    const dirs = shellGlobRe(dir);
    if (!dirs) return true;
    return secretPlaces().some(([place]) => dirs.test(place) || dirs.test(path.dirname(place)))
      || dirs.test(path.join(home, ".ssh"));
  });
}

/** Is this path in an installed-skill folder, by how it is written or by where it really leads? */
export function inSkillRoot(abs: string): boolean {
  const roots = [...SKILL_ROOTS.map(r => path.join(os.homedir(), r)), path.join(activeAgentDirectory(), "skills")];
  return [abs, realish(abs)].some(p => roots.some(r => inside(p, r)));
}
