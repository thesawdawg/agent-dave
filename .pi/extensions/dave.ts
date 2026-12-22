/** Source installation of DAVE, with all integrations enabled. */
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
import { registerCore } from '../lib/dave-core.ts';
import { publishPendingBoard } from '../lib/board-store.ts';
import { ensureInbox, processInbox, readFactoryKey, readSignoffKey } from '../lib/board-inbox.ts';
import { askCard } from '../lib/question-card.ts';
import { notifyReadable, renderToolResult } from '../lib/terminal-text.ts';
import { modelsCommand } from '../lib/connections/command.ts';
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
  let integrations: Record<string, unknown> = {};
  let activeReviewers = 0;
  let maxReviewers = 2;
  let reviewMinutes = 15;
  /** The newest context seen, for the inbox timer, which runs outside any command. */
  let lastCtx: ExtensionContext | undefined;
  /** The CVE tracker's dependencies for this session (docs/cve-review/spec.md). */
  const cveDeps = (ctx: ExtensionContext): TrackerDeps => ({
    agentDir: process.env.PI_CODING_AGENT_DIR || path.join(homedir(), '.pi', 'agent'),
    local: ctx.hasUI && ctx.mode === 'tui',
    confirm: (title, body) => ctx.ui.confirm(title, body),
    notify: (text, level) => notifyReadable(ctx, text, level),
    open: openInBrowser,
  });

  /** Skill names the model is told about, refreshed each prompt, for `skills hide` completion. */
  let skillNames: string[] = [];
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
      savedAt: core.savedAt,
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
    if (!board.config.inbox.enabled || !core.root) return;
    try { ensureInbox(core.root); } catch { return; }
    inboxTimer = setInterval(async () => {
      const here = lastCtx ?? ctx;
      if (inboxBusy) return;
      inboxBusy = true;
      try {
        const handled = await processInbox(core.root, {
          config: board.config,
          apply: (action, value, options) => apply(action, value, here, options),
          revision: () => core.revision,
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

  const core = registerCore(pi, {
    checks: 'guard',
    restore(ctx) {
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
    },
    start(ctx) {
      // Refresh stale CVE data in the background and show the banner. Only with a person at a local TUI: the
      // banner is for them, and nothing should run unseen in RPC or bridge sessions. Never awaited.
      if (ctx.hasUI && ctx.mode === 'tui') void cveStartup(cveDeps(ctx));
    },
    startInbox,
    publish(ctx, board, savedAt) {
      pi.appendEntry('pi-agent-hub-context', hubContext(board.state));
      const file = ctx.sessionManager?.getSessionFile?.();
      if (file) {
        try { publishPendingBoard(file, board.state, savedAt); }
        catch (error) { if (ctx.ui) notifyReadable(ctx, `Could not publish the session task preview: ${String(error)}`, 'warning'); }
      }
    },
    prompt(event) {
      // DAVE's own skills win over a same-named copy elsewhere, then the skills you chose to hide are left out of the list the model
      // reads. The list is the same every prompt, so the cache holds.
      const skills = (event.systemPromptOptions as {skills?: SkillEntry[]} | undefined)?.skills;
      skillNames = (skills ?? []).map(s => s.name);
      preferBundled(skills, bundledSkillDirs(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')));
      hideFrom(skills, readHidden());
      const reuseBinding = integrations.redmineReuseConfigured
        ? integrations.redmineExistingServer
          ? '\nFor Redmine, use only the selected existing MCP server in the integration settings. If it is unavailable, report the gap and continue locally; do not fall back to another server or REST. This does not grant permission to contact an external service or to write.'
          : '\nThe saved Redmine MCP binding is invalid. Report the gap and continue locally; do not fall back to another server or REST.'
        : '';
      return `Integration settings (data, not permission grants): ${JSON.stringify(integrations)}${reuseBinding}\n`;
    },
    commands: [
      {name: 'version', help: 'installed version and what is new'},
      {name: 'upgrade', help: 'upgrade to the newest release'},
      {name: 'world', help: 'open the project workshop on this machine'},
      {name: 'repos', help: 'local GitHub repo atlas · repos [OWNER] | map | explain | private | lab'},
      {name: 'models', help: 'model connections · check | update | allow | revoke'},
      {name: 'skills', help: 'skills the model is told about · hide | show NAME'},
      {name: 'cve', help: 'track CVEs in your repos · status | account | watch | refresh | report | snooze | unsnooze | app'},
      {name: 'cve-reporter', help: 'deprecated, use cve · one-off Dependabot snapshot · OWNER/REPO[, ...]'},
      {name: 'cve-patcher', help: 'deprecated, use cve · one-off patch plan · OWNER/REPO[, ...]'},
    ],
    complete(done) {
      if (done.length === 1) {
        if (done[0] === 'models') return [
          {name: 'check', help: 'read and report only'},
          {name: 'update', help: 'apply the plan (asks first, backs up)'},
          {name: 'allow', help: 'let DAVE edit the model files'},
          {name: 'revoke', help: 'stop DAVE editing them'},
        ];
        if (done[0] === 'skills') return [
          {name: 'list', help: 'listed and hidden skills'},
          {name: 'hide', help: 'keep a skill out of the prompt'},
          {name: 'show', help: 'list a hidden skill again'},
        ];
        if (done[0] === 'repos') return [
          {name: 'map', help: 'enrich one card · map OWNER/REPO'},
          {name: 'explain', help: 'evidence prompt · explain OWNER/REPO [DIR]'},
          {name: 'private', help: 'private access · private OWNER on|off'},
          {name: 'lab', help: 'fixed /guard test examples'},
        ];
        if (done[0] === 'cve') return [
          {name: 'status', help: 'each account: on/off, counts, last refresh and error'},
          {name: 'account', help: 'enable personal|work LOGIN · disable personal|work'},
          {name: 'watch', help: 'add|remove personal|work OWNER/REPO[, ...] · list'},
          {name: 'refresh', help: 'refresh now · [personal|work]'},
          {name: 'report', help: 'open the report page · [personal|work]'},
          {name: 'snooze', help: 'personal|work CVE-ID DAYS(1-30) [reason]'},
          {name: 'unsnooze', help: 'personal|work CVE-ID'},
          {name: 'app', help: 'tag exposure · personal|work OWNER/REPO [path=DIR] exposure=… env=…'},
        ];
        return null;
      }
      if (done.length === 2) {
        const pair = `${done[0]} ${done[1]}`;
        if (pair === 'cve account') return [{name: 'enable', help: 'turn on background refresh (asks first)'}, {name: 'disable', help: 'turn it off, keep saved data'}];
        if (pair === 'cve watch') return [{name: 'add', help: 'watch repositories'}, {name: 'remove', help: 'stop watching'}, {name: 'list', help: 'both accounts'}];
        if (['cve refresh', 'cve report', 'cve snooze', 'cve unsnooze', 'cve app'].includes(pair))
          return [{name: 'personal', help: 'personal account'}, {name: 'work', help: 'work account'}];
        if (pair === 'repos private') return null;
        if (pair === 'models check' || pair === 'models update') return [{name: '--probe', help: 'ask each server what it has'}];
        if (pair === 'skills hide') return skillNames.filter((n) => !readHidden().includes(n)).map((name) => ({name, help: 'listed to the model'}));
        if (pair === 'skills show') return readHidden().map((name) => ({name, help: 'hidden'}));
      }
      if (done.length === 3 && done[0] === 'cve' && ['account', 'watch'].includes(done[1]) && done[2] !== 'list')
        return [{name: 'personal', help: 'personal account'}, {name: 'work', help: 'work account'}];
      if (done.length === 3 && done[0] === 'repos' && done[1] === 'private')
        return [{name: 'on', help: 'opt in to private repos for this owner'}, {name: 'off', help: 'back to public only'}];
      return null;
    },
    async handle(action, words, ctx) {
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
    },
  });
  const {board, apply, show} = core;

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
