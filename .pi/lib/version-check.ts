/**
 * What /dave version and /dave upgrade need from the outside world: the installed version (package.json plus git's view of
 * the copy), the newest release tag on GitHub, and what changed in between (CHANGELOG.md at that tag).
 *
 * Reading is by git, not by the GitHub API: `git ls-remote --tags` needs no token and no rate limit, and it works for any remote
 * the clone already uses. It never prompts for a password; a repo that wants one is reported as unreachable.
 * Everything here is a command the user typed (/dave version), never a background check.
 */
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { entriesBetween, formatSemver, latestVersion, parseSemver, type ChangelogEntry, type Semver } from "./version.ts";

/** Where DAVE comes from when the copy has no remote of its own to ask. */
export const DEFAULT_REMOTE = "git@github.com:thesawdawg/agent-dave";
const GIT_TIMEOUT_MS = 15_000;

/** Runs a command and returns its output, or rejects with the command's own error text. Replaceable in tests. */
export type Run = (command: string, args: string[], cwd: string) => Promise<string>;

export const runCommand: Run = (command, args, cwd) =>
  new Promise((resolve, reject) => {
    execFile(command, args, { cwd, encoding: "utf8", timeout: GIT_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes", LC_ALL: "C" } }, (error, stdout, stderr) => {
      if (error) reject(new Error((stderr || error.message).trim()));
      else resolve(stdout);
    });
  });

export interface Installed {
  version: Semver;
  /** "0.2.0", "0.2.0+4" (4 commits past its tag) or "0.2.0+4-dirty" (and uncommitted changes). */
  display: string;
  /** Commits past the release tag, 0 for a clean release. */
  ahead: number;
  dirty: boolean;
  isGit: boolean;
  root: string;
}

/** Read this copy's version. Never throws: without git it is just package.json's number. */
export async function installedVersion(root: string, run: Run = runCommand): Promise<Installed> {
  const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { version?: string };
  const version = parseSemver(pkg.version ?? "") ?? { major: 0, minor: 0, patch: 0 };
  let ahead = 0, dirty = false, isGit = false;
  try {
    // "v0.2.0-4-g1a2b3c4-dirty": the nearest tag, the commits since it, the commit, and a dirty tree.
    const described = (await run("git", ["describe", "--tags", "--match", "v[0-9]*", "--long", "--dirty"], root)).trim();
    const m = /-(\d+)-g[0-9a-f]+(-dirty)?$/.exec(described);
    isGit = true;
    ahead = m ? Number(m[1]) : 0;
    dirty = !!m?.[2];
  } catch {
    try { await run("git", ["rev-parse", "--git-dir"], root); isGit = true; dirty = (await run("git", ["status", "--porcelain"], root)).trim().length > 0; } catch { /* not a git copy */ }
  }
  const base = formatSemver(version);
  return { version, ahead, dirty, isGit, root, display: `${base}${ahead ? `+${ahead}` : ""}${dirty ? "-dirty" : ""}` };
}

export type Latest = { latest: Semver; remote: string } | { problem: string };

/** A sentence for why the tags couldn't be read, from git's own message. */
export function explainGitFailure(message: string): string {
  if (/could not read Username|Authentication failed|Repository not found|terminal prompts disabled|Permission denied|403|401/i.test(message)) {
    return "GitHub wants a login for this repository (it may be private), so I can't see its releases without one.";
  }
  if (/Could not resolve host|unable to access|Failed to connect|timed out|Network is unreachable|Connection refused/i.test(message)) return "I couldn't reach GitHub (offline, or the address is wrong).";
  return `git said: ${message.split("\n")[0].slice(0, 160)}`;
}

/** The newest release tag on the remote (the copy's own `origin`, else DAVE's GitHub address). */
export async function latestRelease(root: string, isGit: boolean, run: Run = runCommand): Promise<Latest> {
  let remote = DEFAULT_REMOTE;
  if (isGit) { try { remote = (await run("git", ["remote", "get-url", "origin"], root)).trim() || DEFAULT_REMOTE; } catch { /* no origin: use the default */ } }
  let out: string;
  try { out = await run("git", ["ls-remote", "--tags", "--refs", remote], root); } catch (error) { return { problem: explainGitFailure(error instanceof Error ? error.message : String(error)) }; }
  const latest = latestVersion(out.split("\n").map((l) => l.replace(/^.*refs\/tags\//, "")).filter((l) => /^v\d+\.\d+\.\d+$/.test(l)));
  return latest ? { latest, remote } : { problem: "The repository has no release tags yet." };
}

/** The CHANGELOG entries between this copy and `latest`, read from the tag. Empty when they can't be read (not a git copy, offline). */
export async function whatsNew(root: string, installed: Semver, latest: Semver, run: Run = runCommand): Promise<ChangelogEntry[]> {
  const tag = `v${formatSemver(latest)}`;
  try {
    await run("git", ["fetch", "--quiet", "--no-tags", "origin", `refs/tags/${tag}:refs/tags/${tag}`], root).catch(() => run("git", ["fetch", "--quiet", "--tags", "origin"], root));
    return entriesBetween(await run("git", ["show", `${tag}:CHANGELOG.md`], root), installed, latest);
  } catch {
    return [];
  }
}
