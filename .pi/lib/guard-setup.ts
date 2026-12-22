import type {ExtensionContext} from '@earendil-works/pi-coding-agent';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {AGENT_DIR, USER_CONFIG, parseJsonc, policyFiles, validate} from './guard-config.ts';
import {BASE_FILE, TEMPLATE} from './policy-base.ts';

/** First-run setup is explicit. Existing policies are changed only by the policy editor or upgrade flow. */
export async function setupPolicy(root: string, ctx: ExtensionContext): Promise<string> {
  const files = policyFiles(ctx.cwd);
  const guidance = [
    'Use /guard dial for permissions, /guard models for reviewers and /guard judge setup for a decision model.',
    'Use /guard policy update to review template changes.',
    ...(files.project ? [`Project policy ${files.project} takes precedence here.`] : []),
  ].join('\n');
  if (files.user) return `Kept your existing policy at ${USER_CONFIG}.\n${guidance}`;
  if (!ctx.hasUI) return 'Run /guard setup in an interactive Pi session to create a user policy.';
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
