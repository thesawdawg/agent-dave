import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';

const run = promisify(execFile);

test('connect.mjs --custom saves any OpenAI-compatible endpoint and reports the chosen model', async (t) => {
  const server = createServer((req, res) => {
    if (req.url !== '/v1/models') { res.statusCode = 404; return res.end(); }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({data: [{id: 'small-7b'}, {id: 'big-70b'}]}));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());

  const agent = mkdtempSync(path.join(tmpdir(), 'dave-connect-'));
  writeFileSync(path.join(agent, 'models.json'), JSON.stringify({providers: {other: {baseUrl: 'https://other.example'}}}));
  const result = path.join(agent, 'endpoint.json');
  await run(process.execPath, ['scripts/connect.mjs', '--custom', '--result', result], {
    env: {...process.env, PI_CODING_AGENT_DIR: agent, ENDPOINT_NAME: 'Home Lab', ENDPOINT_URL: `http://127.0.0.1:${server.address().port}/v1`, ENDPOINT_MODEL: 'big-70b'},
  });

  assert.deepEqual(JSON.parse(readFileSync(result, 'utf8')), {provider: 'home-lab', model: 'big-70b', contextWindow: null, baseUrl: `http://127.0.0.1:${server.address().port}/v1`});
  const providers = JSON.parse(readFileSync(path.join(agent, 'models.json'), 'utf8')).providers;
  assert.equal(providers.other.baseUrl, 'https://other.example', 'other providers are kept');
  assert.equal(providers['home-lab'].apiKey, 'none', 'a keyless endpoint gets a placeholder key');
  assert.deepEqual(providers['home-lab'].models.map((m) => m.id), ['big-70b', 'small-7b']);
});

test('connect.mjs --custom --current offers the saved endpoint as the defaults', async (t) => {
  const server = createServer((req, res) => {
    if (req.url !== '/v1/models') { res.statusCode = 404; return res.end(); }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({data: [{id: 'small-7b'}, {id: 'big-70b'}]}));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());

  const agent = mkdtempSync(path.join(tmpdir(), 'dave-connect-'));
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  writeFileSync(path.join(agent, 'models.json'), JSON.stringify({providers: {
    'home-lab': {name: 'Home Lab', baseUrl, api: 'openai-completions', apiKey: 'sekret', models: [{id: 'small-7b'}]},
  }}));
  const result = path.join(agent, 'endpoint.json');
  const child = run(process.execPath,
    ['scripts/connect.mjs', '--custom', '--current', 'home-lab', '--current-model', 'big-70b', '--result', result],
    {env: {...process.env, PI_CODING_AGENT_DIR: agent}});
  child.child.stdin.end(); // Enter on every question: the saved values are the answers
  const {stdout} = await child;

  assert.match(stdout, /\[Home Lab\]/, 'the saved name is the default');
  assert.ok(stdout.includes(`[${baseUrl}]`), 'the saved address is the default');
  assert.match(stdout, /keep the saved one/, 'Enter keeps the saved key');
  assert.match(stdout, /\[big-70b\]/, 'the current model is the default');
  assert.deepEqual(JSON.parse(readFileSync(result, 'utf8')),
    {provider: 'home-lab', model: 'big-70b', contextWindow: null, baseUrl});
  const providers = JSON.parse(readFileSync(path.join(agent, 'models.json'), 'utf8')).providers;
  assert.equal(providers['home-lab'].apiKey, 'sekret', 'the saved key is kept');
});

test('connect.mjs keeps a saved connection: no questions on a re-run, refreshed when reachable, kept when not', async (t) => {
  const server = createServer((req, res) => {
    if (req.url !== '/v1/models') { res.statusCode = 404; return res.end(); }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({data: [{id: 'new-model'}]}));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const agent = mkdtempSync(path.join(tmpdir(), 'dave-connect-'));
  const file = path.join(agent, 'models.json');
  const env = {...process.env, PI_CODING_AGENT_DIR: agent, DAVE_MODEL_URL: '', DAVE_MODEL_API_KEY: ''};
  const model = (id) => ({id, name: id, reasoning: false, input: ['text'], contextWindow: 32768, maxTokens: 4096, cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}});

  // Any provider that lists models counts, whatever it is called; nothing is asked and nothing is rewritten.
  const mine = {providers: {ollama: {baseUrl: 'http://192.168.1.69:8080', api: 'openai-completions', apiKey: 'local', models: [model('qwen')]}}};
  writeFileSync(file, JSON.stringify(mine));
  const first = await run(process.execPath, ['scripts/connect.mjs'], {env});
  assert.match(first.stdout, /Using your saved model connection: ollama \(1 model at http:\/\/192\.168\.1\.69:8080\)/);
  assert.doesNotMatch(first.stdout, /Model endpoint address/);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), mine);

  // Our own "endpoint" provider is refreshed from the endpoint when it answers...
  const base = `http://127.0.0.1:${server.address().port}/v1`;
  writeFileSync(file, JSON.stringify({providers: {endpoint: {name: 'Model endpoint', baseUrl: base, api: 'openai-completions', apiKey: 'k', models: [model('old-model')]}}}));
  const refreshed = await run(process.execPath, ['scripts/connect.mjs'], {env});
  assert.match(refreshed.stdout, /answered; 1 model listed/);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).providers.endpoint.models.map((m) => m.id), ['new-model']);

  // ...and kept exactly as saved when it can't be reached.
  const down = {providers: {endpoint: {name: 'Model endpoint', baseUrl: 'http://127.0.0.1:1/v1', api: 'openai-completions', apiKey: 'k', models: [model('old-model')]}}};
  writeFileSync(file, JSON.stringify(down));
  const offline = await run(process.execPath, ['scripts/connect.mjs'], {env});
  assert.match(offline.stdout, /Couldn't reach http:\/\/127\.0\.0\.1:1\/v1 just now, so I kept what was saved/);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), down);
});

test('connect.mjs tags a decision model (clef) by purpose and never defaults to one', async (t) => {
  const server = createServer((req, res) => {
    if (req.url !== '/v1/models') { res.statusCode = 404; return res.end(); }
    res.setHeader('content-type', 'application/json');
    // Sorted first alphabetically, which used to make it the default.
    res.end(JSON.stringify({data: [{id: 'clef-flash-q4_k_m'}, {id: 'clef:27b'}, {id: 'qwen3-27b'}]}));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());

  const agent = mkdtempSync(path.join(tmpdir(), 'dave-connect-'));
  const result = path.join(agent, 'endpoint.json');
  const child = run(process.execPath, ['scripts/connect.mjs', '--custom', '--result', result], {
    env: {...process.env, PI_CODING_AGENT_DIR: agent, ENDPOINT_NAME: 'Lab', ENDPOINT_URL: `http://127.0.0.1:${server.address().port}/v1`},
  });
  child.child.stdin.end(); // Enter on the model question: take the default
  await child;

  assert.equal(JSON.parse(readFileSync(result, 'utf8')).model, 'qwen3-27b');
  const models = JSON.parse(readFileSync(path.join(agent, 'models.json'), 'utf8')).providers.lab.models;
  assert.deepEqual(models.map((m) => [m.id, m.name]), [
    ['clef-flash-q4_k_m', '[decision-s1] clef-flash-q4_k_m'],
    ['clef:27b', '[decision-s1] clef:27b'],
    ['qwen3-27b', '[chat] qwen3-27b'],
  ], 'ids are untouched; only the display names carry the tag');
  assert.deepEqual(JSON.parse(readFileSync(path.join(agent, 'dave-connections.json'), 'utf8')).managed, ['endpoint', 'lab'], 'the new provider is recorded as DAVE\'s');
});
