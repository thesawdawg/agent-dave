/** Live agents for DAVE World: manager-dave's list when it is installed, otherwise recent Pi sessions. Read only. */
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {readdir, stat} from 'node:fs/promises';
import path from 'node:path';
import {maskSecrets} from './guard-audit.ts';
import {isoTime, parseLine, readWindow, record, workshopText} from './world-data.ts';

export type AgentState = 'working' | 'waiting' | 'idle' | 'error' | 'unsure';
export type WorldAgent = {
  id: string;
  /** A short made-up name that stays the same for a session, such as "teal-owl". */
  nick: string;
  title: string;
  harness: string;
  state: AgentState;
  doing: string;
  /** The masked command or file of the current step. Never message text. */
  action: string;
  since: string;
  project: string;
  /** manager-dave's id when it started this session. Only those can be controlled. */
  attach: string;
  /** The permission request this agent waits on. */
  prompt?: Prompt;
};
export type Prompt = {
  /** Names this exact request, so an answer cannot reach another one. */
  ref: string;
  text: string;
  allow: boolean;
  deny: boolean;
  /** Why World does not offer to allow it. */
  why: string;
};
export type WorldProject = {id: string; name: string; branch: string; home: boolean};
export type WorldRoom = {
  source: 'manager-dave' | 'pi';
  note: string;
  generated: string;
  projects: WorldProject[];
  agents: WorldAgent[];
};
type Found = Omit<WorldAgent, 'nick' | 'project'> & {cwd: string};

export type RoomSource = {
  cwd: string;
  agentDir: string;
  current: {id: string; title: string; started: string};
  now?: Date;
  /** Returns manager-dave's JSON, undefined when it is not installed, or throws when it fails. */
  listSessions?: () => Promise<string | undefined>;
};

const MAX_AGENTS = 24;
const RECENT_MS = 30 * 60_000;
const QUIET_MS = 5 * 60_000;
const STATES: Record<string, AgentState> = {working: 'working', waiting: 'waiting', idle: 'idle', error: 'error', unverified: 'unsure'};
const COLOURS = ['teal', 'blue', 'gold', 'mint', 'gray', 'pink', 'ruby', 'navy', 'lime', 'rust', 'jade', 'plum'];
const ANIMALS = ['owl', 'fox', 'jay', 'elk', 'bee', 'cat', 'ant', 'hen', 'bat', 'cod', 'eel', 'pug', 'yak', 'ram', 'doe', 'koi'];

function digest(text: string): Buffer { return createHash('sha256').update(text).digest(); }

/** One word for what a tool call is, short enough to sit under a character. */
export function doingWord(tool: string, action = ''): string {
  if (!tool) return 'thinking';
  if (/^(multi_?edit|edit|write|notebookedit|apply_patch)$/i.test(tool)) return 'editing';
  if (/^(read|grep|glob|ls|find)$/i.test(tool)) return 'reading';
  if (/^(bash|shell|exec|exec_command)$/i.test(tool)) return /\b(tests?|pytest|jest|vitest)\b/i.test(action) ? 'testing' : 'running';
  if (/web|fetch|search/i.test(tool)) return 'searching';
  if (/^(agent|task|dave_review|dave_implement)$/i.test(tool)) return 'directing';
  return 'working';
}

function managerSessions(): Promise<string | undefined> {
  return new Promise((resolve, reject) => execFile('mdave', ['status', '--json'], {
    encoding: 'utf8', timeout: 5000, maxBuffer: 4 * 1024 * 1024, windowsHide: true,
  }, (error, output) => {
    if (!error) resolve(output);
    else if (error.code === 'ENOENT') resolve(undefined);
    else reject(error);
  }));
}

/** You can only allow a request here if you can see all of it exactly as it is. */
function readPrompt(row: Record<string, unknown>, harness: string): Prompt | undefined {
  if (row.owned !== true) return undefined;
  if (typeof row.prompt_ref !== 'string') return {ref: '', text: '', allow: false, deny: false, why: 'Update manager-dave to answer from World.'};
  if (harness !== 'claude') return {ref: row.prompt_ref, text: '', allow: false, deny: false, why: 'World can only answer Claude Code so far.'};
  const full = typeof row.prompt === 'string' ? row.prompt : '';
  // Invisible characters can make a command look like another one.
  const text = maskSecrets(full.replace(/[^\P{C}\n\t]/gu, '\uFFFD'));
  const whole = full.trim() !== '' && text === full;
  return {
    ref: row.prompt_ref, text, allow: whole, deny: true,
    why: whole ? '' : full ? 'Part of this request is hidden here, so allow it in the terminal.' : 'World does not have the whole request, so allow it in the terminal.',
  };
}

/** manager-dave also reports each agent's last message. It is conversation text, so it is left out here. */
function fromManager(json: string): Found[] {
  const rows: unknown = JSON.parse(json);
  if (!Array.isArray(rows)) throw new Error('Unexpected manager-dave output.');
  return rows.flatMap(value => {
    const row = record(value);
    const state = typeof row?.status === 'string' ? STATES[row.status] : undefined;
    const id = workshopText(row?.session_id, 100);
    if (!row || !state || !id || row.alive === false || typeof row.cwd !== 'string' || !path.isAbsolute(row.cwd)) return [];
    const tool = workshopText(row.tool, 50);
    // Without a tool, the detail can be your own request, which is conversation text too.
    const action = state !== 'idle' && (tool || state === 'waiting') ? workshopText(row.detail, 200) : '';
    const prompt = state === 'waiting' ? readPrompt(row, workshopText(row.harness, 20)) : undefined;
    return [{
      ...(prompt ? {prompt} : {}),
      id, state, action, cwd: row.cwd,
      title: workshopText(row.title, 150) || workshopText(row.name, 150),
      harness: workshopText(row.harness, 20),
      doing: state === 'working' ? doingWord(tool, action) : '',
      since: typeof row.status_since === 'number' && row.status_since > 0 ? new Date(row.status_since * 1000).toISOString() : '',
      attach: row.owned === true && typeof row.mdave_id === 'string' && /^[\w-]{1,40}$/.test(row.mdave_id) ? row.mdave_id : '',
    }];
  });
}

/** Work out a Pi session's state from the kind of its last record. Only roles, stop reasons and tool names are used. */
async function piSession(file: string, modified: number, now: number): Promise<Found | undefined> {
  const head = await readWindow(file, 8 * 1024, 'head');
  const header = parseLine(head?.text.split('\n', 1)[0] ?? '');
  const id = workshopText(header?.id, 100);
  if (!head || header?.type !== 'session' || !id || typeof header.cwd !== 'string' || !path.isAbsolute(header.cwd)) return undefined;
  const tail = head.trimmed ? await readWindow(file, 96 * 1024, 'tail') : head;
  let state: AgentState | undefined;
  let tool = '';
  let title = '';
  for (const line of tail?.text.split('\n').reverse() ?? []) {
    const entry = parseLine(line);
    if (!title && entry?.type === 'session_info') title = workshopText(entry.name, 150);
    const message = record(entry?.message);
    if (state || entry?.type !== 'message' || !message) continue;
    if (message.role === 'user' || message.role === 'toolResult') state = 'working';
    else if (message.role === 'assistant') {
      state = message.stopReason === 'toolUse' ? 'working' : message.stopReason === 'error' ? 'error' : 'idle';
      const calls = state === 'working' && Array.isArray(message.content) ? message.content.map(record).filter(part => part?.type === 'toolCall') : [];
      tool = workshopText(calls.at(-1)?.name, 50);
    }
  }
  // A session that was closed mid-step, or is waiting for an answer, looks the same from its file.
  if (!state || (state === 'working' && now - modified > QUIET_MS)) state = 'unsure';
  return {
    id, title, state, action: '', cwd: header.cwd, harness: 'pi', attach: '',
    doing: state === 'working' ? doingWord(tool) : '', since: new Date(modified).toISOString(),
  };
}

async function fromPi(agentDir: string, currentId: string, now: number, onlyCurrent: boolean): Promise<Found[]> {
  const root = path.join(agentDir, 'sessions');
  const names = await readdir(root, {recursive: true}).catch(() => []);
  const files = await Promise.all(names.filter(name => name.endsWith('.jsonl') && (!onlyCurrent || name.includes(currentId))).map(async name => {
    const file = path.join(root, name);
    const modified = await stat(file).then(info => info.mtimeMs, () => 0);
    return {file, modified, keep: name.includes(currentId) || now - modified < RECENT_MS};
  }));
  const recent = files.filter(entry => entry.keep).sort((a, b) => b.modified - a.modified).slice(0, MAX_AGENTS);
  return (await Promise.all(recent.map(entry => piSession(entry.file, entry.modified, now)))).filter(agent => agent !== undefined);
}

/** The repository folder that holds cwd, so an agent working in a subfolder shares its project's room. */
function projectRoot(cwd: string): string {
  const start = path.resolve(cwd);
  for (let folder = start; ; folder = path.dirname(folder)) {
    if (existsSync(path.join(folder, '.git'))) return folder;
    if (folder === path.dirname(folder)) return start;
  }
}

export function gitBranch(cwd: string): Promise<string> {
  return new Promise(resolve => execFile('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], {
    cwd, encoding: 'utf8', timeout: 1500, windowsHide: true,
  }, (error, output) => resolve(error ? '' : workshopText(output, 120).trim())));
}

export async function readRoom({cwd, agentDir, current, now = new Date(), listSessions = managerSessions}: RoomSource): Promise<WorldRoom> {
  let found: Found[] | undefined;
  let note = '';
  try {
    const json = await listSessions();
    if (json !== undefined) found = fromManager(json);
  } catch { note = 'manager-dave did not answer, so only Pi sessions are shown. '; }
  const source = found ? 'manager-dave' : 'pi';
  if (!found) note += 'Showing Pi sessions used in the last 30 minutes. Some may be closed, and World cannot tell when one is waiting for you.';
  if (!found || !found.some(agent => agent.id === current.id)) {
    const pi = await fromPi(agentDir, current.id, now.getTime(), found !== undefined);
    // A new Pi session has no file until its first message, but it is open: World was started from it.
    if (!pi.some(agent => agent.id === current.id)) pi.push({
      id: current.id, title: workshopText(current.title, 150), harness: 'pi', state: 'idle', doing: '', action: '',
      since: isoTime(current.started), attach: '', cwd,
    });
    found = [...(found ?? []), ...pi];
  }
  // Agents that need you are kept first if there are more than the room can hold.
  const order: AgentState[] = ['waiting', 'error', 'working', 'unsure', 'idle'];
  found.sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state));
  if (found.length > MAX_AGENTS) note += ` Showing ${MAX_AGENTS} of ${found.length} agents.`;
  found = found.slice(0, MAX_AGENTS).sort((a, b) => a.id.localeCompare(b.id));

  const home = projectRoot(cwd);
  const roots = [...new Set([home, ...found.map(agent => projectRoot(agent.cwd))])];
  const key = (root: string): string => digest(root).toString('hex').slice(0, 12);
  const projects = await Promise.all(roots.map(async root => ({
    id: key(root), name: workshopText(path.basename(root), 60) || 'Project', branch: await gitBranch(root), home: root === home,
  })));
  const taken = new Set<string>();
  const agents = found.map(({cwd: folder, ...agent}) => {
    let nick = '';
    for (let turn = 0; !nick || taken.has(nick); turn++) {
      const hash = digest(`${agent.id}:${turn}`);
      nick = `${COLOURS[hash[0]! % COLOURS.length]}-${ANIMALS[hash[1]! % ANIMALS.length]}`;
    }
    taken.add(nick);
    return {...agent, nick, project: key(projectRoot(folder))};
  });
  return {source, note: note.trim(), generated: now.toISOString(), projects, agents};
}

/** When somebody in the room last did something. An agent that is working counts as now. */
export function lastWorkIn(room: WorldRoom, now = Date.now()): number {
  return Math.max(0, ...room.agents.map(agent => agent.state === 'working' ? now : Date.parse(agent.since) || 0));
}
