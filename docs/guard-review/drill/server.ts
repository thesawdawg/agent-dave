// Guard drill server. Serves the drill page, decides with the real guard engine
// (rules only: no judge, no reviewer, no external model connection) and records
// the player's answers as JSONL feedback for later rule and pattern work.
//
// Run:  node docs/guard-review/drill/server.ts [--lan] [--port N]
//       loopback by default; --lan binds 0.0.0.0 and prints the private IPv4 links.
import {createServer, type IncomingMessage, type ServerResponse} from 'node:http';
import {existsSync, readFileSync, appendFileSync, mkdirSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {networkInterfaces} from 'node:os';
import {CONFIG_NAME, USER_SOURCE, effectiveFile, parseJsonc, validate, type Config} from '../../../.pi/lib/guard-config.ts';
import {decide} from '../../../.pi/lib/guard-decide.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..', '..');
const COMMANDS_FILE = path.join(HERE, 'commands.jsonl');
const PAGE_FILE = path.join(HERE, 'index.html');
const DEFAULT_FEEDBACK = path.join(REPO, 'docs', 'guard-review', 'feedback', 'drill.jsonl');
const ANSWERS = new Set(['approve', 'ask', 'part-ask', 'deny', 'deny-part']);

export type DrillMode = 'local' | 'lan';
export type DrillLinks = {localUrl: string; lanUrls: string[]};
export type DrillApp = {url: string; lanUrls: string[]; host: string; port: number; problems: string[]; close: () => Promise<void>};
type DrillOptions = {port?: number; host?: DrillMode | string; feedback?: string; cwd?: string};
type CommandRow = {command: string; tag: string; note?: string};

/** The policy in effect for a folder, loaded exactly as guard.ts loads it. */
export function loadConfig(cwd: string = REPO): {config: Config; problems: string[]} {
  const file = effectiveFile(cwd);
  const problems: string[] = [];
  const base = validate(parseJsonc(readFileSync(file, 'utf8')) as Record<string, unknown>, problems);
  const source = file === path.join(cwd, CONFIG_NAME) ? CONFIG_NAME : USER_SOURCE;
  return {config: {...base, source}, problems};
}

/** Drop a Decision to plain JSON the page can render: verdict, why, source and the spans. */
function serialize(d: ReturnType<typeof decide>) {
  return {
    mode: d.mode,
    why: d.why,
    source: d.source,
    key: d.key,
    hits: d.hits ?? null,
    dynamic: d.dynamic ?? null,
    personOnly: d.personOnly ?? false,
    rule: d.rule ? {n: d.rule.n, why: d.rule.why, mode: d.rule.mode} : null,
    steps: d.steps ? d.steps.map((s) => ({start: s.start, end: s.end, text: s.text, mode: s.mode, why: s.why, source: s.source})) : null,
    effect: d.effect ? {effect: d.effect.effect, why: d.effect.why} : null,
  };
}

function readCommands(): CommandRow[] {
  return readFileSync(COMMANDS_FILE, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as CommandRow);
}

/** Private IPv4 addresses of this machine, for the LAN links. */
function privateIPv4(): string[] {
  return Object.values(networkInterfaces()).flatMap((entries) => entries ?? [])
    .filter((entry) => entry && entry.family === 'IPv4' && !entry.internal)
    .map((entry) => entry.address)
    .filter((address) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address));
}

/** Start the drill server. Port 0 picks a free port (tests). Resolves once listening. */
export function startDrillServer({port = 8791, host = 'loopback', feedback = DEFAULT_FEEDBACK, cwd = REPO}: DrillOptions = {}): Promise<DrillApp> {
  const {config, problems} = loadConfig(cwd);
  const bind = host === 'loopback' ? '127.0.0.1' : host === 'lan' ? '0.0.0.0' : host;
  const send = (res: ServerResponse, status: number, type: string, body: string) => {
    res.writeHead(status, {'content-type': type});
    res.end(body);
  };
  const json = (res: ServerResponse, status: number, value: unknown) => send(res, status, 'application/json; charset=utf-8', JSON.stringify(value));
  const readBody = (req: IncomingMessage) => new Promise<Record<string, unknown>>((resolve, reject) => {
    let text = '';
    req.on('data', (chunk: Buffer) => { text += chunk; if (text.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(text ? JSON.parse(text) as Record<string, unknown> : {}); } catch { reject(new Error('bad json body')); } });
    req.on('error', reject);
  });
  const server = createServer((req, res) => {
    (async () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      try {
        if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
          return send(res, 200, 'text/html; charset=utf-8', readFileSync(PAGE_FILE, 'utf8'));
        }
        if (req.method === 'GET' && url.pathname === '/commands') {
          return json(res, 200, {config: {source: config.source, dial: config.dial, problems}, commands: readCommands()});
        }
        if (req.method === 'POST' && url.pathname === '/decide') {
          const body = await readBody(req);
          const command = typeof body.command === 'string' ? body.command : '';
          if (!command.trim()) return json(res, 400, {error: 'need a command'});
          return json(res, 200, serialize(decide(config, 'bash', {command}, cwd)));
        }
        if (req.method === 'POST' && url.pathname === '/feedback') {
          const body = await readBody(req);
          if (typeof body.command !== 'string' || !ANSWERS.has(String(body.answer))) {
            return json(res, 400, {error: 'need a command and a known answer'});
          }
          mkdirSync(path.dirname(feedback), {recursive: true});
          appendFileSync(feedback, JSON.stringify({...body, ts: new Date().toISOString()}) + '\n');
          return json(res, 200, {ok: true});
        }
        if (req.method === 'GET' && url.pathname === '/feedback') {
          if (!existsSync(feedback)) return json(res, 200, []);
          return json(res, 200, readFileSync(feedback, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)));
        }
        return json(res, 404, {error: 'not found'});
      } catch (error) {
        return json(res, 500, {error: String((error && (error as Error).message) || error)});
      }
    })();
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, bind, () => {
      const address = server.address();
      const actualPort = typeof address === 'object' && address ? address.port : port;
      resolve({
        url: `http://127.0.0.1:${actualPort}`,
        lanUrls: host === 'lan' ? [...new Set(privateIPv4().map((addr) => `http://${addr}:${actualPort}`))] : [],
        host: bind,
        port: actualPort,
        problems,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  const args = process.argv.slice(2);
  const portAt = args.indexOf('--port');
  const port = portAt >= 0 && args[portAt + 1] ? Number(args[portAt + 1]) : 8791;
  const host = args.includes('--lan') ? 'lan' : 'loopback';
  const app = await startDrillServer({port, host});
  console.log(`Guard drill: ${app.url}`);
  for (const link of app.lanUrls) console.log(`LAN: ${link}`);
  const {config} = loadConfig();
  console.log(`Policy: ${config.source} · dial ${config.dial} · rules only, no judge or reviewer`);
  console.log('Answered rounds are appended to docs/guard-review/feedback/drill.jsonl');
}