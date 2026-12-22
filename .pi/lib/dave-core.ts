/** DAVE task commands and model tool share the same validated state transitions. */
import type { BeforeAgentStartEvent, ExtensionAPI, ExtensionCommandContext, ExtensionContext } from '@earendil-works/pi-coding-agent';
import type { TSchema } from 'typebox';
import { homedir } from 'node:os';
import path from 'node:path';
import { ACTIONS, TaskBoard, TREE_ACTIONS, type ApplyContext } from './board.ts';
import { appendEvents, BOARD_FILE, BOARD_VERSION, BoardConflict, loadBoardFile, resolveBoardRoot, saveBoardFile } from './board-store.ts';
import { runSetup, setupSections } from './dave-setup.ts';
import { loadBoardConfig } from './board-config.ts';
import { treeFingerprint } from './tree-fingerprint.ts';
import { registerVerification } from './dave-verify.ts';
import { boardMessage, boardNote } from './board-summary.ts';
import { blockedCards } from './blocked-card.ts';
import { boardCard, checkCard, overviewCard, refusalCard } from './board-card.ts';
import { plainPrompt } from './question-card.ts';
import { notifyReadable, renderToolResult } from './terminal-text.ts';
import { addSection } from './prompt-section.ts';
import { daveCommandGroups, registerDaveCommandRoot } from './dave-command-groups.ts';

type Subcommand = {name: string; help: string};

/** Both distributions use this board. Only the source installation supplies integrations. */
interface CoreOptions {
  checks: 'confirm' | 'guard';
  restore?: (ctx: ExtensionContext) => void;
  start?: (ctx: ExtensionContext) => void;
  startInbox?: (ctx: ExtensionContext) => void;
  publish?: (ctx: ExtensionContext, board: TaskBoard, savedAt?: string) => void;
  prompt?: (event: BeforeAgentStartEvent) => string;
  commands: Subcommand[];
  complete?: (words: string[]) => Subcommand[] | null;
  handle: (action: string, words: string[], ctx: ExtensionCommandContext) => Promise<void>;
}

export function registerCore(pi: ExtensionAPI, features: CoreOptions) {
  const board = new TaskBoard();
  /** When the board was last saved (ISO), from the saved file, the session entry it came from, or the latest change. */
  let revision = '';
  let generation = 0;
  let savedAt: string | undefined;
  /** The folder whose `.dave/` holds this repo's board: the main checkout, even when this session runs in a linked worktree. */
  let boardRoot = '';
  const agentDir = (): string => process.env.PI_CODING_AGENT_DIR || path.join(homedir(), '.pi', 'agent');
  /** Work out the board's folder and load its settings (defaults, then dave.json, then the project's .dave/config.json). */
  const useRoot = (ctx: ExtensionContext): void => {
    const cwd = ctx.cwd ?? '';
    const first = loadBoardConfig(agentDir(), cwd);
    boardRoot = resolveBoardRoot(cwd, first.shareAcrossWorktrees);
    const config = boardRoot === cwd ? first : loadBoardConfig(agentDir(), boardRoot);
    board.config = features.startInbox ? config : {...config, inbox: {...config.inbox, enabled: false, signoff: false}};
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
    features.restore?.(ctx);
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
    features.start?.(ctx);
    features.startInbox?.(ctx);
  });

  pi.on('session_tree', (_event, ctx) => restore(ctx, false));
  /** The board note the model was last given in this session's history; undefined when it has not been given one (new, resumed or navigated session). */
  let told: string | undefined;
  // The system prompt stays the same from prompt to prompt, so the server's cache holds. The board travels as a message in the
  // conversation instead, and only when it changed since the model last saw it: a change then costs a few hundred new tokens,
  // not a re-read of the whole conversation (roadmap #25b).
  pi.on('before_agent_start', async (event, ctx) => {
    if (event.messageType !== 'custom') await verification.newPrompt(ctx);
    const note = boardNote(board.state, savedAt);
    const message = note === told ? undefined : {customType: 'dave-board-note', content: boardMessage(note), display: false};
    told = note;
    const prompt = addSection(event, 'dave', `${features.prompt?.(event) ?? ''}Use dave_task to maintain the plan and evidence. The task board arrives as a "DAVE task board" message. The newest one is current. Recheck state after resume.`);
    return {...prompt, ...(message ? {message} : {})};
  });
  let saveWarned = false;
  function publish(ctx: ExtensionContext): void {
    pi.appendEntry('dave-board', {...structuredClone(board.state), boardVersion: BOARD_VERSION, revision, savedAt});
    features.publish?.(ctx, board, savedAt);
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
  const verification = registerVerification(pi, board, apply, () => generation, features.checks);
  const appendCard = blockedCards(pi, 'dave-card');
  /** Show a card for a /dave command: in the transcript when there is a terminal UI, else as a plain-text notice. */
  const show = (ctx: ExtensionContext, card: Parameters<typeof appendCard>[1]): void => {
    if (ctx.hasUI) appendCard(ctx, card);
    else ctx.ui?.notify(plainPrompt({...card, tone: card.tone ?? 'never'}), card.tone === 'info' ? 'info' : 'warning');
  };
  /** The /dave task subcommands, for tab completion and one-line help. */
  const TASK_SUBS: readonly Subcommand[] = [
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
  ];
  /** What /dave itself offers. Groups from other extensions are looked up late, once everything has loaded. */
  const rootCommands = (): Subcommand[] => [
    {name: 'task', help: 'the task board · start, plan, check, done and more'},
    {name: 'setup', help: 'open the setup dashboard or select a section'},
    ...Array.from(daveCommandGroups(pi), ([name, group]) => ({name, help: group.description ?? ''})),
    ...features.commands,
  ];

  /** What can follow the words already typed after /dave task. */
  const taskWords = ([action, ...rest]: string[]): readonly Subcommand[] => {
    if (!action) return TASK_SUBS;
    if (action === 'priority' && rest.length === 1) return board.config.priorities.map(name => ({name, help: board.config.parkedPriorities.includes(name) ? 'parked: next skips it' : 'priority level'}));
    if (rest.length) return [];
    const {state} = board;
    if (action === 'resume') return [...state.paused, ...state.archived].map(t => ({name: t.id, help: t.task}));
    if (action === 'priority' || action === 'note' || action === 'move') return [state, ...state.queue, ...state.paused, ...state.archived].filter(t => t.id).map(t => ({name: t.id, help: `[${t.priority}] ${t.task}`}));
    if (action === 'next') return state.queue.map(t => ({name: t.id, help: `[${t.priority}] ${t.task}`}));
    if (action === 'done') return [{name: 'force', help: 'override the freshness and failing-check gates (asks first)'}];
    return [];
  };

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
    if (!done.length) return offer(rootCommands());
    const group = daveCommandGroups(pi).get(done[0]);
    if (group) {
      const prefix = argumentPrefix.trimStart().replace(/^\S+\s+/, '');
      return group.getArgumentCompletions?.(prefix)?.map(item => ({
        ...item, value: `${done[0]} ${item.value}`,
      })) ?? null;
    }
    if (done[0] === 'task') return offer(taskWords(done.slice(1)));
    if (done[0] === 'setup' && done.length === 1) return offer(setupSections);
    return offer(features.complete?.(done) ?? []);
  }

  /** What the active task holds, so the user sees what a drop would lose. */
  const taskSummary = (): string => {
    const t = board.state;
    return `"${t.task}"\n${t.plan.length} plan · ${t.decisions.length} decisions · ${t.questions.length} open questions · ${t.evidence.length} evidence\nNext action: ${t.handoff || '(none saved)'}`;
  };
  /**
   * Asks before /dave task drop deletes the active task. Returns what to do: drop, or pause/archive (which keep the task whole),
   * or undefined when cancelled. Without a terminal UI nothing is asked, so the user must type `/dave task drop confirm`.
   */
  const confirmDrop = async (ctx: ExtensionContext, typedConfirm: boolean): Promise<'drop' | 'pause' | 'archive' | undefined> => {
    if (!board.state.task) return 'drop'; // nothing to lose; board.apply reports "No active task".
    if (!ctx.hasUI) {
      if (typedConfirm) return 'drop';
      show(ctx, refusalCard('drop', `This would delete ${taskSummary()}\nType /dave task drop confirm to delete it, or /dave task pause or /dave task archive to keep it.`));
      return undefined;
    }
    const pick = await ctx.ui.select(`Drop the active task? Dropping deletes its plan, decisions and evidence.\n\n${taskSummary()}`, [
      'Cancel', 'Pause it (keep everything, resume later)', 'Archive it (keep everything, off the open list)', 'Drop it (delete)',
    ]);
    if (pick?.startsWith('Pause')) return 'pause';
    if (pick?.startsWith('Archive')) return 'archive';
    return pick?.startsWith('Drop') ? 'drop' : undefined;
  };
  /** Asks before `/dave task done force` clears the task with the freshness and failing-check gates skipped. */
  const confirmDone = async (ctx: ExtensionContext, typedConfirm: boolean): Promise<boolean> => {
    if (!board.state.task) return true; // board.apply reports "No active task".
    const body = `This marks the task finished and clears it, skipping the evidence checks${board.state.checksFailing ? ' (the last check FAILED)' : board.state.needsReview ? ' (the evidence is stale)' : ''}.\n\n${taskSummary()}`;
    if (ctx.hasUI) return ctx.ui.confirm('Finish the task without passing the gates?', body);
    if (typedConfirm) return true;
    show(ctx, refusalCard('done force', `${body}\nType /dave task done force confirm to proceed.`));
    return false;
  };
  /** Run one /dave task command. No words shows the board. */
  const runTask = async ([action = 'status', ...words]: string[], ctx: ExtensionCommandContext): Promise<void> => {
    try {
      if (action === 'switch' || action === 'resume') {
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
        // /dave task queue !high Fix the parser: the level word picks the priority; anything unknown is refused by the board.
        await apply('queue', words.slice(1).join(' '), ctx, {priority: words[0].slice(1)});
        show(ctx, boardCard(board.state, {action, savedAt}));
      }
      else if (action === 'drop' || action === 'pause' || action === 'archive') {
        const chosen = action === 'drop' ? await confirmDrop(ctx, words[0] === 'confirm') : action;
        if (!chosen) return;
        await apply(chosen, chosen === 'pause' || chosen === 'archive' ? words.join(' ') : '', ctx, {force: true});
        show(ctx, boardCard(board.state, {action: chosen, savedAt}));
      }
      else { await apply(action, words.join(' '), ctx); show(ctx, boardCard(board.state, {action, savedAt})); }
    } catch (error) { show(ctx, refusalCard(action, error instanceof Error ? error.message : String(error))); }
  };
  registerDaveCommandRoot(pi);
  pi.registerCommand('dave', {
    description: 'DAVE setup, tasks, verification and extensions',
    getArgumentCompletions: daveCompletions,
    handler: async (args, ctx) => {
      const line = args.trim();
      const [action, ...words] = line.split(/\s+/);
      if (action === 'task') return runTask(words, ctx);
      try {
        const group = daveCommandGroups(pi).get(action);
        if (group) await group.handler(line.slice(action.length).trimStart(), ctx);
        else if (action === 'setup') await runSetup(pi, ctx, words, {
          board, root: boardRoot || ctx.cwd, checks: features.checks,
          apply: (action, value) => apply(action, value, ctx),
          show: action => show(ctx, boardCard(board.state, {action, savedAt})),
        });
        else if (features.commands.some(cmd => cmd.name === action)) await features.handle(action, words, ctx);
        else show(ctx, overviewCard(rootCommands(), action));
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

  return {board, apply, show, get savedAt() { return savedAt; }, get root() { return boardRoot; }, get revision() { return revision; }};
}
