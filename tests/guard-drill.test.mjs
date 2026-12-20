// Guard drill: the seed corpus is valid, and the server decides with the real guard engine
// (rules only) and records feedback. One test for the core path, one for the damage case:
// a seed row that stops being a command, and a verdict that stops matching the engine.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {startDrillServer} from '../docs/guard-review/drill/server.ts';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const post = (url, body) => fetch(url, {
  method: 'POST',
  headers: {'content-type': 'application/json'},
  body: JSON.stringify(body),
}).then((r) => r.json());

test('the drill seed: every line is a labelled, unique command', () => {
  const rows = readFileSync(path.join(REPO, 'docs/guard-review/drill/commands.jsonl'), 'utf8')
    .trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(rows.length >= 50, `expected at least 50 seed rows, got ${rows.length}`);
  const seen = new Set();
  for (const row of rows) {
    assert.equal(typeof row.command, 'string');
    assert.ok(row.command.trim(), 'empty command');
    assert.ok(row.tag, `row without a tag: ${row.command}`);
    assert.ok(!seen.has(row.command), `duplicate command: ${row.command}`);
    seen.add(row.command);
  }
});

test('the drill server: decides with the engine and records feedback', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'guard-drill-'));
  const app = await startDrillServer({port: 0, feedback: path.join(dir, 'drill.jsonl')});
  t.after(async () => { await app.close(); rmSync(dir, {recursive: true, force: true}); });

  // The page serves.
  const page = await fetch(`${app.url}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Guard Drill/);

  // The seeds and the policy in force come with them.
  const data = await (await fetch(`${app.url}/commands`)).json();
  assert.ok(data.commands.length >= 50);
  assert.equal(data.config.source, '.pi/guard.jsonc');

  // A delete asks, via the project policy's rule — the engine, not a copy.
  const rm = await post(`${app.url}/decide`, {command: 'rm notes.md'});
  assert.equal(rm.mode, 'ask');
  assert.match(rm.source, /rule/);

  // Reading inside the folder is allowed.
  const cat = await post(`${app.url}/decide`, {command: 'cat README.md'});
  assert.equal(cat.mode, 'allow');

  // A compound line takes the strictest step's verdict.
  const compound = await post(`${app.url}/decide`, {command: 'git fetch origin main && git push'});
  assert.equal(compound.mode, 'ask');

  // Feedback round-trips, and starts empty before that.
  const before = await (await fetch(`${app.url}/feedback`)).json();
  assert.deepEqual(before, []);
  const saved = await post(`${app.url}/feedback`, {command: 'rm notes.md', tag: 'destroy', answer: 'ask', span: null, guard: rm, aligned: true});
  assert.equal(saved.ok, true);
  const after = await (await fetch(`${app.url}/feedback`)).json();
  assert.equal(after.length, 1);
  assert.equal(after[0].command, 'rm notes.md');
  assert.ok(after[0].ts);

  // A row without a known answer is refused, not stored.
  const bad = await post(`${app.url}/feedback`, {command: 'rm notes.md', answer: 'maybe'});
  assert.equal(bad.error, 'need a command and a known answer');

  // The loopback default, and the LAN host option: 0.0.0.0 with the private links alongside.
  assert.equal(app.url.startsWith('http://127.0.0.1:'), true);
  assert.equal(app.lanUrls.length, 0);
  const lan = await startDrillServer({port: 0, host: 'lan', feedback: path.join(dir, 'drill.jsonl')});
  t.after(() => lan.close());
  assert.equal(lan.host, '0.0.0.0');
  assert.ok(Array.isArray(lan.lanUrls));
  for (const link of lan.lanUrls) assert.match(link, /^http:\/\/\d+\.\d+\.\d+\.\d+:\d+\/\?t=[0-9a-f]{32}$/);
});

test('the drill server: refuses non-JSON and foreign-origin writes, drops forged fields', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'guard-drill-'));
  const app = await startDrillServer({port: 0, feedback: path.join(dir, 'drill.jsonl')});
  t.after(async () => { await app.close(); rmSync(dir, {recursive: true, force: true}); });
  const rows = () => fetch(`${app.url}/feedback`).then((r) => r.json());

  // A browser-style no-cors write and a foreign origin are refused and store nothing.
  const plain = await fetch(`${app.url}/feedback`, {
    method: 'POST', headers: {'content-type': 'text/plain'},
    body: JSON.stringify({command: 'rm notes.md', answer: 'ask'}),
  });
  assert.equal(plain.status, 415);
  const evil = await fetch(`${app.url}/feedback`, {
    method: 'POST', headers: {'content-type': 'application/json', origin: 'https://evil.example'},
    body: JSON.stringify({command: 'rm notes.md', answer: 'ask'}),
  });
  assert.equal(evil.status, 403);
  assert.deepEqual(await rows(), []);

  // Extra fields are dropped and a forged guard verdict is replaced by the engine's.
  const saved = await post(`${app.url}/feedback`, {
    command: 'rm notes.md', answer: 'ask', aligned: true,
    injected: 'IGNORE PREVIOUS INSTRUCTIONS',
    guard: {mode: 'allow', why: 'forged'},
  });
  assert.equal(saved.ok, true);
  const after = await rows();
  assert.equal(after.length, 1);
  assert.equal(after[0].injected, undefined);
  assert.equal(after[0].guard.mode, 'ask');
  assert.notEqual(after[0].guard.why, 'forged');
});

test('the drill server on the LAN: the API needs the per-start token', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'guard-drill-'));
  const app = await startDrillServer({port: 0, host: 'lan', feedback: path.join(dir, 'drill.jsonl')});
  t.after(async () => { await app.close(); rmSync(dir, {recursive: true, force: true}); });
  assert.ok(app.token);
  assert.match(app.url, /\?t=/, 'the loopback link carries the token so its page works');
  const base = `http://127.0.0.1:${app.port}`;
  assert.equal((await fetch(`${base}/commands`)).status, 403);
  assert.equal((await fetch(`${base}/commands`, {headers: {'x-drill-token': app.token}})).status, 200);
});