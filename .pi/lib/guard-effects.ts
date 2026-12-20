// What a shell step (or a tool call) actually does, reduced to one effect class. The guard decides
// from the effect, not from a growing list of commands: a step that only looks inside the project
// runs, one that deletes or sends asks, and a fixed floor (environment values, commands built at
// run time, anything that feeds local data to the network) always reaches a person — no checker,
// judge or saved answer may clear it.
//
// effectsOf() is pure apart from reading the filesystem: telling a new path from an existing one
// (cp a b onto an existing b is a different thing from cp a b creating it) needs existsSync, and
// outside-the-project is judged by where paths really lead (realish).
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ASSIGNMENT, NOWHERE, baseWord, gitInvocation, inlineCode, jqInlineFilter, redirects, writeTargets, type Step } from "./guard-command.ts";
import { expandHome, type TouchedPath } from "./guard-paths.ts";
import { inSkillRoot, realish } from "./guard-protect.ts";

/** The effect classes (E0–E9 of the design, plus change-out for writes outside and unknown for the rest). */
export type Effect =
  | "look"        // only reads, inside the project                (E0)
  | "look-out"    // only reads, reaching outside the project      (E1)
  | "scratch"     // writes under the temp folders only            (scratch)
  | "change"      // changes inside the project, nothing destroyed (E2)
  | "change-out"  // changes something outside the project
  | "destroy"     // deletes, overwrites or discards               (E3)
  | "run"         // runs code the project holds                   (E4)
  | "fetch"       // reads the network                             (E5)
  | "send"        // sends off the machine                         (E6)
  | "system"      // installs, privilege, persistence              (E7)
  | "env-secret"  // prints environment values                     (E8)
  | "opaque"      // only decided when it runs                     (E9)
  | "unknown";    // nothing above fits; the dial decides

/** What effectsOf worked out, for the decision, the card and /guard test. */
export interface EffectFacts {
  effect: Effect;
  /** Why it landed there, in words: "runs the file src/x.mjs", "sends data to example.com". */
  why: string;
  /** Paths inside the project it writes. */
  writesIn: string[];
  /** Real paths it touches outside the project. */
  pathsOut: string[];
  /** Network hosts it reaches, when it names them. */
  hosts: string[];
  /** The file it runs, resolved, if it runs one ("package.json" for npm scripts). */
  runs?: string;
  /** The name a "run" step calls its target: an npm/yarn/pnpm script name or a make/just target. */
  runTarget?: string;
  /** Environment variables it reads ($NAME in its words, or "*" for a dump). */
  envNames: string[];
  /** The names among envNames that look like they hold a key: printing one is never allowed. */
  secretEnv: string[];
  /** An E5/E6 step that also reads a local file, an environment value or a command substitution: the floor. */
  localInput: boolean;
  /** Real paths outside the project it writes (scratch files under the temp folders included). */
  writesOut?: string[];
  /** For literal inline code (a code heredoc, python -c '…'): the code itself, which the guard has read in full. */
  inline?: string;
  /** Where the file it runs is couldn't be worked out (after a cd the guard couldn't follow). */
  runsUnknown?: boolean;
  /** It may download the code it runs (npx, uvx, npm exec…): not code the project holds. */
  remoteCode?: boolean;
  /** A floor step (env-secret, opaque) whose program or words could reach the network. */
  network?: boolean;
  /** A fetch that only reads: git fetch/ls-remote, or curl with no send, output or credential flags. */
  plainFetch?: boolean;
}

/** Programs that only print or search what they are given. Deliberately missing: awk (can write and
 * run system()), sed without -n (a "w" command writes), tee (writes), yq (writes). */
const LOOK_PROGRAMS = new Set([
  "cat", "head", "tail", "wc", "ls", "stat", "grep", "egrep", "fgrep", "rg", "diff", "cmp", "md5sum", "sha1sum", "sha256sum", "sha512sum",
  "du", "tree", "realpath", "readlink", "basename", "dirname", "jq", "nl", "od", "hexdump", "strings", "find", "pwd", "echo", "printf",
  "sort", "uniq", "cut", "tr", "which", "whence", "date", "uname", "file", "type", "less", "more", "xxd", "comm", "paste", "column", "seq", "bc",
  "id", "whoami", "hostname", "uptime", "df", "free", "locale", "cal", "sleep", "wait", "jobs", "alias", "man", "info", "help",
  "true", "false", ":", "test", "[", "[[", "cd", "pushd", "popd", "dirs", "umask", "times", "pathchk", "yes", "envsubst", "basename",
]);
/** Flags that make a looking program write or run something (git diff --output=f, rg --pre=cmd, tree -o). */
const RISKY_FLAGS = /^(--output|--ext-diff|--textconv|--open-files-in-pager|-O|--pre|--pre-glob|--hostname-bin|--save=|--write\b|--in-place)/;

/** git subcommands that only report. Conditional ones (branch, remote, tag, stash, config, reflog) are in gitEffect. */
const GIT_LOOK = new Set(["status", "diff", "log", "show", "ls-files", "ls-tree", "blame", "grep", "rev-parse", "describe", "shortlog",
  "whatchanged", "cat-file", "rev-list", "symbolic-ref", "name-rev", "verify", "fsck", "count-objects", "var", "help", "version", "range-diff"]);
const GIT_FETCH = new Set(["fetch", "pull", "clone", "ls-remote", "submodule", "bundle"]);
/** git subcommands that write repository state or config rather than project files. */
const GIT_SYSTEM = new Set(["config", "gc", "maintenance", "pack-refs", "filter-branch", "update-server-info", "instaweb", "daemon", "http-backend"]);
const GIT_CHANGE = new Set(["add", "commit", "stash", "checkout", "switch", "merge", "rebase", "cherry-pick", "revert", "apply", "am",
  "mv", "restore", "reset", "init", "update-index", "read-tree", "write-tree", "commit-tree", "notes", "bisect", "worktree", "format-patch",
  "archive", "replace", "branch", "tag", "remote", "reflog", "clean", "rm", "stage", "unstage", "assume-unchanged", "sparse-checkout"]);

/** npm-family subcommand → effect. Anything not listed is unknown. */
const NPM_EFFECT: Record<string, Effect> = {
  test: "run", t: "run", run: "run", start: "run", restart: "run", stop: "run", exec: "run", x: "run", explore: "run", rebuild: "run", pack: "run",
  install: "system", i: "system", ci: "system", add: "system", update: "system", upgrade: "system", uninstall: "system", remove: "system",
  rm: "system", link: "system", unlink: "system", dedupe: "system", prune: "system", init: "system", cache: "system", config: "system",
  set: "system", prefix: "system", shrinkwrap: "system", login: "send", logout: "system", token: "system", deprecate: "send",
  publish: "send", view: "fetch", v: "fetch", search: "fetch", outdated: "fetch", audit: "fetch", whoami: "fetch", ping: "fetch",
  doctor: "fetch", repo: "fetch", bugs: "fetch", home: "fetch",
  ls: "look", list: "look", ll: "look", la: "look", explain: "look", why: "look", fund: "look", help: "look", completion: "look",
  root: "look", bin: "look", env: "look", version: "look", versions: "look", pkg: "unknown",
};
/** Programs that move data off the machine whatever else they do. */
const SEND_PROGRAMS = new Set(["scp", "sftp", "rsync", "rclone", "ssh", "mosh", "mail", "mailx", "sendmail", "ftp", "lftp", "nc", "ncat",
  "netcat", "socat", "telnet", "smbclient", "adb", "wormhole", "magic-wormhole", "twidge", "toot", "slack-cli", "curlftpfs", "ipfs", "syncthing"]);
/** Programs that read the network; a send flag or upload argument can still make them "send". */
const FETCH_PROGRAMS = new Set(["curl", "wget", "ping", "ping6", "host", "dig", "nslookup", "whois", "traceroute", "mtr", "ntpdate", "http", "https", "httpie"]);
/** curl/wget arguments that mean "this sends data", not just "this downloads". The HTTP method
 * flags are handled separately (httpMethod): -X GET and --request=HEAD send nothing. */
const SEND_FLAG = /^(-d\b|--data\b|--data-|--form\b|-F\b|-T\b|--upload-file\b|--upload\b|--json\b|--post|--cert\b|--key\b|--user\b|-u\b|--oauth2-bearer\b|--mail|--resolve=.*@|@\S)/i;
/** Short curl flags that only tune output, and the long flags that take no value. */
const CURL_SAFE_SHORT = /^-[sSLfIivk]+$/;
const CURL_SAFE_LONG = new Set(["--silent", "--show-error", "--location", "--fail", "--fail-with-body", "--head", "--include", "--verbose", "--insecure", "--compressed"]);
/** Programs that install packages, change the system or gain privileges. */
const SYSTEM_PROGRAMS = new Set(["apt", "apt-get", "aptitude", "dpkg", "dnf", "yum", "pacman", "zypper", "brew", "snap", "flatpak",
  "gem", "systemctl", "service", "launchctl", "update-rc.d", "update-alternatives", "crontab", "at", "batch", "systemd-run",
  "mount", "umount", "swapon", "swapoff", "fdisk", "mkfs", "wipefs", "useradd", "usermod", "userdel", "groupadd", "passwd",
  "visudo", "chsh", "newgrp", "kill", "pkill", "killall", "renice", "docker", "podman", "kubectl", "helm", "vagrant", "virsh",
  "iptables", "nft", "ufw", "firewall-cmd", "tc", "sysctl", "modprobe", "insmod", "rmmod", "losetup", "cryptsetup", "loginctl",
  "hostnamectl", "timedatectl", "localectl", "dpkg-reconfigure", "machinectl", "networkctl", "nmcli", "resolvectl", "certbot",
  "acme.sh", "pm2", "supervisorctl", "chmod", "chown", "chgrp", "chattr", "setfacl", "umask2"]);
/** Programs that run project code: tests, builds, scripts, generators. */
const RUN_PROGRAMS = new Set(["make", "mvn", "gradle", "gradlew", "dotnet", "rake", "bundle", "rspec", "phpunit", "mix", "just", "ninja",
  "cmake", "meson", "bazel", "turbo", "nx", "pytest", "jest", "vitest", "mocha", "ava", "tap", "cypress", "playwright", "eslint",
  "prettier", "stylelint", "tsc", "webpack", "vite", "rollup", "esbuild", "swc", "babel", "clang", "gcc", "g++", "cc",
  "javac", "kotlinc", "go", "cargo", "rustc", "swiftc", "sbt", "lein", "clj", "bb", "ghc", "stack", "cabal", "dune",
  "npx", "pnpx", "bunx", "uvx", "composer", "phive", "wp", "artisan", "hugo", "jekyll", "mkdocs", "sphinx-build",
  "doxygen", "typedoc", "storybook", "mdbook", "protoc", "buf", "openapi-generator", "prisma", "sequelize", "knex", "migrate",
  "tox", "nox", "coverage", "mypy", "ruff", "black", "isort", "flake8", "pylint", "pyright", "rubocop", "standard", "biome",
  "deno", "emcc", "nasm", "protractor", "karma", "selenium", "chromedriver", "geckodriver"]);
/** Runners that fetch the package they run when it isn't installed: what they run isn't code the project holds. */
const REMOTE_RUNNERS = new Set(["npx", "pnpx", "bunx", "uvx"]);
/** Inline code reading the environment: Python, Node, Ruby, Perl, PHP and shell spellings. */
const ENV_ACCESS = /\b(os\.environ|os\.getenv|getenv|process\.env|Deno\.env|Bun\.env|ENV\s*\[|ENV\.fetch)|%ENV|\$ENV\b|\$_ENV|\$_SERVER|\bprintenv\b/;
/** The environment read whole, not one named value: os.environ itself, process.env itself, %ENV. (A shell body's env and printenv are steps of their own.) */
const ENV_DUMP = /\b(os\.environ|process\.env|Deno\.env\.toObject|Bun\.env)(?!\s*(\[|\.|\(|\?\.))|%ENV|\$_ENV\b|\$_SERVER\b|\bprintenv\b/;
/** Inline code that dumps the environment, or reads it near a key-like name, holds secrets in its output. */
export const codeReadsEnvSecret = (code: string): boolean => ENV_ACCESS.test(code) && (ENV_DUMP.test(code) || KEY_LIKE.test(code));
/** Hosts that don't leave this machine. */
const LOCAL_HOST = /^(localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[?::1\]?)$/i;
/** URLs in code, by host. */
const URL_HOSTS = /\b(?:https?|wss?|ftp):\/\/(?:[^/\s"'`@]+@)?([^/\s"'`:?#)]+)/gi;
/** Absolute and ~ paths in code (not a/b division, a URL's //host, or a // comment). */
const CODE_PATHS = /(?<![\w.\/~-])(?:~(?=\/)|\/)[\w.~\/-]+/g;

/**
 * Paths inline code names in your home folder outside the project and the temp folders. The guard can't
 * see what the code does with them, so a write there (writeFileSync("~/notes"), open(…, "w")) can't be
 * told from a read: such code isn't the project's own work, and the dial decides it.
 * @param code The inline code.
 * @param project The project folder, resolved.
 * @param tmps The temp folders.
 * @returns The paths, as absolute paths.
 */
function homePathsOutside(code: string, project: string, tmps: string[]): string[] {
  const home = realish(os.homedir());
  return [...code.matchAll(CODE_PATHS)]
    .map((m) => realish(m[0].startsWith("~") ? path.join(home, m[0].slice(1)) : m[0]))
    .filter((p) => atOrInside(p, home) && !atOrInside(p, project) && !tmps.some((tmp) => atOrInside(p, tmp)));
}

/** Interpreters that run a script they're named (inline code marks the step dynamic instead). */
const INTERPRETERS = new Set(["bash", "sh", "zsh", "dash", "ksh", "ash", "mksh", "fish", "python", "python3", "pypy", "node", "deno", "bun",
  "perl", "ruby", "php", "lua", "tclsh", "osascript", "pwsh", "powershell", "julia", "rscript", "groovy", "kotlin", "source", "."]);
/** Programs that gain privileges even when the command after them is harmless: sudo ls is still sudo. */
const PRIVILEGE_WRAPPERS = new Set(["sudo", "doas", "pkexec", "su", "runuser", "setpriv", "chroot", "nsenter", "unshare"]);
/** Environment names that look like they hold a key: printing one puts a secret in the transcript. */
const KEY_LIKE = /key|token|secret|passw|credential/i;
/** $NAME or ${NAME} in a word. $(...) and $((...)) are commands, not names, and aren't matched. */
const ENV_NAME = /\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g;

/** The temp roots a "scratch" write may land in, resolved like the path itself. */
export function tempRoots(): string[] {
  const roots = [os.tmpdir(), "/tmp", "/var/tmp", process.env.TMPDIR].filter((x): x is string => !!x);
  return [...new Set(roots.map((r) => realish(path.resolve(r))))];
}

/** Is p inside dir, both as they really resolve? */
const insideOf = (p: string, dir: string): boolean => { const rel = path.relative(dir, p); return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel); };
/** The folder itself or anything in it. */
const atOrInside = (p: string, dir: string): boolean => p === dir || insideOf(p, dir);

/**
 * What a step reads from the environment: a bare dump (env, printenv, set, export -p, compgen -e),
 * and the names $NAME refers to. The guard asks before any dump and before key-like names.
 */
export function envReads(step: Step): { dump: boolean; names: string[]; keyLike: string[] } {
  let dump = false;
  const printed: string[] = [];
  for (const v of step.variants) {
    const prog = baseWord(v[0]?.text ?? "");
    const args = v.slice(1);
    if (prog === "env" && args.every((w) => w.text.startsWith("-") || ASSIGNMENT.test(w.text))) dump = true;
    else if (prog === "printenv") {
      dump = true;
      // printenv NAME prints one named value, so its arguments are env names too.
      for (const w of args) if (!w.text.startsWith("-")) printed.push(w.text);
    }
    else if (prog === "set" && !args.length) dump = true;
    else if (["export", "declare", "typeset"].includes(prog) && (!args.length || (args.length === 1 && args[0].text === "-p"))) dump = true;
    else if (prog === "compgen" && args.some((w) => /^-[evA]$/.test(w.text))) dump = true;
  }
  const names = [...new Set([...step.variants[0].flatMap((w) => [...w.text.matchAll(ENV_NAME)].map((m) => m[1] ?? m[2])), ...printed])];
  return { dump, names, keyLike: names.filter((n) => KEY_LIKE.test(n)) };
}

/** The HTTP method a fetch step spells out (-X POST, --request=GET, --method PUT), or undefined. */
function httpMethod(argText: string[]): string | undefined {
  for (let i = 0; i < argText.length; i++) {
    const a = argText[i];
    if (/^-[Xx]$/.test(a) || /^--(request|method)$/.test(a)) return argText[i + 1]?.toUpperCase();
    const joined = /^-[Xx](.+)$/.exec(a) ?? /^--(?:request|method)=(.+)$/i.exec(a);
    if (joined) return joined[1].toUpperCase();
  }
  return undefined;
}

/**
 * A curl that only reads, as a whitelist: every argument is a URL operand, a vetted flag that
 * changes nothing it sends or writes, or one of a few value flags whose value is checked here
 * (no auth/cookie header, no @file write-out, GET/HEAD only). Anything else — a flag cluster we
 * didn't vet, an output or credential flag — means it isn't plain and keeps the ordinary check.
 */
function plainCurl(argText: string[]): boolean {
  for (let i = 0; i < argText.length; i++) {
    const a = argText[i];
    if (!a.startsWith("-")) continue; // a URL or other operand
    if (CURL_SAFE_SHORT.test(a) || CURL_SAFE_LONG.has(a)) continue;
    const eq = a.startsWith("--") ? a.indexOf("=") : -1;
    const flag = eq > 0 ? a.slice(0, eq) : a;
    // The flag's value: inline as --x=v, or the next word (i moves past it).
    const value = () => (eq > 0 ? a.slice(eq + 1) : argText[++i]);
    switch (flag) {
      case "--url":
        if (value() === undefined) return false;
        break;
      case "-H": case "--header": {
        const v = value();
        if (v === undefined || /auth|cookie/i.test(v)) return false;
        break;
      }
      case "-A": case "--user-agent": case "-m": case "--max-time": case "--connect-timeout": case "--retry":
        if (value() === undefined) return false;
        break;
      case "-w": case "--write-out": {
        const v = value();
        if (v === undefined || v.startsWith("@")) return false;
        break;
      }
      case "-X": case "--request": {
        const v = value();
        if (v === undefined || !["GET", "HEAD"].includes(v.toUpperCase())) return false;
        break;
      }
      default: return false;
    }
  }
  return true;
}

/**
 * The scripts a `sed -i` call runs — the -e/--expression values, or the first non-flag word when none
 * is given — and the file operands it edits. `undefined` when a script file (-f/--file) or an
 * unmodeled flag leaves the script unread.
 */
function sedArgs(argText: string[]): { scripts: string[]; files: string[] } | undefined {
  const scripts: string[] = [], files: string[] = [];
  let expressions = false;
  for (let i = 0; i < argText.length; i++) {
    const a = argText[i];
    if (a === "--") {
      const rest = argText.slice(i + 1);
      if (!expressions) { if (rest.length) scripts.push(rest[0]); files.push(...rest.slice(1)); }
      else files.push(...rest);
      break;
    }
    if (a === "-e" || a === "--expression") {
      expressions = true;
      const v = argText[++i];
      if (v === undefined) return undefined;
      scripts.push(v);
      continue;
    }
    if (a.startsWith("--expression=")) { expressions = true; scripts.push(a.slice("--expression=".length)); continue; }
    if (a === "-f" || a === "--file" || a.startsWith("--file=")) return undefined;
    if (a.startsWith("--")) {
      if (/^--(silent|quiet|regexp-extended|posix|separate|sandbox|unbuffered|null-data|debug|help|version|follow-symlinks|in-place(=|$)|line-length=)/.test(a)) continue;
      return undefined;
    }
    if (a.startsWith("-") && a !== "-") {
      const cluster = a.slice(1);
      for (let j = 0; j < cluster.length; j++) {
        const c = cluster[j];
        if (c === "i" || c === "l") break; // -i[suffix] and -l[width]: the cluster's tail is the flag's value
        if (c === "f") return undefined;   // a script file the guard has not read
        if (c === "e") {
          expressions = true;
          const v = cluster.slice(j + 1) || argText[++i];
          if (v === undefined) return undefined;
          scripts.push(v);
          break;
        }
        if (!"nEsuzr".includes(c)) return undefined;
      }
      continue;
    }
    if (!expressions && !scripts.length) scripts.push(a); // no -e: the first operand is the script
    else files.push(a);
  }
  return scripts.length ? { scripts, files } : undefined;
}

/**
 * May this sed script run a command or touch another file? Conservative: e, w, W, r and R at a
 * command position (a statement start, after an address, or inside a group) or an s flag of e or w
 * count as unsafe, and so does anything the scan cannot place.
 */
function sedScriptUnsafe(script: string): boolean {
  const n = script.length;
  let i = 0;
  while (i < n) {
    while (i < n && /[;{}\s]/.test(script[i])) i++; // separators and empty groups
    if (i >= n) return false;
    // Up to two addresses (a range): numbers and $, first~step, addr,+N, /re/ or \xrex.
    for (let k = 0; k < 2; k++) {
      while (i < n && script[i] === " ") i++;
      const ch = script[i];
      if (ch === "/" || ch === "\\") {
        const d = ch === "/" ? "/" : script[i + 1];
        if (d === undefined) return true;
        i += ch === "/" ? 1 : 2;
        while (i < n && script[i] !== d) { if (script[i] === "\\") i++; i++; }
        if (i >= n) return true; // an unterminated address can't be placed
        i++;
      } else if (/[0-9$+~]/.test(ch)) {
        while (i < n && /[0-9$+~]/.test(script[i])) i++;
      } else break;
      while (i < n && script[i] === " ") i++;
      if (script[i] === ",") { i++; continue; }
      break;
    }
    while (i < n && /[\s!]/.test(script[i])) i++; // blanks, then an optional ! negation
    if (i >= n) return false;
    const c = script[i];
    if (/[;{}\n]/.test(c)) continue;
    i++;
    if ("ewWrR".includes(c)) return true;
    if (c === "s" || c === "y") {
      const d = script[i];
      if (d === undefined || d === "\n" || /[a-zA-Z0-9\\]/.test(d)) return true;
      i++;
      // s/pat/repl/ and y/src/dst/: two fields, honoring escapes.
      for (let f = 0; f < 2; f++) {
        while (i < n && script[i] !== d && script[i] !== "\n") { if (script[i] === "\\") i++; i++; }
        if (i >= n || script[i] === "\n") return true;
        i++;
      }
      // s may carry flags to the next separator; only the GNU print/substitute flags are safe —
      // e runs a command, w writes a file, and anything else is unmodeled.
      if (c === "s") while (i < n && !/[;\n}]/.test(script[i])) { if (!/[gpIiMm0-9]/.test(script[i])) return true; i++; }
      continue;
    }
    if ("aic".includes(c)) { while (i < n && script[i] !== "\n") i++; continue; }       // the text runs to the line's end
    if ("btT:".includes(c)) { while (i < n && !/[;\n}]/.test(script[i])) i++; continue; } // a label
    if ("qQv".includes(c)) { while (i < n && !/[;\n}]/.test(script[i])) i++; continue; }   // an optional code or version
    if (c === "#") { while (i < n && script[i] !== "\n") i++; continue; }
    if ("dDgGhHlnNpPxzF=".includes(c)) continue; // no argument
    return true; // a command we can't place: stay conservative
  }
  return false;
}

/** Hosts a step names, as far as the command line says: URLs and user@host forms. */
function hostsOf(step: Step): string[] {
  const hosts: string[] = [];
  for (const w of step.variants.at(-1)!) {
    const url = /^[a-z][a-z0-9+.-]*:\/\/([^/@:]+@)?([^/:?#\s]+)/i.exec(w.text);
    if (url) { hosts.push(url[2].toLowerCase()); continue; }
    const at = /^[^/\s@]+@([^/\s:]+)/.exec(w.text);
    if (at) hosts.push(at[1].toLowerCase());
  }
  return [...new Set(hosts)];
}

/** Does the step read a local file, an environment value or a command substitution? The floor test for E5/E6. */
function localInputs(step: Step, touched: TouchedPath[], envNames: string[]): boolean {
  if (envNames.length) return true;
  // A command substitution inside a quoted argument ("curl ...?d=$(cat f)") runs a local command for its output.
  if (step.quoted.some((q) => q.double && /\$\(|`/.test(q.text))) return true;
  // An input redirect names local input: nc host < f, sh < script. /dev/null doesn't count.
  if (redirects(step).some((r) => ["<", "<>"].includes(r.op) && r.target.text && !NOWHERE.test(r.target.text))) return true;
  // A real path it names and reads: @file for curl -d, a source for scp, a key file. The program it runs doesn't count.
  return touched.some((t) => !t.runs && !t.changes && !t.glob && !NOWHERE.test(t.abs) && existsSync(t.abs));
}

function gitEffect(sub: string, words: { text: string }[]): Effect {
  // A looking subcommand with a flag that writes or runs code (--output=f, grep -O x, -c pager) isn't a look.
  if (GIT_LOOK.has(sub)) return words.slice(1).some((w) => RISKY_FLAGS.test(w.text)) ? "unknown" : "look";
  if (GIT_FETCH.has(sub)) return "fetch";
  if (sub === "push" || sub === "send-pack" || sub === "send-email" || sub === "request-pull" || sub === "receive-pack") return "send";
  if (GIT_SYSTEM.has(sub)) return "system";
  if (sub === "reset") return words.some((w) => w.text === "--hard") ? "destroy" : "change";
  if (sub === "branch") {
    const rest = words.slice(2);
    if (rest.every((w) => w.text.startsWith("-"))) return "look";
    if (rest.some((w) => /^-([a-z]*[dD][a-z]*|--delete)$/.test(w.text))) return "destroy";
    return "change";
  }
  if (sub === "remote") {
    const rest = words.slice(2).filter((w) => !w.text.startsWith("-"));
    if (!rest.length) return "look";
    if (["get-url", "list"].includes(rest[0].text)) return "look";
    if (["show", "prune", "update"].includes(rest[0].text)) return "fetch";
    return "system"; // add, remove, rename, set-url …: writes .git/config
  }
  if (sub === "tag") {
    if (words.slice(2).every((w) => w.text.startsWith("-"))) return "look";
    return words.some((w) => /^-([a-z]*d[a-z]*|--delete)$/.test(w.text)) ? "destroy" : "change";
  }
  if (sub === "stash") {
    const rest = words.slice(2).find((w) => !w.text.startsWith("-"))?.text;
    if (rest === "list" || rest === "show") return "look";
    if (rest === "drop" || rest === "clear") return "destroy";
    return "change";
  }
  if (sub === "checkout" || sub === "switch") {
    // "git checkout -- f" discards work in the named files; switching branches doesn't.
    return sub === "checkout" && words.slice(2).some((w) => w.text === "--") ? "destroy" : "change";
  }
  if (sub === "restore") return "destroy";
  if (sub === "reflog") return words.slice(2).some((w) => /^(expire|delete|drop)$/.test(w.text)) ? "destroy" : "look";
  if (sub === "worktree") return words.slice(2).some((w) => /^(remove|prune)$/.test(w.text)) ? "destroy" : "change";
  if (sub === "config") return words.slice(2).some((w) => /^(--get|--list|-l$|--get-regexp|--get-all)/.test(w.text)) ? "look" : "system";
  return GIT_CHANGE.has(sub) ? "change" : "unknown";
}

const show = (p: string) => p.replaceAll("\\", "/").replace(os.homedir().replaceAll("\\", "/"), "~");

/**
 * The effect of one shell step: what it does, reduced to a class, with the facts the decision and
 * the card rest on. `touched` is every path the whole command line names (shellPaths output); the
 * ones inside this step's span are used.
 */
export function effectsOf(step: Step, touched: TouchedPath[], cwd: string): EffectFacts {
  const mine = touched.filter((t) => t.start >= step.start && t.end <= step.end);
  const env = envReads(step);
  const project = realish(cwd);
  const tmps = tempRoots();
  const outside = (p: string) => { const rel = path.relative(project, realish(p)); return rel !== "" && (rel.startsWith("..") || path.isAbsolute(rel)); };
  const pathsOut = [...new Set(mine.filter((t) => {
    if (inSkillRoot(t.abs) || NOWHERE.test(t.abs) || /^\/dev\//.test(t.abs)) return false;
    const real = t.glob ? path.dirname(t.abs) : t.abs;
    return (t.nameOnly ? true : existsSync(real)) && outside(real);
  }).map((t) => t.abs))];
  const writes = mine.filter((t) => t.changes && !t.glob);
  const writesIn = writes.map((t) => t.abs).filter((p) => !outside(p));
  const writesOut = writes.map((t) => t.abs).filter((p) => outside(p));
  // "Scratch" means under a temp root AND outside the project — a project may itself live under /tmp.
  const scratchOnly = writes.length > 0 && writes.every((t) => outside(t.abs) && tmps.some((tmp) => insideOf(realish(t.abs), tmp)));
  const out: EffectFacts = { effect: "unknown", why: `run ${step.program || "this"}`, writesIn, writesOut, pathsOut, hosts: [], envNames: env.names, secretEnv: [], localInput: false };
  const done = (effect: Effect, why: string, extra: Partial<EffectFacts> = {}): EffectFacts => ({ ...out, ...extra, effect, why });

  const words = step.variants.at(-1)!;
  const wrapperProg = baseWord(step.variants[0][0]?.text ?? "");
  const prog = step.program;
  const args = words.slice(1);
  const argText = args.map((w) => w.text);

  // The floor first: environment values and commands only decided at run time. Whether the step could
  // also reach the network decides who may answer it under the trusting dials (see reviewerMayClear).
  const net = SEND_PROGRAMS.has(prog) || FETCH_PROGRAMS.has(prog) || hostsOf(step).length > 0;
  // A key-like name is only "printed" — never-allowed — when this step's program prints its
  // arguments. Naming a secret in a test, a header or a file keeps the ordinary env-secret floor.
  const prints = ["echo", "printf", "print", "printenv"].includes(prog);
  if (env.dump || env.keyLike.length) return done("env-secret", env.dump ? "print all environment values" : `print ${env.keyLike.map((n) => "$" + n).join(", ")}`, { envNames: env.dump ? ["*"] : env.names, secretEnv: prints ? env.keyLike : [], network: net });
  if (step.dynamic) return done("opaque", `run a command that's only decided when it runs (${step.dynamic})`, { network: net });
  if (mine.some((t) => /^\/proc\/[^/]+\/environ$/.test(t.abs))) return done("env-secret", "read a process's environment (/proc/*/environ)", { envNames: ["*"] });
  if (PRIVILEGE_WRAPPERS.has(wrapperProg)) return done("system", `run ${prog} with administrator rights`);
  if (prog === "find" && argText.some((a) => /^-(exec|execdir|ok|okdir)$/.test(a))) return done("opaque", "run a command find was given");
  if (prog === "find" && argText.some((a) => /^-(delete|fls|fprintf|fprint|fprint0)$/.test(a))) return done("destroy", "find files and delete or write them");

  const network = (sends: boolean): EffectFacts => {
    const local = localInputs(step, mine, env.names);
    const hosts = hostsOf(step);
    return done(sends ? "send" : "fetch", `${prog} ${sends ? "sends data to" : "reaches"} ${hosts.join(", ") || "the network"}`, { hosts, localInput: local });
  };

  if (SEND_PROGRAMS.has(prog)) return network(true);
  if (FETCH_PROGRAMS.has(prog)) {
    const method = httpMethod(argText);
    const sends = argText.some((a) => SEND_FLAG.test(a)) || (method !== undefined && method !== "GET" && method !== "HEAD")
      || args.some((w) => /^[^/\s]+@/.test(w.text))
      // Clustered short flags hide sends: curl -sT file, -sd x, -kF f. Only for curl; wget's letters differ.
      || (prog === "curl" && argText.some((a) => /^-[A-Za-z]{2,}$/.test(a) && /[TdF]/.test(a)));
    const facts = network(sends);
    // A GET/HEAD curl to a named host with no send, output or credential flags is a plain fetch.
    if (!sends && prog === "curl" && facts.hosts.length > 0 && plainCurl(argText)) facts.plainFetch = true;
    return facts;
  }
  if (prog === "git") {
    const { sub, subIndex, opaque } = gitInvocation(words);
    // An unmodeled global flag or a GIT_* environment override can change what git does.
    if (opaque || step.variants[0].some(w => /^GIT_[A-Za-z0-9_]+=/.test(w.text))) return done("opaque", "run git with a global flag or environment that changes what it does");
    if (!sub) {
      if (writeTargets(step).length) return classifyWrite(done, writes, scratchOnly, writesOut);
      return done("look", "run git with no command");
    }
    // gitEffect looks at what follows the subcommand; start it at the subcommand even under -C.
    const effect = gitEffect(sub, subIndex !== undefined ? [words[0], ...words.slice(subIndex)] : words);
    // A plain fetch or ls-remote only asks the configured remote: no host shows on the command line —
    // unless the invocation can run something: a transport command (--upload-pack/--exec), an
    // ext::/fd:: transport, or a global option before the subcommand that reconfigures git.
    const subAt = subIndex ?? words.length; // unreachable when undefined: !sub returned above
    const fetchPlain = ["fetch", "ls-remote"].includes(sub)
      && !words.slice(subAt + 1).some((w) => /^--(upload-pack|exec)(=|$)/.test(w.text) || w.text.includes("::"))
      && !words.slice(1, subAt).some((w) => w.text === "-c" || /^--(config-env|exec-path)/.test(w.text));
    return done(effect === "look" && pathsOut.length ? "look-out" : effect, `git ${sub}`, fetchPlain ? { plainFetch: true } : {});
  }
  if (["npm", "yarn", "pnpm"].includes(prog)) {
    const sub = argText.find((a) => !a.startsWith("-"));
    if (!sub) return done("look", `run ${prog} with no command`);
    const effect = prog === "npm" ? NPM_EFFECT[sub] : ["add", "remove", "install", "link", "unlink", "dlx"].includes(sub) ? "system" : ["run", "test", "start", "exec"].includes(sub) ? "run" : ["publish", "login"].includes(sub) ? "send" : ["ls", "list", "why", "info", "outdated"].includes(sub) ? "fetch" : undefined;
    if (prog === "yarn" && !sub) return done("look", `run ${prog} with no command`);
    if (sub === "exec" || sub === "x" || sub === "dlx") {
      // These run a package's binary, downloading it first when the project doesn't have it.
      const name = argText[argText.indexOf(sub) + 1];
      return done("run", `run the package ${name ?? "binary"} with ${prog} ${sub}`, { runs: path.join(cwd, "package.json"), hosts: hostsOf(step), remoteCode: true });
    }
    if (sub === "run" || sub === "explore") {
      const name = argText[argText.indexOf(sub) + 1];
      return done("run", `run the project's "${name ?? sub}" script`, { runs: path.join(cwd, "package.json"), runTarget: name, hosts: hostsOf(step) });
    }
    return done(effect ?? "unknown", `${prog} ${sub}`, effect === "run" ? { runs: path.join(cwd, "package.json"), hosts: hostsOf(step) } : {});
  }
  if (prog === "gh" || prog === "glab") {
    const sub = argText.slice(0, 2).join(" ");
    if (/^(auth login|pr (create|merge|close|comment|review)|issue (create|comment|close|edit)|release (create|upload)|workflow (run|disable|enable)|api|repo fork|gist create|secret )/.test(sub)) return network(true);
    if (/^(pr |issue |repo |run |release |auth status|workflow (list|view)|gist |browse|search )/.test(sub)) return network(false);
    return done("unknown", `${prog} ${sub}`);
  }
  if (["aws", "gcloud", "az", "doctl", "hcloud", "flyctl", "fly", "vercel", "netlify", "heroku", "wrangler", "supabase", "firebase", "sentry-cli", "terraform", "tofu", "pulumi", "ansible", "ansible-playbook", "ansible-galaxy"].includes(prog)) {
    const verb = argText.join(" ");
    if (/\b(plan|output|state|validate|fmt|show|list|get|describe|status|logs?|version|help)\b/.test(verb)) return network(false);
    return network(true);
  }
  if (["docker", "podman"].includes(prog)) {
    if (argText[0] === "push" || argText[0] === "login") return network(true);
    if (["pull", "search", "inspect"].includes(argText[0] ?? "")) return network(false);
    return done("system", `run ${prog}`);
  }
  if (["pip", "pip3"].includes(prog)) {
    const sub = argText[0] ?? "";
    if (["list", "show", "freeze", "check"].includes(sub)) return done("look", `pip ${sub}`);
    if (["install", "uninstall", "download"].includes(sub)) return done("system", `pip ${sub}`);
    return done("unknown", `pip ${sub}`);
  }
  if (["chmod", "chown", "chgrp", "chattr", "setfacl"].includes(prog)) return done("system", `change file permissions with ${prog}`);
  if (SYSTEM_PROGRAMS.has(prog)) return done("system", `run ${prog} (system or privilege)`);

  // Interpreters run the file they're named; a program word that's a path runs that file. Where it really is comes
  // from the path checks (guard-paths.ts), which follow ~ and a literal cd; after a cd they couldn't follow, it's unknown.
  const script = INTERPRETERS.has(prog) ? argText.find((a) => !a.startsWith("-")) : undefined;
  const runPath = (word: string): Partial<EffectFacts> => {
    const ran = mine.find((t) => t.runs && !t.glob && t.text === word);
    return ran?.nameOnly ? { runs: word, runsUnknown: true } : { runs: ran?.abs ?? path.resolve(cwd, word) };
  };
  if (INTERPRETERS.has(prog)) {
    // `--version`/`--help` only print.
    if (argText.every((a) => a.startsWith("-")) && argText.some((a) => /^-(-)?(version|help|v|V)$/.test(a))) return done("look", `print ${prog}'s version or help`);
    // perl -pi -e, ruby -i: the files it is given are rewritten in place.
    if ((prog === "perl" || prog === "ruby") && argText.some((a) => /^-\w*i/.test(a))) return done("destroy", `change files in place with ${prog} -i`);
    // Literal code the guard has read in full (a code heredoc, or -c/-e with literal code) is run like a
    // script file the project holds. Code built at run time was already marked dynamic (opaque) above.
    // Inline code that prints the environment, or reads a key-like value from it, stays on the floor like env does.
    const hd = step.heredoc;
    const given = hd?.kind === "code" ? undefined : inlineCode(words);
    const code = hd?.kind === "code" ? hd.body : given?.literal ? given.code : undefined;
    if (code !== undefined && codeReadsEnvSecret(code)) return done("env-secret", `run inline code that reads environment values`, { envNames: ["*"] });
    if (hd?.kind === "code") return done("run", `run an inline ${hd.lang ?? prog} script (${hd.lines} line${hd.lines === 1 ? "" : "s"})`, { inline: hd.body, hosts: hostsOf(step) });
    if (given?.literal) return done("run", `run ${prog} on code written on the command line`, { inline: given.code, hosts: hostsOf(step) });
    if (argText.some((a) => /^-\w*[ce]\w*$/.test(a) || /^--(command|eval|exec|expression)/.test(a))) return done("opaque", `run ${prog} on code given on the command line`);
    // python -m pip install … installs packages, and python -m http.server serves this folder to the network.
    const mod = argText.includes("-m") ? argText[argText.indexOf("-m") + 1] : undefined;
    if (mod === "pip" || mod === "pip3") {
      const sub = argText[argText.indexOf("-m") + 2] ?? "";
      return done(["install", "uninstall", "download"].includes(sub) ? "system" : ["list", "show", "freeze", "check"].includes(sub) ? "look" : "unknown", `pip ${sub}`);
    }
    if (mod === "http.server") return done("send", `serve this folder to the network with ${prog} -m http.server`);
    // node --test runs the project's test files; with no script and no input it's an interactive prompt.
    if (!script && argText.some((a) => /^--test(=|$)/.test(a))) return done("run", `run ${prog} --test on the project's tests`, { hosts: hostsOf(step) });
    if (!script) return done("opaque", `run ${prog} interactively or from its input`);
    return done("run", `run ${prog} on ${script}`, { ...(script.includes("/") || /\.[a-z]+$/i.test(script) ? runPath(script) : {}), runTarget: path.basename(script), hosts: hostsOf(step) });
  }
  if (words[0] && words[0].text.includes("/") && !/^\/(usr\/)?(local\/)?(bin|sbin)\//.test(words[0].text))
    return done("run", `run the file ${words[0].text}`, { ...runPath(words[0].text), hosts: hostsOf(step) });
  if (RUN_PROGRAMS.has(prog)) {
    const sub = argText[0] ?? "";
    if (prog === "cargo" && ["install", "publish", "login"].includes(sub)) return done(sub === "install" ? "system" : "send", `cargo ${sub}`);
    if (prog === "go" && ["install", "get"].includes(sub)) return done("system", `go ${sub}`);
    if (prog === "go" && ["env", "version", "list", "doc"].includes(sub)) return done("look", `go ${sub}`);
    const named = argText.find((a) => !a.startsWith("-") && /[/.]/.test(a) && existsSync(path.resolve(cwd, a)));
    const target = ["make", "just"].includes(prog) ? argText.find((a) => !a.startsWith("-") && !a.includes("=")) : undefined;
    return done("run", `run ${prog}${named ? ` on ${named}` : ""}`, {
      runs: named ? path.resolve(cwd, named) : ["make"].includes(prog) ? path.join(cwd, "Makefile") : undefined,
      runTarget: target,
      hosts: hostsOf(step), remoteCode: REMOTE_RUNNERS.has(prog),
    });
  }

  // An inline jq filter is code: only a literal one, with no way to load more, may be called a look.
  if (prog === "jq") {
    const filter = jqInlineFilter(words);
    if (!filter || /\b(?:include|import|module|env|get_jq_origin)\b|\$ENV/.test(filter.text) || argText.slice(argText.indexOf(filter.text) + 1).some(a => a.startsWith("-") && a !== "-")) return done("opaque", "run a jq filter with unverified code or file options");
  }

  // Looking programs: only reads, with risky flags ruled out.
  if (prog === "sed") {
    if (argText.some((a) => /^-\w*i/.test(a) || /^--in-place(=|$)/.test(a))) {
      // sed -i edits project files like any in-place change — unless its script can run commands or
      // touch other files (e/w/W/r/R commands, s///e or s///w, or a script we could not read).
      const sed = sedArgs(argText);
      if (sed === undefined || sed.scripts.some(sedScriptUnsafe)) return done("destroy", "change files in place with a sed -i script that can run commands or touch other files");
      // The files it edits are its operands, exist or not — pathsOut only counts reads that exist.
      const filesOut = sed.files.some((f) => {
        const expanded = expandHome(f);
        // An operand still holding $ or ~ can't be resolved: where it lands is decided at run time.
        if (expanded.includes("$") || expanded.startsWith("~")) return true;
        return outside(path.isAbsolute(expanded) ? expanded : path.resolve(cwd, expanded));
      });
      return done(filesOut ? "change-out" : "change", "edit files in place with sed -i");
    }
    // Only "sed -n" is a proven looker; other forms can write through a "w" command.
    if (!argText.some((a) => a === "-n" || /^-\w*n/.test(a))) return done("unknown", "run sed (its script may write files)");
    if (argText.some((a) => /(^|\s|;)\s*[we]\s+\S/.test(a))) return done("unknown", "run sed (its script may write files or run commands)");
    return done(pathsOut.length ? "look-out" : "look", "print file lines with sed -n");
  }
  if (LOOK_PROGRAMS.has(prog)) {
    if (writeTargets(step).length) return classifyWrite(done, writes, scratchOnly, writesOut);
    if (argText.some((a) => RISKY_FLAGS.test(a))) return done("unknown", `run ${prog} with a flag that writes or runs`);
    if (prog === "tree" && argText.some((a) => a === "-o")) return done("unknown", "run tree with an output file");
    return done(pathsOut.length ? "look-out" : "look", pathsOut.length ? `look outside this folder (${pathsOut.map(show).join(", ").slice(0, 80)})` : `look with ${prog}`);
  }

  // Writing programs: tell a new path (change) from an existing one (destroy), and inside from outside.
  if (writes.length || ["mkdir", "touch", "cp", "mv", "install", "ln", "tee", "patch", "tar", "zip", "unzip", "7z", "gzip", "gunzip", "bzip2",
    "xz", "cpio", "truncate", "dd", "rename", "mmv", "shred", "sips", "convert", "mogrify", "ffmpeg", "pandoc", "jar", "ar", "ranlib"].includes(prog)) {
    if (prog === "tar") {
      const flagWord = argText.find((a) => /^-?[ctx]/.test(a)) ?? "";
      if (/x/.test(flagWord)) return done("destroy", "extract an archive, overwriting what is there");
      if (/t/.test(flagWord)) return done(pathsOut.length ? "look-out" : "look", "list an archive");
      const at = argText.indexOf(flagWord) + 1;
      const archive = /f/.test(flagWord) ? argText[at] : undefined;
      if (!archive || archive === "-") return done(pathsOut.length ? "look-out" : "look", "read files into an archive on standard output");
      return done(existsSync(realish(path.resolve(cwd, archive))) ? "destroy" : "change", `write the archive ${archive}`);
    }
    if (["rm", "rmdir", "unlink", "shred", "truncate", "dd", "wipefs"].includes(prog)) return done("destroy", `delete or overwrite ${mine.filter((t) => t.access === "write").map((t) => t.text).join(", ") || "files"}`);
    return classifyWrite(done, writes, scratchOnly, writesOut);
  }

  out.hosts = hostsOf(step);
  return out;
}

/** A writing step's effect: destroy onto an existing path, scratch under temp, change-out outside, else change. */
function classifyWrite(done: (e: Effect, why: string, x?: Partial<EffectFacts>) => EffectFacts, writes: TouchedPath[], scratchOnly: boolean, writesOut: string[]): EffectFacts {
  const names = writes.map((t) => t.text).join(", ");
  if (writes.some((t) => existsSync(realish(t.abs)))) return done("destroy", `change ${names}, which already exists`);
  if (scratchOnly) return done("scratch", `write ${names} under the temp folder`);
  if (writesOut.length) return done("change-out", `change ${writesOut.map(show).join(", ")} outside this folder`);
  return done("change", `change ${names || "files in this folder"}`);
}

/**
 * The fixed floor: what no checker, judge or saved answer may clear. Environment values and commands
 * built at run time always ask a person; so does moving local data (a file, an env value, a
 * substitution) to the network. A plain send that feeds on nothing local (git push) still asks, but
 * an approval or a checker may answer it.
 */
export function personOnly(f: EffectFacts): boolean {
  return f.effect === "env-secret" || f.effect === "opaque" || ((f.effect === "send" || f.effect === "fetch") && f.localInput);
}

/**
 * The floor steps a reviewer model may answer under the trusting dials (trust-the-model, dave-take-the-wheel):
 * environment names and commands built at run time that send nothing off this computer. Moving local data
 * or a secret value to the network stays a person's. A saved answer still never covers any floor step.
 */
export function reviewerMayClear(f: EffectFacts): boolean {
  return (f.effect === "env-secret" || f.effect === "opaque") && !f.network;
}

/** Script and target names that read like they ship something: deploy.sh, npm run release, make migrate. */
const DEPLOY_LIKE = /(^|[^a-z0-9])(deploy|release|publish|push|migrate)([^a-z0-9]|$)/i;

/**
 * The name a "run" step goes by when it looks like it deploys, releases, publishes, pushes or
 * migrates — the basename of the file it runs, or the npm/make-style target it names. Else undefined.
 */
export function deployLike(f: EffectFacts): string | undefined {
  return [f.runs === undefined ? undefined : path.basename(f.runs), f.runTarget]
    .find((name): name is string => name !== undefined && DEPLOY_LIKE.test(name));
}

/**
 * Does this "run" step only run code the project holds, on this machine ("projectCode" in guard.jsonc)?
 * Its tests, builds and scripts, or literal inline code the guard has read in full: yes, when what it
 * runs is inside the project, it writes nothing outside but scratch files, it names no host off this
 * machine (on its command line, or in its inline code), and its inline code names no place in your home
 * folder outside the project. Runners that download what they run (npx, uvx,
 * npm exec) never count. The guard can't see inside a script file, so this is a choice to trust the
 * project's own code, not a proof of what it does.
 */
export function projectRun(f: EffectFacts, cwd: string, dir: string | undefined): boolean {
  if (f.effect !== "run" || f.remoteCode || f.runsUnknown) return false;
  const project = realish(cwd);
  const within = (p: string, root: string) => atOrInside(realish(p), root);
  // The folder it runs in (after any cd) must be the project too: "cd /tmp/x && make" runs /tmp/x's Makefile.
  if (!dir || !within(dir, project)) return false;
  if (f.runs && !within(f.runs, project)) return false;
  const tmps = tempRoots();
  if ((f.writesOut ?? []).some((p) => !tmps.some((tmp) => within(p, tmp)))) return false;
  if (f.hosts.some((h) => !LOCAL_HOST.test(h))) return false;
  if (f.inline !== undefined && [...f.inline.matchAll(URL_HOSTS)].some((m) => !LOCAL_HOST.test(m[1]))) return false;
  if (f.inline !== undefined && homePathsOutside(f.inline, project, tmps).length) return false;
  return true;
}

/** Does this tool's name say it creates or sends something (an MCP create/send/delete/write tool)? */
export function sendsOffMachine(toolName: string): boolean {
  const name = toolName.replace(/^mcp__/, "");
  return /send|publish|push|post|upload|mail|message|comment|create|write|update|delete|remove|patch|put|notify|invite|share|tweet|reply|note/i.test(name);
}
