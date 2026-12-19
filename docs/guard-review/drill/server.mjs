// Guard drill server. Serves the drill page, decides with the real guard engine
// (rules only: no judge, no reviewer, no external model connection) and records
// the player's answers as JSONL feedback for later rule and pattern work.
//
// Run:  node docs/guard-review/drill/server.mjs   ->  http://127.0.0.1:8791
import {createServer} from 'node:http';
import {existsSync, readFileSync, appendFileSync, mkdirSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {CONFIG_NAME, USER_SOURCE, effectiveFile, parseJsonc, validate} from '../../../.pi/lib/guard-config.ts';
import {decide} from '../../../.pi/lib/guard-decide.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..', '..');
const COMMANDS_FILE = path.join(HERE, 'commands.jsonl');
const PAGE_FILE = path.join(HERE, 'index.html');
const DEFAULT_FEEDBACK = path.join(REPO, 'docs', 'guard-review', 'feedback', 'drill.jsonl');
const ANSWERS = new Set(['approve', 'ask', 'part-ask', 'deny', 'deny-part']);

/** The policy in effect for a folder, loaded exactly as guard.ts loads it. */
export function loadConfig(cwd = REPO) {
  const file = effectiveFile(cwd);
  const problems = [];
  const base = validate(parseJsonc(readFileSync(file, 'utf8')), problems);
  const source = file === path.join(cwd, CONFIG_NAME) ? CONFIG_NAME : USER_SOURCE;
  return {config: {...base, source}, problems};
}

/** Drop a Decision to plain JSON the page can render: verdict, why, source and the spans. */
function serialize(d) {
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

function readCommands() {
  return readFileSync(COMMANDS_FILE, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
}

/** Start the drill server. Port 0 picks a free port (tests). Resolves once listening. */
export function startDrillServer({port = 8791, feedback = DEFAULT_FEEDBACK, cwd = REPO} = {}) {
  const {config, problems} = loadConfig(cwd);
  const server = createServer((req, res) => {
    const send = (status, type, body) => {
      res.writeHead(status, {'content-type': type});
      res.end(body);
    };
    const json = (status, value) => send(status, 'application/json; charset=utf-8', JSON.stringify(value));
    const readBody = () => new Promise((resolve, reject) => {
      let text = '';
      req.on('data', (chunk) => { text += chunk; if (text.length > 1e6) req.destroy(); });
      req.on('end', () => { try { resolve(text ? JSON.parse(text) : {}); } catch { reject(new Error('bad json body')); } });
      req.on('error', reject);
    });
    (async () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      try {
        if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
          return send(200, 'text/html; charset=utf-8', readFileSync(PAGE_FILE, 'utf8'));
        }
        if (req.method === 'GET' && url.pathname === '/commands') {
          return json(200, {config: {source: config.source, dial: config.dial, problems}, commands: readCommands()});
        }
        if (req.method === 'POST' && url.pathname === '/decide') {
          const body = await readBody();
          const command = typeof body.command === 'string' ? body.command : '';
          if (!command.trim()) return json(400, {error: 'need a command'});
          return json(200, serialize(decide(config, 'bash', {command}, cwd)));
        }
        if (req.method === 'POST' && url.pathname === '/feedback') {
          const body = await readBody();
          if (typeof body.command !== 'string' || !ANSWERS.has(body.answer)) {
            return json(400, {error: 'need a command and a known answer'});
          }
          mkdirSync(path.dirname(feedback), {recursive: true});
          appendFileSync(feedback, JSON.stringify({...body, ts: new Date().toISOString()}) + '\n');
          return json(200, {ok: true});
        }
        if (req.method === 'GET' && url.pathname === '/feedback') {
          if (!existsSync(feedback)) return json(200, []);
          return json(200, readFileSync(feedback, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)));
        }
        return json(404, {error: 'not found'});
      } catch (e) {
        return json(500, {error: String((e && e.message) || e)});
      }
    })();
  });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${server.address().port}`,
      problems,
      close: () => new Promise((r) => server.close(() => r())),
    }));
  });
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  const app = await startDrillServer();
  const {config} = loadConfig();
  console.log(`Guard drill: ${app.url}`);
  console.log(`Policy: ${config.source} · dial ${config.dial} · rules only, no judge or reviewer`);
  console.log('Answered rounds are appended to docs/guard-review/feedback/drill.jsonl');
}