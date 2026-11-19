/**
 * `/dave repos` — the command flow behind Repo Atlas. Everything it touches goes through the deps the
 * extension injects: argv-only gh calls, anonymous HTTPS, the managed snapshot writer, the browser opener.
 * Human-typed slash commands only — nothing here runs on its own, and the agent gets no new shell ability.
 */
import {
  LAB_SCENARIOS, PRIVATE_MODEL_ADVICE, buildAtlas, explainRepo, httpsGet,
  loadPrivateAllowed, parseRepoRef, publishAtlas, publishPlaceholder, savePrivateAllowed, validDir,
  type ExecFn, type GetFn,
} from "./repo-atlas.ts";

export interface ReposDeps {
  agentDir: string;
  exec: ExecFn;
  get?: GetFn;
  open: (index: string) => Promise<boolean>;
  ui: {
    notify: (text: string, level: "info" | "warning") => void;
    confirm?: (title: string, body: string) => Promise<boolean>;
    setEditorText?: (text: string) => void;
  };
  hasUI: boolean;
  isTui: boolean;
  provider?: string;
  modelId?: string;
  packageRoot: string;
}

export const DEFAULT_OWNER = "thesawdawg";

export const REPOS_USAGE =
  "repos [OWNER] — local GitHub atlas · repos map OWNER/REPO — enrich one card · repos explain OWNER/REPO [DIR] — evidence prompt for this session · repos private OWNER on|off · repos lab";

function notice(deps: ReposDeps, text: string, warning = false): void {
  deps.ui.notify(text, warning ? "warning" : "info");
}

/** Publish a snapshot, then open it only from the TUI — everywhere else the path is reported. */
async function openAtlas(deps: ReposDeps, atlas: Parameters<typeof publishAtlas>[2]): Promise<void> {
  // The fetch was async — private access may have been revoked mid-run; never republish revoked data.
  if (atlas.scope === "private" && !loadPrivateAllowed(deps.agentDir).has(atlas.owner.toLowerCase())) {
    publishPlaceholder(deps.agentDir, atlas.owner);
    return notice(deps, `Private access for ${atlas.owner} was turned off while fetching — the snapshot was replaced with a public placeholder.`, true);
  }
  const made = publishAtlas(deps.packageRoot, deps.agentDir, atlas);
  const opened = deps.isTui ? await deps.open(made.index) : false;
  const privateN = atlas.repos.filter(r => r.visibility === "private").length;
  const summary = `${atlas.repos.length} repo${atlas.repos.length === 1 ? "" : "s"}${privateN ? ` (${privateN} private)` : ""}${atlas.truncated ? " — GitHub returned more; the snapshot is capped, not exhaustive" : ""}`;
  notice(deps, `repo atlas · ${summary}.\n${opened ? "Sent to your browser. If nothing appeared, open this file: " : "Open this file in a browser: "}${made.index}`);
}

export async function reposCommand(words: string[], deps: ReposDeps): Promise<void> {
  const [sub = "", ...rest] = words;
  const allowed = () => loadPrivateAllowed(deps.agentDir);
  const exec = deps.exec;
  const get = deps.get ?? httpsGet;

  if (sub === "lab") {
    if (rest.length) return notice(deps, `Use: /dave repos lab — ${REPOS_USAGE}`, true);
    const lines = ["Guard Lab — fixed examples through the same simulation as /guard test. Nothing here runs; paste one into Pi:",
      ...LAB_SCENARIOS.map(s => `· ${s.name} — ${s.note}\n  ${s.command}`)];
    notice(deps, lines.join("\n"));
    return;
  }

  if (sub === "private") {
    const [owner, onOff] = rest;
    if (rest.length !== 2 || !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner) || (onOff !== "on" && onOff !== "off"))
      return notice(deps, `Use: /dave repos private OWNER on|off — ${REPOS_USAGE}`, true);
    const alreadyOn = allowed().has(owner.toLowerCase());
    if (onOff === "off") {
      savePrivateAllowed(deps.agentDir, owner, false);
      // Always invalidate the managed snapshot — even if the flag was already off or the config was
      // malformed — so stale private data can never be left behind.
      publishPlaceholder(deps.agentDir, owner);
      return notice(deps, `Private access for ${owner} is OFF. The managed snapshot was replaced with a public placeholder — run /dave repos ${owner} to republish it. Browser tabs, copies or exports of an older page are not revoked.`);
    }
    if (alreadyOn) return notice(deps, `Private access for ${owner} is already ON — no change.`);
    if (!deps.hasUI || !deps.ui.confirm) return notice(deps, "Enabling private access needs an interactive UI — no change made.", true);
    const yes = await deps.ui.confirm(
      `Enable private repositories for ${owner}?`,
      `This lets /dave repos ${owner} include your private repositories and lets explain send their README/paths to a model — only after you confirm each one. ${PRIVATE_MODEL_ADVICE}`,
    );
    if (!yes) return notice(deps, `No change — ${owner} stays public-only.`);
    savePrivateAllowed(deps.agentDir, owner, true);
    return notice(deps, `Private access for ${owner} is ON. /dave repos ${owner} now includes private repositories; explain still asks before anything reaches a model.`);
  }

  if (sub === "explain") {
    if (rest.length < 1 || rest.length > 2) return notice(deps, `Use: /dave repos explain OWNER/REPO [TOP_LEVEL_DIR]`, true);
    const ref = parseRepoRef(rest[0] ?? "");
    if (!ref) return notice(deps, `Use: /dave repos explain OWNER/REPO [TOP_LEVEL_DIR]`, true);
    let dir = rest[1];
    if (dir !== undefined) { try { dir = decodeURIComponent(dir); } catch { return notice(deps, `Not a valid top-level folder name.`, true); } }
    // The decoded name is never echoed: it may contain control characters.
    if (dir !== undefined && !validDir(dir)) return notice(deps, `Not a valid top-level folder name.`, true);
    const out = await explainRepo({...ref, dir}, {
      exec, get,
      privateAllowed: owner => allowed().has(owner), // read fresh — never a cached snapshot
      hasUI: deps.hasUI, provider: deps.provider, modelId: deps.modelId,
      confirm: deps.ui.confirm ? text => deps.ui.confirm!("Send to the model?", text) : undefined,
      prefill: deps.isTui ? deps.ui.setEditorText : undefined,
    });
    if (!out.ok) return notice(deps, `explain · ${out.reason}`, true);
    if (deps.isTui && deps.ui.setEditorText) return notice(deps, `explain · prefilled the evidence prompt for ${ref.owner}/${ref.name}${dir ? ` (${dir}/)` : ""} into the editor — review it, then send.`);
    return notice(deps, `explain · paste this into a session:\n${out.text}`);
  }

  if (sub === "map") {
    const ref = rest.length === 1 ? parseRepoRef(rest[0]) : undefined;
    if (!ref) return notice(deps, `Use: /dave repos map OWNER/REPO`, true);
    const includePrivate = allowed().has(ref.owner.toLowerCase());
    const atlas = await buildAtlas(ref.owner, {exec, get, includePrivate, focus: ref.name});
    if (!atlas.repos.some(r => r.name === ref.name)) return notice(deps, `${ref.owner}/${ref.name} is not in the ${includePrivate ? "public+private" : "public"} catalog for ${ref.owner}.`, true);
    return openAtlas(deps, atlas);
  }

  const owner = sub || DEFAULT_OWNER;
  if (rest.length || !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner)) return notice(deps, `Use: /dave ${REPOS_USAGE}`, true);
  const includePrivate = allowed().has(owner.toLowerCase());
  const atlas = await buildAtlas(owner, {exec, get, includePrivate});
  return openAtlas(deps, atlas);
}
