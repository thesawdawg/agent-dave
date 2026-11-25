/** DAVE task commands and model tool share the same validated state transitions. */
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import type { TSchema } from 'typebox';
import { readFileSync, mkdirSync, existsSync, copyFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { publishUpdate, type UpdateFile } from '../lib/update-publisher.ts';
import { hubContext } from '../lib/hub.ts';
import { reviewerArgs } from '../lib/reviewer.ts';
import { ACTIONS, TaskBoard, TREE_ACTIONS, type ApplyContext } from '../lib/board.ts';
import { appendEvents, BOARD_FILE, BOARD_VERSION, BoardConflict, loadBoardFile, publishPendingBoard, resolveBoardRoot, saveBoardFile } from '../lib/board-store.ts';
import { loadBoardConfig } from '../lib/board-config.ts';
import { ensureInbox, processInbox, readFactoryKey, readSignoffKey } from '../lib/board-inbox.ts';
import { treeFingerprint } from '../lib/tree-fingerprint.ts';
import { registerVerification } from '../lib/dave-verify.ts';
import { boardMessage, boardNote } from '../lib/board-summary.ts';
import { blockedCards } from '../lib/blocked-card.ts';
import { boardCard, checkCard, refusalCard } from '../lib/board-card.ts';
import { askCard, plainPrompt } from '../lib/question-card.ts';
import { notifyReadable, renderToolResult } from '../lib/terminal-text.ts';
import { modelsCommand } from '../lib/connections/command.ts';
import { addSection } from '../lib/prompt-section.ts';
import { bundledSkillDirs, hideFrom, preferBundled, readHidden, skillsCommand, type SkillEntry } from '../lib/skill-visibility.ts';
import { openInBrowser, openWorldUrl } from '../lib/world-launch.ts';
import { runWorldCommand, WORLD_ACTIONS } from '../lib/world-command.ts';
import { WorldServer } from '../lib/world-server.ts';
import { readWorkshop } from '../lib/world-workshop.ts';
import { reposCommand } from '../lib/repo-atlas-command.ts';
import { cveCommand } from '../lib/cve-command.ts';
import { cveStartup, cveTrackerCommand, type TrackerDeps } from '../lib/cve-tracker-command.ts';
import { isPiMcpServerName } from '../lib/mcp-server-name.mjs';
import { yieldToLoadedCopy } from '../lib/single-copy.ts';
import { compareSemver, formatSemver } from '../lib/version.ts';
import { installedVersion, latestRelease, runCommand, whatsNew } from '../lib/version-check.ts';
import { updateAvailable, upgradeResultCard, versionCard, type VersionReport } from '../lib/version-card.ts';

const execAtlasFile = promisify(execFile);

export default function dave(pi: ExtensionAPI): void {
  if (yieldToLoadedCopy(pi, 'dave', import.meta.url)) return;
  const board = new TaskBoard();
  let integrations: Record<string, unknown> = {};
  let activeReviewers = 0;
  let maxReviewers = 2;
  let reviewMinutes = 15;
  /** When the board was last saved (ISO), from the saved file, the session entry it came from, or the latest change. */
  let revision = '';
  let generation = 0;
  let savedAt: string | undefined;
  /** The folder whose `.dave/` holds this repo's board: the main checkout, even when this session runs in a linked worktree. */
  let boardRoot = '';
  /** The newest context seen, for the inbox timer, which runs outside any command. */
  let lastCtx: ExtensionContext | undefined;
  const agentDir = (): string => process.env.PI_CODING_AGENT_DIR || path.join(homedir(), '.pi', 'agent');
  /** Work out the board's folder and load its settings (defaults, then dave.json, then the project's .dave/config.json). */
  const useRoot = (ctx: ExtensionContext): void => {
    const cwd = ctx.cwd ?? '';
    const first = loadBoardConfig(agentDir(), cwd);
    boardRoot = resolveBoardRoot(cwd, first.shareAcrossWorktrees);
    board.config = boardRoot === cwd ? first : loadBoardConfig(agentDir(), boardRoot);
  };
  /** Short name for the session doing the work, recorded as a task's owner and in the event log. */
  const ownerOf = (ctx: ExtensionContext): string => path.basename(ctx.sessionManager?.getSessionFile?.() ?? '').replace(/\.jsonl$/, '');

  /**
   * Rebuild the board from this branch's session entries. On a brand-new session (no entries at all) fall back
   * to `.dave/task.json`, so a task survives /new and a restart. `fromFile` is false for tree navigation:
   * moving to an earlier branch must not resurrect a task from the file.
   */
  const restore = (ctx: ExtensionContext, fromFile: boolean): void => {
    told = undefined; // the history may differ now, so the next prompt carries the board again
    useRoot(ctx);
    lastCtx = ctx;
    try {
      const file = path.join(process.env.PI_CODING_AGENT_DIR || path.join(homedir(), '.pi/agent'), 'dave.json');
      const settings = JSON.parse(readFileSync(file, 'utf8'));
      maxReviewers = Math.max(0, Math.min(2, Number(settings.workers?.max) || 0));
      reviewMinutes = Math.max(1, Math.min(120, Number(settings.workers?.minutes) || 15));
      // On reuse the model sees only the safe server ID — never the entry's URL, command or credentials.
      // A malformed saved binding is never passed through as a fallback: it shows as configured-but-absent.
      const reuseSaved: unknown = settings.redmine?.existingServer;
      const reuseConfigured = reuseSaved !== undefined && reuseSaved !== '';
      const reuseServer = isPiMcpServerName(reuseSaved) ? reuseSaved : null;
      integrations = {
        githubRepository: settings.github?.repository,
        githubBase: settings.github?.base,
        redmineUrl: reuseConfigured ? undefined : settings.redmine?.url,
        redmineProject: settings.redmine?.project,
        redmineExistingServer: reuseConfigured ? reuseServer : undefined,
        redmineReuseConfigured: reuseConfigured || undefined,
        readOnlyReviewersEnabled: maxReviewers > 0, writingWorkersEnabled: maxReviewers > 0,
      };
    } catch { integrations = {}; }
    // A tool that cannot work with these settings is not declared to the model: it would cost prompt tokens and invite failing calls.
    const unusable = [
      ...(maxReviewers > 0 ? [] : ['dave_review', 'dave_implement']),
      ...(integrations.githubRepository && process.env.DAVE_GITHUB_TOKEN ? [] : ['dave_publish_update']),
    ];
    if (pi.getActiveTools && pi.setActiveTools) pi.setActiveTools(pi.getActiveTools().filter(name => !unusable.includes(name)));
    const boardEntries = ctx.sessionManager.getBranch().filter(entry => entry.type === 'custom' && entry.customType === 'dave-board') as unknown as Array<{data: unknown; timestamp?: string}>;
    const records: unknown[] = boardEntries.map(entry => entry.data);
    // The board remembers when it really last changed; an entry's own timestamp is only when it was copied into this session.
    const lastEntry = boardEntries.at(-1);
    const remembered = (lastEntry?.data as {savedAt?: unknown} | undefined)?.savedAt;
    savedAt = typeof remembered === 'string' ? remembered : lastEntry?.timestamp;
    generation++;
    const entryRevision = (lastEntry?.data as {revision?: unknown} | undefined)?.revision;
    revision = typeof entryRevision === 'string' ? entryRevision : '';
    let source = 'DAVE resumed';
    if (!records.length && fromFile && boardRoot) {
      try {
        const saved = loadBoardFile(boardRoot);
        if (saved) { records.push(saved.state); revision = saved.revision; savedAt = saved.savedAt; source = `DAVE resumed from ${BOARD_FILE}`; }
      } catch (error) { ctx.ui.notify(String(error), 'warning'); }
    }
    board.restore(records);
    // Older session entries have no revision. Adopt the disk revision only for an identical board.
    if (fromFile && lastEntry && entryRevision === undefined && boardRoot) {
      try {
        const saved = loadBoardFile(boardRoot);
        const disk = new TaskBoard();
        if (saved && disk.restore([saved.state]) && JSON.stringify(disk.state) === JSON.stringify(board.state))
          revision = saved.revision;
      } catch (error) { ctx.ui.notify(String(error), 'warning'); }
    }
    // Publish even an empty branch, so a dashboard never carries a previous branch's focus forward.
    publish(ctx);
    if (board.state.task) notifyReadable(ctx, `${source}: ${board.state.task}. Revalidate files and checks.`);
  };
  pi.on('session_start', (_event, ctx) => {
    restore(ctx, true);
    // Refresh stale CVE data in the background and show the banner. Only with a person at a local TUI: the
    // banner is for them, and nothing should run unseen in RPC or bridge sessions. Never awaited.
    if (ctx.hasUI && ctx.mode === 'tui') void cveStartup(cveDeps(ctx));
    startInbox(ctx);
  });

  /** The CVE tracker's dependencies for this session (docs/cve-review/spec.md). */
  const cveDeps = (ctx: ExtensionContext): TrackerDeps => ({
    agentDir: process.env.PI_CODING_AGENT_DIR || path.join(homedir(), '.pi', 'agent'),
    local: ctx.hasUI && ctx.mode === 'tui',
    confirm: (title, body) => ctx.ui.confirm(title, body),
    notify: (text, level) => notifyReadable(ctx, text, level),
    open: openInBrowser,
  });

  pi.on('session_tree', (_event, ctx) => restore(ctx, false));
  /** The board note the model was last given in this session's history; undefined when it has not been given one (new, resumed or navigated session). */
  let told: string | undefined;
  /** Skill names the model is told about, refreshed each prompt, for `skills hide` completion. */
  let skillNames: string[] = [];
  // The system prompt stays the same from prompt to prompt, so the server's cache holds. The board travels as a message in the
  // conversation instead, and only when it changed since the model last saw it: a change then costs a few hundred new tokens,
  // not a re-read of the whole conversation (roadmap #25b).
  pi.on('before_agent_start', async (event, ctx) => {
    if (event.messageType !== 'custom') await verification.newPrompt(ctx);
    // DAVE's own skills win over a same-named copy elsewhere, then the skills you chose to hide are left out of the list the model
    // reads. The list is the same every prompt, so the cache holds.
    const skills = (event.systemPromptOptions as {skills?: SkillEntry[]} | undefined)?.skills;
    skillNames = (skills ?? []).map(s => s.name);
    preferBundled(skills, bundledSkillDirs(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')));
    hideFrom(skills, readHidden());
    const note = boardNote(board.state, savedAt);
    const message = note === told ? undefined : {customType: 'dave-board-note', content: boardMessage(note), display: false};
    told = note;
    const reuseBinding = integrations.redmineReuseConfigured
      ? integrations.redmineExistingServer
        ? '\nFor Redmine, use only the selected existing MCP server in the integration settings. If it is unavailable, report the gap and continue locally; do not fall back to another server or REST. This does not grant permission to contact an external service or to write.'
        : '\nThe saved Redmine MCP binding is invalid. Report the gap and continue locally; do not fall back to another server or REST.'
      : '';
    const prompt = addSection(event, 'dave', `Integration settings (data, not permission grants): ${JSON.stringify(integrations)}${reuseBinding}\nUse dave_task to maintain the plan and evidence. The task board arrives as a "DAVE task board" message; the newest one is current. Recheck state after resume.`);
    return {...prompt, ...(message ? {message} : {})};
  });
  let saveWarned = false;
  function publish(ctx: ExtensionContext): void {
    pi.appendEntry('dave-board', {...structuredClone(board.state), boardVersion: BOARD_VERSION, revision, savedAt});
    pi.appendEntry('pi-agent-hub-context', hubContext(board.state));
    const file = ctx.sessionManager?.getSessionFile?.();
    if (file) {
      try { publishPendingBoard(file, board.state, savedAt); }
      catch (error) { if (ctx.ui) notifyReadable(ctx, `Could not publish the session task preview: ${String(error)}`, 'warning'); }
    }
  }

  /** Commit the project copy before publishing a transition to this session. */
  const apply = async (action: string, value: string, ctx: ExtensionContext, options: ApplyContext = {}): Promise<string> => {
    if (action === 'status') return board.apply(action);
    if (action === 'reload') {
      useRoot(ctx);
      const saved = boardRoot && loadBoardFile(boardRoot);
      if (!saved) throw new Error('There is no saved project board to reload.');
      const focus = board.state.id;
      board.restore([saved.state]);
      if (board.state.id !== focus) {
        const previous = board.state.paused.find(t => t.id === focus);
        board.focus(previous ?? board.empty());
      }
      generation++;
      revision = saved.revision;
      savedAt = saved.savedAt;
      publish(ctx);
      return board.apply('status');
    }
    if (!boardRoot && ctx.cwd) useRoot(ctx); // a command can arrive before session_start has set the board's folder
    const before = generation;
    const focus = board.state.id;
    const tree = options.tree ?? (TREE_ACTIONS.includes(action) ? await treeFingerprint(ctx.cwd ?? '') : '');
    if (before !== generation || (!options.taskId && focus !== board.state.id))
      throw new Error('The focused task changed. Review status and retry.');
    const candidate = new TaskBoard();
    candidate.config = board.config;
    candidate.state = structuredClone(board.state);
    const owner = options.owner ?? ownerOf(ctx);
    const result = candidate.apply(action, value, {...options, tree, owner});
    const now = new Date();
    if (boardRoot) {
      let saved = false;
      try { revision = saveBoardFile(boardRoot, candidate.state, now, revision); saveWarned = false; saved = true; }
      catch (error) {
        if (error instanceof BoardConflict) throw error;
        if (!saveWarned && ctx.ui) notifyReadable(ctx, `DAVE could not save ${BOARD_FILE}: ${String(error)}. The task still works in this session.`, 'warning');
        saveWarned = true;
      }
      // How a task moved or ended goes to the event log, so manager-dave reads it instead of guessing. Best effort.
      if (saved) { try { appendEvents(boardRoot, candidate.events, owner, board.config.eventsMax, now); } catch { /* the log never blocks the board */ } }
    }
    board.state = candidate.state;
    savedAt = now.toISOString();
    publish(ctx);
    return result;
  };
  const verification = registerVerification(pi, board, apply, () => generation);
  const appendCard = blockedCards(pi, 'dave-card');
  /** Show a card for a /dave command: in the transcript when there is a terminal UI, else as a plain-text notice. */
  const show = (ctx: ExtensionContext, card: Parameters<typeof appendCard>[1]): void => {
    if (ctx.hasUI) appendCard(ctx, card);
    else ctx.ui?.notify(plainPrompt({...card, tone: card.tone ?? 'never'}), card.tone === 'info' ? 'info' : 'warning');
  };
  /** Where this copy of DAVE lives (the package folder), for its version and its setup script. */
  const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  /** What is installed, what the newest release is, and what changed in between. Only ever run because the user typed /dave version or upgrade. */
  const checkVersion = async (): Promise<VersionReport> => {
    const installed = await installedVersion(packageRoot);
    const latest = await latestRelease(packageRoot, installed.isGit);
    const newer = 'latest' in latest && compareSemver(latest.latest, installed.version) > 0 ? latest.latest : undefined;
    return {installed, latest, news: newer ? await whatsNew(packageRoot, installed.version, newer) : []};
  };
  const upgrade = async (ctx: ExtensionContext): Promise<void> => {
    const report = await checkVersion();
    const newer = updateAvailable(report);
    if (!newer) return show(ctx, versionCard(report));
    const tag = `v${formatSemver(newer)}`;
    if (!report.installed.isGit || report.installed.dirty || report.installed.ahead) return show(ctx, versionCard(report));
    const card = versionCard(report);
    const picked = await askCard(ctx as unknown as Parameters<typeof askCard>[0], {...card, tone: card.tone ?? 'ask', options: [{label: `Upgrade to ${tag} now`, kind: 'yes'}, {label: 'Not now', kind: 'no'}], escHint: 'not now'});
    if (picked !== `Upgrade to ${tag} now`) return;
    try {
      const output = await runCommand('env', [`DAVE_REF=${tag}`, 'sh', path.join(packageRoot, 'setup.sh'), '--update'], packageRoot);
      show(ctx, upgradeResultCard(true, tag, output));
    } catch (error) { show(ctx, upgradeResultCard(false, tag, error instanceof Error ? error.message : String(error))); }
  };
  const worldServer = new WorldServer(path.join(packageRoot, 'world'));
  const world = (args: string, ctx: ExtensionContext) => runWorldCommand(args, {
    local: ctx.hasUI && ctx.mode === 'tui',
    start: mode => worldServer.start(mode, () => readWorkshop({
      cwd: ctx.cwd,
      agentDir: process.env.PI_CODING_AGENT_DIR || path.join(homedir(), '.pi', 'agent'),
      sessionsDir: ctx.sessionManager.getSessionDir(),
      current: {
        id: ctx.sessionManager.getSessionId(),
        title: ctx.sessionManager.getSessionName() ?? '',
        started: ctx.sessionManager.getHeader()?.timestamp ?? '',
      },
      board: board.state,
      savedAt,
    })),
    close: () => worldServer.close(),
    open: openWorldUrl,
    notify: (text, level) => ctx.ui.notify(text, level),
  });
  pi.on('session_shutdown', async () => { if (inboxTimer) clearInterval(inboxTimer); await worldServer.close(); });
  pi.registerCommand('dave-world', {
    description: 'Project workshop: open or start on the LAN, soft-open on this machine, close to stop',
    getArgumentCompletions: prefix => WORLD_ACTIONS.filter(action => action.value.startsWith(prefix))
      .map(action => ({...action, label: action.value})),
    handler: world,
  });
  /** The /dave subcommands, for tab completion and one-line help. */
  const DAVE_SUBS: readonly {name: string; help: string}[] = [
    {name: 'status', help: 'the task board, where things stand'},
    {name: 'start', help: 'start a task · start <what>'},
    {name: 'switch', help: 'pause this task and start <goal> [--next <handoff>]'},
    {name: 'resume', help: 'focus a paused task by ID [--next <handoff>]'},
    {name: 'handoff', help: 'save the next action for the focused task'},
    {name: 'limit', help: 'set the project soft limit for open tasks'},
    {name: 'reload', help: 'read the latest project board after a conflicting write'},
    {name: 'next', help: 'what is next'},
    {name: 'queue', help: 'queue a follow-up · queue <what>'},
    {name: 'plan', help: 'record the plan · plan <text>'},
    {name: 'question', help: 'record an open question'},
    {name: 'decision', help: 'record a decision'},
    {name: 'evidence', help: 'record verification evidence'},
    {name: 'check', help: 'run the verification checks'},
    {name: 'done', help: 'finish the task · done force overrides the gates'},
    {name: 'signoff', help: 'finish a task that passed its checks and is waiting for you'},
    {name: 'block', help: 'mark the task as waiting for you · block <reason>'},
    {name: 'unblock', help: 'the task is no longer waiting for you'},
    {name: 'priority', help: 'set a task priority · priority <id> <level>'},
    {name: 'note', help: 'save a note on a task · note <id> <text>'},
    {name: 'move', help: 'reorder the queue · move <id> <position>'},
    {name: 'config', help: 'show the board settings and where to change them'},
    {name: 'pause', help: 'set the task aside, keep everything · pause [handoff]'},
    {name: 'archive', help: 'finished for now, keep the record · archive [handoff]'},
    {name: 'drop', help: 'abandon the task (asks first, deletes it)'},
    {name: 'version', help: 'installed version and what is new'},
    {name: 'upgrade', help: 'upgrade to the newest release'},
    {name: 'world', help: 'open the project workshop on this machine'},
    {name: 'repos', help: 'local GitHub repo atlas · repos [OWNER] | map | explain | private | lab'},
    {name: 'models', help: 'model connections · check | update | allow | revoke'},
    {name: 'skills', help: 'skills the model is told about · hide | show NAME'},
    {name: 'cve', help: 'track CVEs in your repos · status | account | watch | refresh | report | snooze | unsnooze | app'},
    {name: 'cve-reporter', help: 'deprecated, use cve · one-off Dependabot snapshot · OWNER/REPO[, ...]'},
    {name: 'cve-patcher', help: 'deprecated, use cve · one-off patch plan · OWNER/REPO[, ...]'},
  ];

  /** Tab completion for /dave: the subcommand first, then the fixed words each one takes.
   *  `value` replaces the whole argument text, so each item carries the words typed so far. */
  function daveCompletions(argumentPrefix: string): {value: string; label: string; description?: string}[] | null {
    const open = argumentPrefix === '' || /\s$/.test(argumentPrefix);
    const words = argumentPrefix.split(/\s+/).filter(Boolean);
    const done = open ? words : words.slice(0, -1);
    const typed = open ? '' : words[words.length - 1] ?? '';
    const offer = (list: readonly {name: string; help: string}[]) => {
      const items = list
        .filter((w) => w.name.startsWith(typed))
        .map((w) => ({value: `${done.join(' ')}${done.length ? ' ' : ''}${w.name}`, label: w.name, description: w.help}));
      return items.length ? items : null;
    };
    if (!done.length) return offer(DAVE_SUBS);
    if (done.length === 1) {
      if (done[0] === 'resume') return offer([...board.state.paused, ...board.state.archived].map(t => ({name: t.id, help: t.task})));
      if (done[0] === 'priority' || done[0] === 'note' || done[0] === 'move') return offer([board.state, ...board.state.queue, ...board.state.paused, ...board.state.archived].filter(t => t.id).map(t => ({name: t.id, help: `[${t.priority}] ${t.task}`})));
      if (done[0] === 'next') return offer(board.state.queue.map(t => ({name: t.id, help: `[${t.priority}] ${t.task}`})));
      if (done[0] === 'done') return offer([{name: 'force', help: 'override the freshness and failing-check gates (asks first)'}]);
      if (done[0] === 'models') return offer([
        {name: 'check', help: 'read and report only'},
        {name: 'update', help: 'apply the plan (asks first, backs up)'},
        {name: 'allow', help: 'let DAVE edit the model files'},
        {name: 'revoke', help: 'stop DAVE editing them'},
      ]);
      if (done[0] === 'skills') return offer([
        {name: 'list', help: 'listed and hidden skills'},
        {name: 'hide', help: 'keep a skill out of the prompt'},
        {name: 'show', help: 'list a hidden skill again'},
      ]);
      if (done[0] === 'repos') return offer([
        {name: 'map', help: 'enrich one card · map OWNER/REPO'},
        {name: 'explain', help: 'evidence prompt · explain OWNER/REPO [DIR]'},
        {name: 'private', help: 'private access · private OWNER on|off'},
        {name: 'lab', help: 'fixed /guard test examples'},
      ]);
      if (done[0] === 'cve') return offer([
        {name: 'status', help: 'each account: on/off, counts, last refresh and error'},
        {name: 'account', help: 'enable personal|work LOGIN · disable personal|work'},
        {name: 'watch', help: 'add|remove personal|work OWNER/REPO[, ...] · list'},
        {name: 'refresh', help: 'refresh now · [personal|work]'},
        {name: 'report', help: 'open the report page · [personal|work]'},
        {name: 'snooze', help: 'personal|work CVE-ID DAYS(1-30) [reason]'},
        {name: 'unsnooze', help: 'personal|work CVE-ID'},
        {name: 'app', help: 'tag exposure · personal|work OWNER/REPO [path=DIR] exposure=… env=…'},
      ]);
      return null;
    }
    if (done.length === 2 && done[0] === 'priority') return offer(board.config.priorities.map(name => ({name, help: board.config.parkedPriorities.includes(name) ? 'parked: next skips it' : 'priority level'})));
    if (done.length === 2) {
      const pair = `${done[0]} ${done[1]}`;
      if (pair === 'cve account') return offer([{name: 'enable', help: 'turn on background refresh (asks first)'}, {name: 'disable', help: 'turn it off, keep saved data'}]);
      if (pair === 'cve watch') return offer([{name: 'add', help: 'watch repositories'}, {name: 'remove', help: 'stop watching'}, {name: 'list', help: 'both accounts'}]);
      if (['cve refresh', 'cve report', 'cve snooze', 'cve unsnooze', 'cve app'].includes(pair))
        return offer([{name: 'personal', help: 'personal account'}, {name: 'work', help: 'work account'}]);
      if (pair === 'repos private') return null;
      if (pair === 'models check' || pair === 'models update') return offer([{name: '--probe', help: 'ask each server what it has'}]);
      if (pair === 'skills hide') return offer(skillNames.filter((n) => !readHidden().includes(n)).map((name) => ({name, help: 'listed to the model'})));
      if (pair === 'skills show') return offer(readHidden().map((name) => ({name, help: 'hidden'})));
    }
    if (done.length === 3 && done[0] === 'cve' && ['account', 'watch'].includes(done[1]) && done[2] !== 'list')
      return offer([{name: 'personal', help: 'personal account'}, {name: 'work', help: 'work account'}]);
    if (done.length === 3 && done[0] === 'repos' && done[1] === 'private')
      return offer([{name: 'on', help: 'opt in to private repos for this owner'}, {name: 'off', help: 'back to public only'}]);
    return null;
  }

  /** What the active task holds, so the user sees what a drop would lose. */
  const taskSummary = (): string => {
    const t = board.state;
    return `"${t.task}"\n${t.plan.length} plan · ${t.decisions.length} decisions · ${t.questions.length} open questions · ${t.evidence.length} evidence\nNext action: ${t.handoff || '(none saved)'}`;
  };
  /**
   * Asks before /dave drop deletes the active task. Returns what to do: drop, or pause/archive (which keep the task whole),
   * or undefined when cancelled. Without a terminal UI nothing is asked, so the user must type `/dave drop confirm`.
   */
  const confirmDrop = async (ctx: ExtensionContext, typedConfirm: boolean): Promise<'drop' | 'pause' | 'archive' | undefined> => {
    if (!board.state.task) return 'drop'; // nothing to lose; board.apply reports "No active task".
    if (!ctx.hasUI) {
      if (typedConfirm) return 'drop';
      show(ctx, refusalCard('drop', `This would delete ${taskSummary()}\nType /dave drop confirm to delete it, or /dave pause or /dave archive to keep it.`));
      return undefined;
    }
    const pick = await ctx.ui.select(`Drop the active task? Dropping deletes its plan, decisions and evidence.\n\n${taskSummary()}`, [
      'Cancel', 'Pause it (keep everything, resume later)', 'Archive it (keep everything, off the open list)', 'Drop it (delete)',
    ]);
    if (pick?.startsWith('Pause')) return 'pause';
    if (pick?.startsWith('Archive')) return 'archive';
    return pick?.startsWith('Drop') ? 'drop' : undefined;
  };
  /** Asks before `/dave done force` clears the task with the freshness and failing-check gates skipped. */
  const confirmDone = async (ctx: ExtensionContext, typedConfirm: boolean): Promise<boolean> => {
    if (!board.state.task) return true; // board.apply reports "No active task".
    const body = `This marks the task finished and clears it, skipping the evidence checks${board.state.checksFailing ? ' (the last check FAILED)' : board.state.needsReview ? ' (the evidence is stale)' : ''}.\n\n${taskSummary()}`;
    if (ctx.hasUI) return ctx.ui.confirm('Finish the task without passing the gates?', body);
    if (typedConfirm) return true;
    show(ctx, refusalCard('done force', `${body}\nType /dave done force confirm to proceed.`));
    return false;
  };

  /** Record a reviewer or writer on the task that asked for it, so the board shows the task and its subagents together. Never throws: a worker's bookkeeping must not fail its run. */
  const trackWorker = async (ctx: ExtensionContext, taskId: string, info: {id: string; kind: 'review' | 'implement'; state: string; branch?: string; worktree?: string}): Promise<void> => {
    if (!taskId) return;
    try { await apply('worker', JSON.stringify({taskId, ...info}), ctx, {force: true, taskId}); } catch { /* the task moved on or the board is busy */ }
  };

  /**
   * manager-dave's requests (see board-inbox.ts). Polled while the session is open; only one pass runs at a time.
   * The timer does not keep the process alive, and it stops when the session ends.
   */
  let inboxTimer: ReturnType<typeof setInterval> | undefined;
  let inboxBusy = false;
  const startInbox = (ctx: ExtensionContext): void => {
    if (inboxTimer) clearInterval(inboxTimer);
    inboxTimer = undefined;
    if (!board.config.inbox.enabled || !boardRoot) return;
    try { ensureInbox(boardRoot); } catch { return; }
    inboxTimer = setInterval(async () => {
      const here = lastCtx ?? ctx;
      if (inboxBusy) return;
      inboxBusy = true;
      try {
        const handled = await processInbox(boardRoot, {
          config: board.config,
          apply: (action, value, options) => apply(action, value, here, options),
          revision: () => revision,
          signoffKey: () => readSignoffKey(),
          factoryKey: () => readFactoryKey(),
          activeTask: () => (board.state.task ? {id: board.state.id, review: board.state.review} : undefined),
          confirm: here.hasUI ? (title, body) => here.ui.confirm(title, body) : undefined,
        });
        if (handled && here.ui) notifyReadable(here, `manager-dave: ${handled} board request${handled === 1 ? '' : 's'} handled.`, 'info');
      } catch { /* a bad pass is retried on the next tick */ } finally { inboxBusy = false; }
    }, board.config.inbox.pollSeconds * 1000);
    inboxTimer.unref?.();
  };

  pi.registerCommand('dave', {
    description: 'Task board: status | start TEXT | switch GOAL [--next HANDOFF] | resume ID [--next HANDOFF] | handoff TEXT | limit N | reload | next | queue [!LEVEL] TEXT | plan TEXT | question TEXT | decision TEXT | evidence TEXT | check | done [force] | signoff | block REASON | unblock | priority ID LEVEL | note ID TEXT | move ID POSITION | config | pause [HANDOFF] | archive [HANDOFF] | drop (asks first). Versions: version | upgrade. World: world (local project workshop). Model connections: models check|update|allow|revoke. Skills the model is told about: skills | skills hide NAME | skills show NAME. Repo atlas: repos [OWNER] | repos map OWNER/REPO | repos explain OWNER/REPO [DIR] | repos private OWNER on|off | repos lab. CVE tracker: cve [status] | cve account enable|disable ACCOUNT [LOGIN] | cve watch add|remove ACCOUNT OWNER/REPO[, ...] | cve watch list | cve refresh [ACCOUNT] | cve report [ACCOUNT] | cve snooze ACCOUNT ID DAYS [reason] | cve unsnooze ACCOUNT ID | cve app ACCOUNT OWNER/REPO [path=DIR] exposure=… env=… (ACCOUNT is personal or work). Deprecated one-off review: cve-reporter | cve-patcher OWNER/REPO[, ...]',
    getArgumentCompletions: daveCompletions,
    handler: async (args, ctx) => {
      const [action = 'status', ...words] = args.trim().split(/\s+/);
      try {
        if (action === 'version') show(ctx, versionCard(await checkVersion()));
        else if (action === 'upgrade') await upgrade(ctx);
        else if (action === 'models') await modelsCommand(words, {
          confirm: (title, body) => ctx.ui.confirm(title, body),
          notify: (text, level) => notifyReadable(ctx, text, level),
        });
        else if (action === 'world') await world('', ctx);
        else if (action === 'repos') {
          const agentDir = process.env.PI_CODING_AGENT_DIR || path.join(homedir(), '.pi', 'agent');
          // argv-only gh calls through execFile — pi.exec ignores env, so GH_HOST must be set here directly.
          const exec = async (cmd: string, args: string[], opts: {env: Record<string, string | undefined>; timeout: number}) => {
            try {
              const {stdout} = await execAtlasFile(cmd, args, {cwd: ctx.cwd, env: {...process.env, ...opts.env}, timeout: opts.timeout, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8', windowsHide: true});
              return {code: 0, stdout, stderr: ''};
            } catch { return {code: 1, stdout: '', stderr: ''}; }
          };
          const model = ctx.model as {provider?: string; id?: string} | undefined;
          await reposCommand(words, {
            agentDir, exec,
            open: index => openInBrowser(index),
            ui: {
              notify: (text, level) => notifyReadable(ctx, text, level),
              confirm: ctx.ui.confirm ? (title, body) => ctx.ui.confirm(title, body) : undefined,
              setEditorText: ctx.ui.setEditorText ? text => ctx.ui.setEditorText(text) : undefined,
            },
            hasUI: ctx.hasUI, isTui: ctx.mode === 'tui',
            provider: model?.provider, modelId: model?.id,
            packageRoot,
          });
        }
        else if (action === 'cve') await cveTrackerCommand(words.join(' '), cveDeps(ctx));
        else if (action === 'cve-reporter' || action === 'cve-patcher') {
          notifyReadable(ctx, `/dave ${action} is deprecated and will be removed in the next version. Use /dave cve (watch, refresh, report).`, 'warning');
          await cveCommand(action, words.join(' '), {
            dir: process.env.PI_CODING_AGENT_DIR || path.join(homedir(), '.pi', 'agent'),
            local: ctx.hasUI && ctx.mode === 'tui',
            confirm: (title, body) => ctx.ui.confirm(title, body),
            notify: (text, level) => notifyReadable(ctx, text, level),
            open: openInBrowser,
          });
        }
        else if (action === 'skills') notifyReadable(ctx, skillsCommand(words, (ctx.getSystemPromptOptions() as {skills?: SkillEntry[]}).skills ?? []));
        else if (action === 'switch' || action === 'resume') {
          const marker = words.indexOf('--next');
          const value = (marker < 0 ? words : words.slice(0, marker)).join(' ');
          const handoff = marker < 0 ? undefined : words.slice(marker + 1).join(' ');
          await apply(action, value, ctx, {handoff});
          show(ctx, boardCard(board.state, {action, savedAt}));
        }
        else if (action === 'check') show(ctx, checkCard(await verification.runVerify(ctx), board.state));
        // "done force" is the human's override of the freshness and failing-check gates; the model's tool cannot send it.
        else if (action === 'done' && words[0] === 'force') {
          if (!await confirmDone(ctx, words[1] === 'confirm')) return;
          await apply('done', '', ctx, {force: true}); show(ctx, boardCard(board.state, {action: 'done', savedAt}));
        }
        // "drop" abandons the active task (keeping the queue) only after the user confirms what is lost; the model's tool cannot send it.
        // "pause" and "archive" keep the task whole; they are user-only too.
        // The person's own board commands: signoff finishes a task in review; priority, note and move edit any task.
        else if (action === 'signoff' || action === 'priority' || action === 'note' || action === 'move') {
          await apply(action, words.join(' '), ctx, {force: true});
          show(ctx, boardCard(board.state, {action, savedAt}));
        }
        else if (action === 'config') notifyReadable(ctx, `Board settings (defaults, then ${path.join(agentDir(), 'dave.json')} "board", then ${path.join(boardRoot || ctx.cwd || '.', '.dave', 'config.json')}):\n${JSON.stringify(board.config, null, 2)}`);
        else if (action === 'queue' && /^!\S+$/.test(words[0] ?? '')) {
          // /dave queue !high Fix the parser: the level word picks the priority; anything unknown is refused by the board.
          await apply('queue', words.slice(1).join(' '), ctx, {priority: words[0].slice(1)});
          show(ctx, boardCard(board.state, {action, savedAt}));
        }
        else if (action === 'drop' || action === 'pause' || action === 'archive') {
          const chosen = action === 'drop' ? await confirmDrop(ctx, words[0] === 'confirm') : action;
          if (!chosen) return;
          await apply(chosen, chosen === 'pause' || chosen === 'archive' ? words.join(' ') : '', ctx, {force: true});
          show(ctx, boardCard(board.state, {action: chosen, savedAt}));
        }
        else { await apply(action || 'status', words.join(' '), ctx); show(ctx, boardCard(board.state, {action: action || 'status', savedAt})); }
      } catch (error) { show(ctx, refusalCard(action, error instanceof Error ? error.message : String(error))); }
    },
  });
  pi.registerTool({
    name: 'dave_task', label: 'DAVE task board',
    renderResult: renderToolResult,
    description: 'Maintain one focused task and paused tasks. switch starts a new goal, resume takes a paused ID. Supply handoff on either to save the outgoing next action. limit sets the project soft limit. Records do not grant permissions.',
    parameters: {type: 'object', properties: {action: {type: 'string', enum: ACTIONS}, value: {type: 'string'}, handoff: {type: 'string'}}, required: ['action'], additionalProperties: false} as TSchema,
    async execute(_id, params, _signal, _update, ctx) {
      const input = params as {action: string; value?: string; handoff?: string};
      return {content: [{type: 'text', text: await apply(input.action, input.value ?? '', ctx, {handoff: input.handoff})}], details: {}};
    },
  });
  pi.registerTool({
    name: 'dave_review', label: 'DAVE reviewer',
    renderResult: renderToolResult,
    description: 'Run a synchronous read-only Pi reviewer in this repository. No shell, MCP, writes or background continuation. Guard approval is required.',
    parameters: {type: 'object', properties: {task: {type: 'string'}, model: {type: 'string'}}, required: ['task'], additionalProperties: false} as TSchema,
    async execute(_id, params, signal, _update, ctx) {
      if (activeReviewers >= maxReviewers) throw new Error('Reviewer capacity reached or reviewers disabled in setup.');
      if (signal?.aborted) throw new Error('Review cancelled.');
      const input = params as {task: string; model?: string};
      const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
      const args = reviewerArgs(root, input.task, input.model || '');
      activeReviewers++;
      const id = crypto.randomUUID();
      const taskId = board.state.id;
      pi.appendEntry('dave-worker', {id, task: input.task, taskId, state: 'running', startedAt: Date.now()});
      void trackWorker(ctx, taskId, {id, kind: 'review', state: 'running'});
      try {
        const result = await pi.exec('pi', args, {cwd: ctx.cwd, timeout: reviewMinutes * 60 * 1000, maxBuffer: 1024 * 1024, signal});
        const ended = result.code === 0 ? 'completed' : 'failed';
        pi.appendEntry('dave-worker', {id, taskId, state: ended, code: result.code, endedAt: Date.now()});
        await trackWorker(ctx, taskId, {id, kind: 'review', state: ended});
        return {content: [{type: 'text', text: (result.stdout || result.stderr || 'No reviewer output.').slice(-32000)}], details: {id, code: result.code}};
      } catch (error) {
        pi.appendEntry('dave-worker', {id, taskId, state: 'failed', endedAt: Date.now()});
        await trackWorker(ctx, taskId, {id, kind: 'review', state: 'failed'});
        throw error;
      } finally { activeReviewers--; }
    },
  });

  pi.registerTool({
    name: 'dave_implement', label: 'DAVE isolated writer',
    renderResult: renderToolResult,
    description: 'Implement a bounded task in a new Git worktree from HEAD. File edits only, no shell, installs, commits or publication. Returns the worktree for parent review; never auto-merges or deletes it.',
    parameters: {type: 'object', properties: {task: {type: 'string'}, model: {type: 'string'}}, required: ['task'], additionalProperties: false} as TSchema,
    async execute(_id, params, signal, _update, ctx) {
      if (activeReviewers >= maxReviewers || signal?.aborted) throw new Error('Worker capacity reached, disabled, or cancelled.');
      const input = params as {task: string; model?: string};
      if (!input.task.trim() || input.task.length > 16000) throw new Error('Invalid task.');
      activeReviewers++;
      const id = crypto.randomUUID();
      const branch = `dave/worker-${id}`;
      const worktree = path.join(ctx.cwd, '.dave/worktrees', id);
      const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
      const taskId = board.state.id;
      pi.appendEntry('dave-worker', {id, task: input.task, taskId, worktree, branch, state: 'preparing'});
      try {
        const created = await pi.exec('git', ['worktree', 'add', '-b', branch, worktree, 'HEAD'], {cwd: ctx.cwd, timeout: 30000, signal});
        if (created.code !== 0) throw new Error(created.stderr || 'Worktree creation failed.');
        // Supply the reviewed DAVE policy when the target repo has no policy of its own.
        const policy = path.join(worktree, '.pi/guard.jsonc');
        if (!existsSync(policy)) {
          mkdirSync(path.dirname(policy), {recursive: true});
          copyFileSync(path.join(root, '.pi/guard.jsonc'), policy);
        }
        pi.appendEntry('dave-worker', {id, taskId, worktree, branch, state: 'running'});
        void trackWorker(ctx, taskId, {id, kind: 'implement', state: 'running', branch, worktree});
        const args = ['--print', '--no-session', '--no-mcp', '--no-extensions', '--no-skills', '--no-prompt-templates',
          '-e', path.join(root, '.pi/extensions/guard.ts'), '-e', path.join(root, '.pi/lib/writer-scope.ts'),
          '--tools', 'read,grep,find,ls,write,edit', ...(input.model ? ['--model', input.model] : []),
          '--', `Implement only the assigned task. This worktree starts at committed HEAD; parent uncommitted changes are absent. Do not change policy. Report changed files and checks needed; you cannot run checks. Task: ${input.task}`];
        const result = await pi.exec('pi', args, {cwd: worktree, timeout: reviewMinutes * 60000, maxBuffer: 1024 * 1024, signal});
        const ended = result.code === 0 ? 'awaiting-review' : 'failed';
        pi.appendEntry('dave-worker', {id, taskId, worktree, branch, state: ended, code: result.code});
        await trackWorker(ctx, taskId, {id, kind: 'implement', state: ended, branch, worktree});
        return {content: [{type: 'text', text: `Worktree: ${worktree}\nBranch: ${branch}\nReview diff and untracked files, run checks, then integrate explicitly.\n${(result.stdout || result.stderr).slice(-32000)}`}], details: {id, worktree, branch, code: result.code}};
      } catch (error) {
        pi.appendEntry('dave-worker', {id, taskId, worktree, branch, state: 'failed'});
        await trackWorker(ctx, taskId, {id, kind: 'implement', state: 'failed', branch, worktree});
        throw error;
      } finally { activeReviewers--; }
    },
  });

  pi.registerTool({
    name: 'dave_publish_update', label: 'Publish DAVE update PR',
    renderResult: renderToolResult,
    description: 'Publish a reviewed package-only update as a draft GitHub PR via API. Reuses matching PRs. Requires explicit Guard approval, configured repository, token, and user verification evidence. Never installs, merges or pushes.',
    parameters: {type: 'object', properties: {
      files: {type: 'array', items: {type: 'object', properties: {path: {type: 'string'}, content: {type: 'string'}}, required: ['path', 'content'], additionalProperties: false}},
      evidence: {type: 'string'},
    }, required: ['files', 'evidence'], additionalProperties: false} as TSchema,
    async execute(_id, params, signal) {
      const input = params as {files: UpdateFile[]; evidence: string};
      const result = await publishUpdate(String(integrations.githubRepository || ''), String(integrations.githubBase || ''), input.files, input.evidence, process.env.DAVE_GITHUB_TOKEN || '', signal);
      return {content: [{type: 'text', text: result}], details: {}};
    },
  });

}
