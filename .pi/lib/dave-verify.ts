/**
 * DAVE's verification wiring for pi: the `dave_check` tool, the after-edit check, and the stop gate.
 *
 *  - dave_check / `/dave task check` runs the profile's "verify" commands (.pi/checks.json) itself and records each
 *    result as board evidence, stamped with the working-tree fingerprint. DAVE ran it; the model did not just say so.
 *  - After an edit or write, the profile's "afterEdit" commands run, and a failure is appended to the tool
 *    result so the model sees it at once. A pass adds nothing, to keep the context small.
 *  - Stop gate: when the model is about to stop with a task active, files changed *during this prompt*, and the
 *    evidence is missing, stale or failing, it is told once per prompt and gets one more turn. A prompt that
 *    changed nothing (a question about an old task) is never nagged.
 */
import type {ExtensionAPI, ExtensionContext} from '@earendil-works/pi-coding-agent';
import type {TSchema} from 'typebox';
import type {ApplyContext, TaskBoard} from './board.ts';
import {evidenceLine, loadProfile, passed, runCheck, type CheckResult, type Profile} from './checks.ts';
import {evidenceStatus} from './board-summary.ts';
import {treeFingerprint} from './tree-fingerprint.ts';
import {renderTerminalText, renderToolResult, textOf} from './terminal-text.ts';
import {visible} from './visible.ts';

/** Tools whose successful result means files may have changed. */
const EDIT_TOOLS: ReadonlySet<string> = new Set(['write', 'edit', 'multiedit']);

/** Records one board action (stamping the tree, saving the board); supplied by dave.ts. */
export type RecordAction = (action: string, value: string, ctx: ExtensionContext, options?: ApplyContext) => Promise<string>;

export type Verification = {
  /** Run the verify checks and record evidence. Throws a plain sentence when it cannot. */
  runVerify: (ctx: ExtensionContext, signal?: AbortSignal) => Promise<string>;
  /** Call at the start of every user prompt: remembers the files as they are, so the stop gate judges this prompt only. */
  newPrompt: (ctx: ExtensionContext) => Promise<void>;
};

/** A check result as the model should read it: the line, plus output when it did not pass. */
function describe(result: CheckResult): string {
  return passed(result) ? `PASS ${evidenceLine(result)}` : `FAIL ${evidenceLine(result)}\n${result.output}`;
}

/** Load the profile or explain, in one sentence, why there is none. */
function requireProfile(ctx: ExtensionContext): Profile {
  if (!ctx.cwd) throw new Error('There is no working folder to run checks in.');
  const {profile, problem} = loadProfile(ctx.cwd);
  if (problem) throw new Error(problem);
  if (!profile) throw new Error('There is no .pi/checks.json. Ask the user to add one; changes to it need their approval.');
  return profile;
}

export function registerVerification(pi: ExtensionAPI, board: TaskBoard, record: RecordAction, generation: () => number, checks: 'confirm' | 'guard'): Verification {
  pi.registerMessageRenderer('dave-stop-gate', (message, {outputPad}, theme) =>
    renderTerminalText(`[dave-stop-gate]\n\n${textOf(message.content)}`, theme, 'text', outputPad));
  let nudged = false;
  /** Fingerprint of the files when the current prompt began ('' = unknown or no task then). */
  let runStartTree = '';
  let queue: Promise<unknown> = Promise.resolve();

  const runVerify = async (ctx: ExtensionContext, signal?: AbortSignal): Promise<string> => {
    const profile = requireProfile(ctx);
    if (!profile.verify.length) throw new Error('.pi/checks.json has no "verify" checks. Ask the user to add them.');
    if (!board.state.task) throw new Error('No active task. Use dave_task start first, so the results have somewhere to be recorded.');
    const taskId = board.state.id;
    const branch = generation();
    // Standalone Core cannot assume Guard protects the project's checks file.
    // Show the exact argument arrays and execute only this in-memory snapshot.
    if (checks === 'confirm') {
      const commands = profile.verify.map(check => JSON.stringify(check.argv)).join('\n');
      const body = visible(`Run in ${JSON.stringify(ctx.cwd)} with your account permissions? Check output can reach your model.\n\n${commands}`);
      if (!ctx.hasUI || !await ctx.ui.confirm('Run project checks?', body))
        throw new Error('Project checks require interactive approval. Use /dave task check in Pi.');
      if (generation() !== branch || board.state.id !== taskId) throw new Error('The task changed. Review status and retry.');
    }
    const tree = await treeFingerprint(ctx.cwd);
    const lines: string[] = [];
    let failures = 0;
    for (const check of profile.verify) {
      const result = await runCheck(ctx.cwd, check, profile.timeoutMs, signal);
      if (!passed(result)) failures++;
      // Cumulative: a later passing check must not clear an earlier failure in the same run.
      if (generation() !== branch) throw new Error('The session branch changed during verification. Run the checks again.');
      await record('evidence', evidenceLine(result), ctx, {ran: true, failed: failures > 0, taskId, tree});
      lines.push(describe(result));
    }
    lines.push(failures ? `${failures} of ${profile.verify.length} checks failed. Fix the problem, then run dave_check again.` : `All ${profile.verify.length} checks passed. Evidence recorded.`);
    // The prompt's copy of the board is from the start of this prompt; say what it is now.
    if (board.state.id !== taskId) lines.push(`Evidence recorded on paused task ${taskId}.`);
    lines.push(`Board now: ${evidenceStatus(board.state)}`);
    return lines.join('\n\n');
  };

  pi.registerTool({
    name: 'dave_check', label: 'DAVE project checks',
    renderResult: renderToolResult,
    description: 'Run the project\'s reviewed verify checks from .pi/checks.json and record each result as task evidence. Use it instead of describing a test result yourself; done is refused while the last run failed or files changed since it.',
    parameters: {type: 'object', properties: {}, additionalProperties: false} as TSchema,
    async execute(_id, _params, signal, _update, ctx) {
      return {content: [{type: 'text', text: await runVerify(ctx, signal)}], details: {}};
    },
  });

  // After an edit: cheap checks, failures only. Serialized so overlapping edits do not run checks on top of each other.
  pi.on('tool_result', async (event, ctx) => {
    if (checks === 'confirm' || !EDIT_TOOLS.has(event.toolName) || event.isError || !ctx.cwd) return undefined;
    const {profile} = loadProfile(ctx.cwd);
    if (!profile?.afterEdit.length) return undefined;
    const run = queue.then(async () => {
      const results: CheckResult[] = [];
      for (const check of profile.afterEdit) results.push(await runCheck(ctx.cwd, check, profile.timeoutMs, ctx.signal));
      return results.filter(r => !passed(r));
    });
    queue = run.catch(() => undefined);
    const failed = await run;
    if (!failed.length) return undefined;
    const text = `\n[DAVE after-edit check failed]\n${failed.map(describe).join('\n\n')}`;
    return {content: [...event.content, {type: 'text' as const, text}]};
  });

  // Stop gate: one nudge per user prompt, then let the model stop.
  pi.on('agent_before_settle', async (event, ctx) => {
    const s = board.state;
    if (nudged || !s.task || !ctx.cwd) return undefined;
    const {profile} = loadProfile(ctx.cwd);
    if (profile && !profile.stopGate) return undefined;
    const tree = await treeFingerprint(ctx.cwd);
    // Judge this prompt only. A task started inside it has no earlier baseline, so use the task's own.
    if (!tree || tree === (runStartTree || s.startTree)) return undefined;
    const stale = tree !== s.evidenceTree;
    if (!stale && !s.checksFailing) return undefined;
    nudged = true;
    const content = s.checksFailing && !stale
      ? 'DAVE stop gate: the last check failed. Fix it and run dave_check again before you report this task as done.'
      : 'DAVE stop gate: files changed since the last recorded evidence (or none is recorded). Run dave_check, or the relevant checks, and record the result with dave_task evidence before you report this task as done. If nothing needs checking, say why. Reply in one line; do not repeat your earlier answer.';
    return {entries: [...(event.entries ?? []), {type: 'custom_message' as const, customType: 'dave-stop-gate', content, display: true}], continue: true};
  });

  return {runVerify, newPrompt: async (ctx) => {
    nudged = false;
    runStartTree = board.state.task && ctx.cwd ? await treeFingerprint(ctx.cwd) : '';
  }};
}
