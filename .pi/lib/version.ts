/**
 * DAVE's versioning rules, shared by the release script, the commit-message check and /dave version.
 *
 * Commits follow Conventional Commits ("feat(guard): ..."). A release is cut once per push of a stage: the highest bump among
 * the commits since the last tag decides the next version. feat = minor, fix and perf = patch, a breaking change = major (minor
 * while the version is still 0.x). Docs, chore, test and similar commits alone do not make a release. Pure: no files, no git.
 */

export type Semver = { major: number; minor: number; patch: number };
export type Bump = "major" | "minor" | "patch";
export interface Commit { hash: string; subject: string; body: string }
export interface Parsed { type: string; scope?: string; breaking: boolean; description: string }

export const TYPES = ["feat", "fix", "docs", "style", "refactor", "perf", "test", "build", "ci", "chore", "revert"] as const;
/** `type(scope)!: description`, the whole first line at most 100 characters. */
export const HEADER = new RegExp(`^(${TYPES.join("|")})(\\(([\\w./,-]+)\\))?(!)?: (\\S.{0,99})$`);
/** Messages git writes itself, which carry no type. */
export const GIT_GENERATED = /^(Merge |Revert "|fixup! |squash! |amend! )/;

export function parseSemver(text: string): Semver | undefined {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(text.trim());
  return m ? { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) } : undefined;
}
export const formatSemver = (v: Semver): string => `${v.major}.${v.minor}.${v.patch}`;
/** Negative when a is older than b. */
export const compareSemver = (a: Semver, b: Semver): number => a.major - b.major || a.minor - b.minor || a.patch - b.patch;

/** Read a commit's first line (and body, for a "BREAKING CHANGE:" footer). Undefined when it isn't in the format. */
export function parseCommit(subject: string, body = ""): Parsed | undefined {
  const m = HEADER.exec(subject.trim());
  if (!m) return undefined;
  return { type: m[1], scope: m[3], breaking: !!m[4] || /^BREAKING[ -]CHANGE:/m.test(body), description: m[5] };
}

/** The first problem with a commit message, in a sentence, or undefined when it is fine. */
export function commitProblem(message: string): string | undefined {
  const first = message.split("\n").find((l) => l.trim() && !l.startsWith("#"))?.trimEnd();
  if (!first) return "the message is empty";
  if (GIT_GENERATED.test(first)) return undefined;
  if (HEADER.test(first)) return undefined;
  const type = /^(\w+)(\([^)]*\))?!?:/.exec(first)?.[1];
  if (type && !(TYPES as readonly string[]).includes(type)) return `"${type}" isn't a commit type (use ${TYPES.join(", ")})`;
  if (/^\w+(\([^)]*\))?!?:\S/.test(first)) return 'put a space after the colon: "type(scope): description"';
  if (type && /^\w+(\([\w./,-]+\))?!?: \S/.test(first)) return "the description is too long (100 characters at most); put detail in the body";
  return 'start with a type: "type(scope): description", for example "fix(guard): stop asking twice"';
}

/**
 * The bump a set of commits calls for, or undefined when none of them changes what a user gets. While the version is 0.x a
 * breaking change bumps the minor, as semver allows; from 1.0.0 it bumps the major.
 */
export function bumpFor(commits: Commit[], current: Semver): Bump | undefined {
  let bump: Bump | undefined;
  for (const c of commits) {
    const p = parseCommit(c.subject, c.body);
    if (!p || (p.type === "chore" && p.scope === "release")) continue;
    const this_: Bump | undefined = p.breaking ? (current.major === 0 ? "minor" : "major") : p.type === "feat" ? "minor" : p.type === "fix" || p.type === "perf" ? "patch" : undefined;
    if (this_ === "major" || (this_ === "minor" && bump !== "major") || (this_ === "patch" && !bump)) bump = this_;
  }
  return bump;
}

export function nextVersion(v: Semver, bump: Bump): Semver {
  return bump === "major" ? { major: v.major + 1, minor: 0, patch: 0 } : bump === "minor" ? { major: v.major, minor: v.minor + 1, patch: 0 } : { ...v, patch: v.patch + 1 };
}

/** The highest stable version among tag names (v1.2.3 and 1.2.3 both count; anything else is ignored). */
export function latestVersion(tags: string[]): Semver | undefined {
  return tags.map(parseSemver).filter((v): v is Semver => !!v).sort(compareSemver).at(-1);
}

const SECTIONS: [heading: string, test: (p: Parsed) => boolean][] = [
  ["Breaking changes", (p) => p.breaking],
  ["Features", (p) => p.type === "feat"],
  ["Fixes", (p) => p.type === "fix"],
  ["Performance", (p) => p.type === "perf"],
];

/** One CHANGELOG.md entry: the version, an optional written summary of what changed and why it matters, then the commits by kind. */
export function changelogEntry(version: Semver, date: string, commits: Commit[], summary = ""): string {
  const parsed = commits.map((c) => ({ c, p: parseCommit(c.subject, c.body) })).filter((x): x is { c: Commit; p: Parsed } => !!x.p && !(x.p.type === "chore" && x.p.scope === "release"));
  const out = [`## [${formatSemver(version)}] - ${date}`, ""];
  if (summary.trim()) out.push(summary.trim(), "");
  const listed = new Set<string>();
  for (const [heading, test] of SECTIONS) {
    const rows = parsed.filter(({ p, c }) => test(p) && !listed.has(c.hash));
    if (!rows.length) continue;
    out.push(`### ${heading}`, "");
    for (const { c, p } of rows) { listed.add(c.hash); out.push(`- ${p.scope ? `**${p.scope}:** ` : ""}${p.description} (${c.hash.slice(0, 7)})`); }
    out.push("");
  }
  const other = parsed.length - listed.size;
  if (other > 0) out.push(`Also ${other} documentation, test or maintenance change${other === 1 ? "" : "s"}.`, "");
  return out.join("\n").trimEnd() + "\n";
}

export interface ChangelogEntry { version: Semver; date: string; body: string }

/** The entries of a CHANGELOG.md newer than `installed` and no newer than `latest` (default: all newer), newest first. */
export function entriesBetween(changelog: string, installed: Semver, latest?: Semver): ChangelogEntry[] {
  const parts = changelog.split(/^(?=## \[)/m);
  const out: ChangelogEntry[] = [];
  for (const part of parts) {
    const m = /^## \[(\d+\.\d+\.\d+)\](?: - (\S+))?\s*\n/.exec(part);
    const version = m && parseSemver(m[1]);
    if (!m || !version || compareSemver(version, installed) <= 0 || (latest && compareSemver(version, latest) > 0)) continue;
    out.push({ version, date: m[2] ?? "", body: part.slice(m[0].length).trim() });
  }
  return out.sort((a, b) => compareSemver(b.version, a.version));
}

/** The written summary at the top of an entry: everything before its first "###" heading. */
export const entrySummary = (body: string): string => body.split(/^### /m)[0].trim();
