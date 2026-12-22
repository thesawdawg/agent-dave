import type {ExtensionAPI, ExtensionContext} from '@earendil-works/pi-coding-agent';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {AGENT_DIR, DIALS, DIAL_HELP, USER_CONFIG, type Config, type Dial, parseJsonc, policyFiles, validate} from './guard-config.ts';
import {setupChoice, setupDetails} from './setup-menu.ts';
import {BASE_FILE, TEMPLATE} from './policy-base.ts';

/** First-run setup is explicit. Existing policies are changed only by the policy editor or upgrade flow. */
export async function setupPolicy(root: string, ctx: ExtensionContext, slash = "/guard"): Promise<string> {
  const files = policyFiles(ctx.cwd);
  const guidance = [
    `Use ${slash} dial for permissions, ${slash} models for reviewers and ${slash} judge setup for a decision model.`,
    `Use ${slash} policy update to review template changes.`,
    ...(files.project ? [`Project policy ${files.project} takes precedence here.`] : []),
  ].join('\n');
  if (files.user) return `Kept your existing policy at ${USER_CONFIG}.\n${guidance}`;
  if (!ctx.hasUI) return `Run ${slash} setup in an interactive Pi session to create a user policy.`;
  const source = path.join(root, TEMPLATE);
  const template = readFileSync(source, 'utf8');
  const problems: string[] = [];
  const policy = validate(parseJsonc(template) as Record<string, unknown>, problems);
  if (problems.length) throw new Error(problems.join('\n'));
  const schema = path.join(AGENT_DIR, 'guard.schema.json');
  const accepted = await ctx.ui.confirm('Create your Guard policy?', [
    `Copy ${source} to ${USER_CONFIG} for projects without their own rules.`,
    `This selects ${policy.dial}. Some changes can run without prompting. Review the template first.`,
    'Also create guard.schema.json and guard.base.jsonc beside it if missing. Existing files stay intact.',
    guidance,
  ].join('\n'));
  if (!accepted) return 'Guard settings unchanged.';
  mkdirSync(AGENT_DIR, {recursive: true, mode: 0o700});
  const create = (file: string, text: string): void => writeFileSync(file, text, {flag: 'wx', mode: 0o600});
  if (!existsSync(schema)) create(schema, readFileSync(path.join(root, '.pi/guard.schema.json'), 'utf8'));
  if (!existsSync(BASE_FILE)) create(BASE_FILE, template);
  create(USER_CONFIG, template);
  return `Created ${USER_CONFIG}.\n${guidance}`;
}

/** Ask the active Guard for its UI. The standalone package may have loaded before Core. */
const channel = 'pi-dave:guard-setup';
type OpenGuard = (ctx: ExtensionContext) => Promise<void>;
export function registerGuardSetup(pi: ExtensionAPI, open: OpenGuard): void {
  pi.events?.on(channel, accept => { if (typeof accept === 'function') accept(open); });
}

export function guardSetupHandler(pi: ExtensionAPI): OpenGuard | undefined {
  let open: OpenGuard | undefined;
  pi.events?.emit(channel, (handler: OpenGuard) => { open = handler; });
  return open;
}

export async function openGuardSetup(pi: ExtensionAPI, ctx: ExtensionContext, root: string): Promise<void> {
  const open = guardSetupHandler(pi);
  if (open) return open(ctx);
  // A filtered Guard or an older independent installation has no menu provider.
  if (!pi.getCommands?.().some(command => command.name === 'guard')) {
    return setupDetails(ctx, 'Guard unavailable', 'Enable the Guard extension in Pi and reload.');
  }
  return setupDetails(ctx, 'Guard · update Guard for interactive settings', await setupPolicy(root, ctx));
}

interface GuardControls {
  current(): {config: Config; session: boolean; active: string; warnings: number};
  change(config: Config, dial: Dial): Promise<void>;
  update(): Promise<void>;
  slash: string;
}

/** Keep the live session override separate from the underlying project or personal policy. */
export async function guardMenu(ctx: ExtensionContext, root: string, controls: GuardControls): Promise<void> {
  const {slash} = controls;
  let focus = 0;
  for (;;) {
    const {project, user} = policyFiles(ctx.cwd);
    if (!project && !user) return setupDetails(ctx, 'Guard', await setupPolicy(root, ctx, slash));
    const {config, session, active, warnings} = controls.current();
    const fallback = config.source === 'built-in fallback';
    const scope = project ? 'Project' : 'User';
    const title = `Guard · ${scope} policy · ${active}\n${fallback ? 'Check policy file · using defaults' : config.dial + (session ? ' · session only' : '')}`;
    const rules = `Review rules (${config.rules.length})`;
    const dial = 'Change approval level';
    const models = 'Review model settings';
    const policy = user ? 'Review user policy updates' : 'Create a user policy';
    const options = [rules, ...(!fallback ? [dial] : []), models, policy, 'Back'];
    const choice = await setupChoice(ctx, title, options, focus);
    if (!choice || choice === 'Back') return;
    focus = options.indexOf(choice);
    if (choice === rules) {
      await setupDetails(ctx, 'Guard · approval rules', [
        project ?? user ?? '', `${config.dial} · ${DIAL_HELP[config.dial]}`,
        ...(warnings ? [`${warnings} warning(s). Run ${slash} for details.`] : []),
        ...config.rules.map(rule => {
          const target = rule.pattern ? `${rule.pattern.tool} ${rule.pattern.glob}` : (rule.command ?? rule.file ?? rule.tool ?? []).join(', ');
          return `${rule.n}. ${rule.mode.toUpperCase()}  ${target}${rule.why ? ' · ' + rule.why : ''}`;
        }),
        `Use ${slash} for the complete policy and built-in protections.`,
      ].join('\n'));
    } else if (choice === dial) {
      const others = DIALS.filter(name => name !== config.dial);
      const picked = await setupChoice(ctx, `Approval level · now ${config.dial}`, [...others, 'Back']);
      if (picked && others.includes(picked)) await controls.change(config, picked as Dial);
    } else if (choice === models) {
      await setupDetails(ctx, 'Guard · model settings', [
        `Reviewer    ${config.models.modelCheck}`,
        `Judge       ${config.judge ? config.models.judge : 'not configured'}`,
        `First       ${config.models.first}`,
        `Audit log   ${config.models.audit ? 'on' : 'off'}`,
        `Use ${slash} models to change reviewers or ${slash} judge setup to connect a judge.`,
      ].join('\n'));
    } else if (choice === policy) {
      if (user) await controls.update();
      else await setupDetails(ctx, 'Guard · user policy', await setupPolicy(root, ctx, slash));
    }
  }
}
