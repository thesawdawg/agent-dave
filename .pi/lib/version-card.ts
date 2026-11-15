/**
 * The cards behind /dave version and /dave upgrade. Built from plain data (what is installed, what the newest release is, what
 * the changelog says in between), so they can be tested without git or a network. Every badge is a word, not only a colour.
 */
import type { BlockedCard } from "./blocked-card.ts";
import type { CardRow } from "./question-card.ts";
import { compareSemver, entrySummary, formatSemver, type ChangelogEntry, type Semver } from "./version.ts";
import type { Installed, Latest } from "./version-check.ts";

export interface VersionReport { installed: Installed; latest: Latest; news: ChangelogEntry[] }

const v = (s: Semver) => `v${formatSemver(s)}`;
/** The bullet lines of an entry, without their commit hash: what a user would want to scan. */
const bullets = (body: string, max = 6): string => {
  const lines = body.split("\n").filter((l) => l.startsWith("- ")).map((l) => l.replace(/ \([0-9a-f]{7}\)$/, ""));
  return lines.slice(0, max).join("\n") + (lines.length > max ? `\n… ${lines.length - max} more` : "");
};

/** Is a newer release available? Only when the newest tag is known and ahead of this copy's version. */
export const updateAvailable = (r: VersionReport): Semver | undefined => ("latest" in r.latest && compareSemver(r.latest.latest, r.installed.version) > 0 ? r.latest.latest : undefined);

export function versionCard(r: VersionReport): BlockedCard {
  const { installed } = r;
  const mine: CardRow = { badge: "INSTALLED", tone: "info", text: `DAVE ${installed.display}`, sub: installed.isGit ? installed.root : `${installed.root} (not a git copy)` };
  const changes: CardRow[] = [
    ...(installed.ahead ? [{ badge: "AHEAD", tone: "warn" as const, text: `${installed.ahead} commit${installed.ahead === 1 ? "" : "s"} past the release tag`, sub: "This copy has work that isn't in a release." }] : []),
    ...(installed.dirty ? [{ badge: "EDITED", tone: "warn" as const, text: "This copy has uncommitted changes", sub: "An upgrade would have to move off them, so it won't run until they're committed or put aside." }] : []),
  ];
  if ("problem" in r.latest) {
    return { title: "DAVE · version", tone: "ask", lead: `DAVE ${installed.display} is installed. I couldn't check for a newer one.`,
      sections: [{ heading: "Installed", rows: [mine, ...changes] }, { heading: "Latest release", rows: [{ badge: "UNKNOWN", tone: "warn", text: r.latest.problem }] }],
      note: "I stopped there and tried nothing else. Run /dave version again once that is sorted out." };
  }
  const newer = updateAvailable(r);
  if (!newer) {
    const past = compareSemver(installed.version, r.latest.latest) > 0;
    return { title: "DAVE · version", tone: "info", lead: past ? `DAVE ${installed.display} is newer than the newest release.` : `DAVE ${installed.display} is the newest release.`,
      sections: [{ heading: "Versions", rows: [mine, { badge: past ? "RELEASED" : "LATEST", tone: past ? "muted" : "good", text: v(r.latest.latest), sub: past ? "The version here isn't tagged on GitHub yet." : r.latest.remote }, ...changes] }] };
  }
  const news: CardRow[] = r.news.map((e) => ({ badge: v(e.version), tone: "info" as const, label: e.date, text: entrySummary(e.body) || "(no summary written)", sub: bullets(e.body) || undefined }));
  return {
    title: "DAVE · update available", tone: "ask", lead: `DAVE ${installed.display} is installed; ${v(newer)} is available.`,
    sections: [
      { heading: "Versions", rows: [mine, { badge: "NEW", tone: "warn", text: v(newer), sub: r.latest.remote }, ...changes] },
      { heading: "What's new", rows: news.length ? news : [{ text: "The changelog for these versions couldn't be read from this copy." }] },
    ],
    note: "/dave upgrade installs it, after asking. Your settings, notes and model connection stay as they are.",
  };
}

/** The result of an upgrade attempt. */
export function upgradeResultCard(ok: boolean, version: string, output: string): BlockedCard {
  const text = output.replace(/\x1b\[[0-9;]*m/g, "").trim().split("\n").slice(-6).join("\n");
  return ok
    ? { title: "DAVE · upgraded", tone: "info", lead: `DAVE is now ${version}.`, sections: [{ heading: "Next", rows: [{ badge: "NOTE", tone: "info", text: "Restart pi, or type /reload, so the new version loads." }, ...(text ? [{ text }] : [])] }] }
    : { title: "DAVE · upgrade failed", tone: "never", lead: `DAVE was not upgraded to ${version}.`, sections: [{ heading: "What setup said", rows: [{ badge: "FAIL", tone: "bad", text: text || "no output" }] }], note: "Nothing was half-changed by this command. You can retry, or run: DAVE_REF=" + version + " ./setup.sh --update" };
}
