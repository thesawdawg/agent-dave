/** Local, repeatable setup for both the Pi package and the development checkout. */
import type {ExtensionAPI, ExtensionCommandContext} from '@earendil-works/pi-coding-agent';
import {existsSync, lstatSync, mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {capacity, type TaskBoard} from './board.ts';
import {loadProfile, PROFILE_FILE} from './checks.ts';
import {modelsCommand} from './connections/command.ts';
import {readConsent} from './connections/files.ts';
import {policyFiles} from './guard-config.ts';
import {guardSetupHandler, openGuardSetup} from './guard-setup.ts';
import {setupChoice, setupDetails} from './setup-menu.ts';
import {boardCard} from './board-card.ts';
import {plainPrompt} from './question-card.ts';
import {integrationStatus, setupIntegrations} from './setup-integrations.ts';
import {readHidden, skillsCommand, type SkillEntry} from './skill-visibility.ts';
import {notifyReadable} from './terminal-text.ts';
import {visible} from './visible.ts';

type Context = ExtensionCommandContext;
type Project = {
  board: TaskBoard;
  root: string;
  checks: 'confirm' | 'guard';
  apply(action: 'start' | 'limit', value: string): Promise<string>;
  show(action: 'start' | 'status' | 'limit'): void;
};

const packageRoot = fileURLToPath(new URL('../../', import.meta.url));
const label = (value: string): string => visible(value).replaceAll('\n', ' ');
const modelLabel = (model: {provider: string; id: string}): string => label(`${model.provider}/${model.id}`);
const loadedSkills = (ctx: Context): SkillEntry[] =>
  (ctx.getSystemPromptOptions?.() as {skills?: SkillEntry[]} | undefined)?.skills ?? [];

const guide = [
  'Use /dave guard setup for your policy and /dave setup config for models, skills and integrations.',
  'DAVE keeps your task board in .dave/ and shares task context with your current Pi model.',
  'Keep .dave/ out of version control. Only record information you want to share with that model.',
  'Use /dave task start <goal>, then /dave task plan <step> and /dave task status.',
  'Review .pi/checks.json before using /dave task check to run the verify commands.',
  'Without a profile, record manual results with /dave task evidence <result>.',
  'Use /dave task done to request review and /dave task signoff to finish.',
].join('\n');

/** Print the installed helper paths. A slash command never launches a terminal or reads a key. */
function configurationGuide(): string {
  const scripts = fileURLToPath(new URL('../../scripts/', import.meta.url));
  const run = (name: string): string => `node "${path.join(scripts, name + '.mjs')}"`;
  return [
    'Use /dave guard setup for rules, /dave guard models for reviewers, /dave task config for board settings.',
    'Use /dave models check to query configured providers, /dave skills to list skills.',
    'Optional terminal commands for Node 22.18 or newer',
    `Model endpoint and key     ${run('connect')} --reconfigure`,
    `Judge with hidden input    ${run('connect')} --judge`,
    `GitHub and Redmine MCP     ${run('configure-dave')}`,
    `Shared skill inventory     ${run('skills')} check`,
    `Shared skill installation  ${run('skills')} install`,
    'Connection setup contacts the selected endpoint. Enabled MCP servers can start on reload. Shared skills affect other agents.',
  ].join('\n');
}

export const setupSections = [
  {name: 'guided', help: 'walk through the essentials one step at a time'},
  {name: 'task', help: 'start a task or view your board'},
  {name: 'guard', help: 'configure approval rules'},
  {name: 'models', help: 'choose a Pi model or manage update permissions'},
  {name: 'board', help: 'review settings or change the project task limit'},
  {name: 'checks', help: 'review or create a verification profile'},
  {name: 'skills', help: 'choose skills listed in prompts'},
  {name: 'integrations', help: 'manage GitHub and Redmine connections'},
  {name: 'config', help: 'print installed terminal commands'},
  {name: 'help', help: 'show the getting started guide'},
  {name: 'status', help: 'print the dashboard without prompts'},
];

async function dashboard(pi: ExtensionAPI, ctx: Context, project: Project) {
  const {state, config} = project.board;
  const {project: local, user} = policyFiles(ctx.cwd);
  const guard = guardSetupHandler(pi) || pi.getCommands?.().some(command => command.name === 'guard');
  const {profile, problem} = loadProfile(ctx.cwd);
  const hidden = readHidden();
  const listed = loadedSkills(ctx).filter(skill => !hidden.includes(skill.name));
  const rows = {
    task: state.task ? `View · ${label(state.task).slice(0, 45)}` : 'Start a task',
    guard: !guard ? 'Command unavailable' : local ? 'Project policy' : user ? 'User policy' : 'Set up a user policy',
    models: ctx.model && modelLabel(ctx.model) !== 'unknown/unknown' ? modelLabel(ctx.model) : 'Choose a Pi model',
    board: `${capacity(state)} · ${config.signoff ? 'signoff required' : 'automatic finish'}`,
    checks: problem ? 'Review .pi/checks.json' : profile ? `${profile.verify.length} verification checks` : 'Manual evidence',
    skills: `${listed.length} listed · ${hidden.length} hidden`,
    integrations: await integrationStatus(),
    config: 'Terminal commands for advanced settings',
  };
  return Object.entries(rows).map(([key, text]) => ({
    key, title: `${(key[0].toUpperCase() + key.slice(1)).padEnd(13)}  ${text}`,
  }));
}

async function models(pi: ExtensionAPI, ctx: Context): Promise<void> {
  const editing = readConsent().mayModify;
  const change = editing ? 'Revoke model file edits' : 'Allow reviewed model file edits';
  const choose = 'Choose a model for this session';
  const configure = 'Connect a provider or judge in a terminal';
  const pick = await setupChoice(ctx, 'Pi models · local catalog', [choose, change, configure, 'Back']);
  if (pick === configure) return setupDetails(ctx, 'Model connections', configurationGuide());
  if (pick === choose) {
    const available = ctx.modelRegistry.getAvailable();
    if (!available.length) return setupDetails(ctx, 'Pi models', 'No available models. Use /login or /dave setup config.');
    const names = available.map(modelLabel);
    const selected = await setupChoice(ctx, 'Session model', names);
    if (!selected) return;
    const model = available[names.indexOf(selected)];
    if (!model || !await ctx.ui.confirm('Switch Pi model?',
      `Use ${selected} for this session. Pi checks its configured credentials. Future prompts can share conversation history and task context with this provider.`)) return;
    if (!await pi.setModel(model)) return setupDetails(ctx, 'Pi models', 'Pi could not select that model. Check /login.');
    notifyReadable(ctx, `Selected ${selected}.`);
  } else if (pick === change) {
    if (!await ctx.ui.confirm(change + '?', editing
      ? 'Block future DAVE updates to models.json and settings.json. Keep existing configuration.'
      : 'Allow /dave models update to propose changes to managed providers and the default model. It contacts configured providers and asks before applying the plan. This saves only your preference.')) return;
    await modelsCommand([editing ? 'revoke' : 'allow'], {
      confirm: (title, message) => ctx.ui.confirm(title, message),
      notify: (message, level) => notifyReadable(ctx, message, level),
    });
  }
}

async function skills(ctx: Context): Promise<void> {
  const loaded = loadedSkills(ctx);
  const hidden = readHidden();
  const names = [...new Set([...loaded.map(s => s.name), ...hidden])].sort();
  if (!names.length) return setupDetails(ctx, 'Skills', 'No skills found. See /dave setup config for shared skills.');
  const options = names.map(name => `${hidden.includes(name) ? 'Show' : 'Hide'}  ${label(name)}`);
  const choice = await setupChoice(ctx, 'Skills in model prompts · /skill:NAME stays available', options);
  if (!choice) return;
  const index = options.indexOf(choice);
  if (index < 0 || !await ctx.ui.confirm(choice + '?', 'Save this preference in your personal dave.json for all projects. It takes effect on the next prompt.')) return;
  const name = names[index];
  notifyReadable(ctx, skillsCommand([hidden.includes(name) ? 'show' : 'hide', name], loaded));
}

async function checks(ctx: Context, project: Project): Promise<void> {
  const file = path.join(ctx.cwd, PROFILE_FILE);
  const {profile, problem} = loadProfile(ctx.cwd);
  if (problem || (!profile && existsSync(file)))
    return setupDetails(ctx, 'Project checks', 'Repair .pi/checks.json before running checks. The existing file was left intact.');
  if (profile) {
    const mode = project.checks === 'confirm' ? 'Core asks before each run and skips afterEdit.' :
      `This checkout also runs ${profile.afterEdit.length} afterEdit checks automatically.`;
    await setupDetails(ctx, 'Project checks', [
      `${PROFILE_FILE} · ${profile.verify.length} verification checks · timeout ${profile.timeoutMs / 1000}s`,
      ...profile.verify.map((check, index) => `${index + 1}. ${label(check.name)}`), mode,
      'Review the commands in the file before using /dave task check. Output may reach your model.',
    ].join('\n'));
    return;
  }
  const manual = 'Use /dave task evidence <result> to record manual checks.';
  const presets = [
    {name: 'Node tests', argv: ['node', '--test']},
    {name: 'Python unittest', argv: ['python', '-m', 'unittest', 'discover']},
  ];
  const pick = await setupChoice(ctx, `No ${PROFILE_FILE} · choose a starter or keep manual evidence`,
    ['Keep manual evidence', ...presets.map(check => check.name)]);
  const check = presets.find(item => item.name === pick);
  if (!check) { if (pick) await setupDetails(ctx, 'Manual evidence', manual); return; }
  const text = JSON.stringify({verify: [check]}, null, 2) + '\n';
  const when = project.checks === 'confirm' ? 'Core asks before running it.' : 'The model can run this check without another prompt.';
  if (!await ctx.ui.confirm('Create project checks?',
    `Write ${label(file)}\n${text}\nSetup runs nothing. ${when} Tests run project code with your permissions. Results can reach the model.`)) return;
  const folder = path.dirname(file);
  mkdirSync(folder, {recursive: true});
  if (!lstatSync(folder).isDirectory()) throw new Error('Use a regular .pi directory.');
  writeFileSync(file, text, {flag: 'wx', mode: 0o600});
  notifyReadable(ctx, 'Created .pi/checks.json. Review it before using /dave task check.');
}

async function openSection(key: string, pi: ExtensionAPI, ctx: Context, project: Project): Promise<void> {
  const {state, config} = project.board;
  switch (key) {
    case 'task': {
      if (state.task) {
        const card = boardCard(state, {action: 'status'});
        return setupDetails(ctx, 'Task board', plainPrompt({...card, tone: card.tone ?? 'info'}));
      }
      const goal = (await ctx.ui.input('Task goal · saved in .dave/ and shared with your model', 'Leave blank to skip'))?.trim();
      if (!goal) return;
      await project.apply('start', goal);
      project.show('start');
      return;
    }
    case 'board': {
      const limit = await ctx.ui.input([
        `Project board · ${label(project.root)}`,
        `New tasks start at ${config.defaultPriority} priority. Use /dave task config for all settings.`,
        `Soft limit for open tasks · currently ${state.limit}`,
      ].join('\n'), 'Enter a positive whole number or leave blank to keep it');
      if (!limit?.trim() || Number(limit) === state.limit) return;
      await project.apply('limit', limit.trim());
      project.show('limit');
      return;
    }
    case 'guard': return openGuardSetup(pi, ctx, packageRoot);
    case 'checks': return checks(ctx, project);
    case 'models': return models(pi, ctx);
    case 'skills': return skills(ctx);
    case 'integrations': {
      const message = await setupIntegrations(ctx, configurationGuide());
      if (message) await setupDetails(ctx, 'Integrations', message);
      return;
    }
    case 'config': return setupDetails(ctx, 'Terminal commands', configurationGuide());
  }
}

/** Each step is independent. Skipping a step never supplies a default answer on the user's behalf. */
async function guided(pi: ExtensionAPI, ctx: Context, project: Project): Promise<void> {
  const steps = [
    ['guard', 'Review approval policy', 'Guard checks Pi tool calls. A project policy takes precedence over your personal rules.'],
    ['models', 'Choose a model', 'DAVE uses your current Pi model. Skip this step to keep it.'],
    ['checks', 'Review project checks', 'You can start with manual evidence or set up verification commands.'],
    ['task', project.board.state.task ? 'View your board' : 'Start a task',
      'Task context is shared with your model. Keep secrets out of tasks and add .dave/ to your project ignore rules.'],
  ];
  for (const [index, [key, action, detail]] of steps.entries()) {
    const pick = await setupChoice(ctx, `DAVE setup · ${index + 1}/${steps.length}\n${detail}`, [action, 'Skip', 'Finish here']);
    if (pick === 'Skip') continue;
    if (pick !== action) return;
    await openSection(key, pi, ctx, project);
  }
  notifyReadable(ctx, project.board.state.task
    ? 'Use /dave task plan <step> to record your next step and /dave task status to see your board.'
    : 'Start whenever you are ready with /dave task start <goal>.');
}

/** Escape backs out one level. Re-read status on return so confirmed changes appear immediately. */
export async function runSetup(pi: ExtensionAPI, ctx: Context, words: string[], project: Project): Promise<void> {
  const [section] = words;
  if (words.length > 1 || (section && !setupSections.some(item => item.name === section))) {
    return notifyReadable(ctx, `Use /dave setup [${setupSections.map(item => item.name).join(' | ')}]`, 'warning');
  }
  if (section === 'help') return notifyReadable(ctx, guide);
  if (section === 'config') return notifyReadable(ctx, configurationGuide());
  const title = 'DAVE setup';
  let focus = 0;
  const start = 'Guided setup   Guard, model, checks and task';
  do {
    let key = section;
    if (!section || !ctx.hasUI || section === 'status') {
      const rows = await dashboard(pi, ctx, project);
      const options = rows.map(row => row.title);
      if (!ctx.hasUI || section === 'status') {
        const hint = section === 'status' ? 'Use /dave setup <section> to open it or /dave setup help for the workflow.' : guide;
        notifyReadable(ctx, ['DAVE setup', ...options, '', hint].join('\n'));
        return;
      }
      const menu = [start, ...options, 'Done'];
      const choice = await setupChoice(ctx, title, menu, focus);
      if (choice) focus = menu.indexOf(choice);
      key = choice === start ? 'guided' : rows.find(row => row.title === choice)?.key ?? '';
    }
    if (!key) return;
    try {
      if (key === 'guided') await guided(pi, ctx, project);
      else await openSection(key, pi, ctx, project);
    } catch (error) {
      // Provider errors and JSON parse errors may contain credentials. Only board errors are shown directly.
      if (key === 'task' || key === 'board') throw error;
      await setupDetails(ctx, 'DAVE setup', `Could not complete ${key} setup. Check the settings files and permissions before retrying.`);
    }
  } while (!section);
}
