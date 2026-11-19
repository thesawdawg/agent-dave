import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  ATLAS_MAX_REPOS, EXPLAIN_PROMPT, LIST_JSON_FIELDS, PRIVATE_MODEL_ADVICE,
  buildAtlas, classifyRepo, explainRepo, listArgs, loadPrivateAllowed, parseRepoRef,
  publishAtlas, publishPlaceholder, savePrivateAllowed, validDir,
} from '../.pi/lib/repo-atlas.ts';

const root = mkdtempSync(path.join(tmpdir(), 'atlas-'));
const agentDir = path.join(root, 'agent');
const packageRoot = path.join(root, 'pkg');
import {mkdirSync, writeFileSync} from 'node:fs';
mkdirSync(path.join(packageRoot, 'repo-atlas'), {recursive: true});
writeFileSync(path.join(packageRoot, 'repo-atlas', 'index.html'), '<html></html>');
writeFileSync(path.join(packageRoot, 'repo-atlas', 'atlas.js'), '// js');
writeFileSync(path.join(packageRoot, 'repo-atlas', 'style.css'), '/* css */');

const repo = (name, extra = {}) => ({
  nameWithOwner: `thesawdawg/${name}`, description: `about ${name}`, repositoryTopics: [{name: 'cli'}],
  primaryLanguage: {name: 'TypeScript'}, pushedAt: '2025-01-01T00:00:00Z', updatedAt: '2025-01-02T00:00:00Z',
  visibility: 'PUBLIC', isFork: false, isArchived: false, ...extra,
});

const fakeGh = (list) => {
  const calls = [];
  return {
    calls,
    exec: async (cmd, args, opts) => {
      calls.push({cmd, args, env: opts?.env});
      return {code: 0, stdout: JSON.stringify(list), stderr: ''};
    },
  };
};
const fakeGet = (bodies) => {
  const calls = [];
  return {
    calls,
    get: async (url, opts) => {
      calls.push(url);
      for (const [match, reply] of Object.entries(bodies)) if (url.includes(match)) return reply;
      return {status: 404, body: ''};
    },
  };
};
const readmeBody = (text) => ({status: 200, body: JSON.stringify({content: Buffer.from(text).toString('base64')})});
const contentsBody = (names) => ({status: 200, body: JSON.stringify(names.map(n => ({name: n.replace(/\/$/, ''), type: n.endsWith('/') ? 'dir' : 'file'})))});

test('repo refs are strict: owner/name only, no traversal or options', () => {
  assert.deepEqual(parseRepoRef('thesawdawg/agent-dave'), {owner: 'thesawdawg', name: 'agent-dave'});
  assert.deepEqual(parseRepoRef('thesawdawg/.github'), {owner: 'thesawdawg', name: '.github'}, 'a leading dot repo is legal');
  for (const bad of ['a/b/c', '../x', 'OWNER/', '/repo', 'owner/r epo', '--help/x', 'x/../y', 'o/.', 'o/..'])
    assert.equal(parseRepoRef(bad), undefined, bad);
  // Folder arguments allow .github, spaces and Unicode, but never separators, controls or traversal.
  for (const good of ['.github', 'my folder', 'config_dir', 'docs']) assert.ok(validDir(good), good);
  for (const bad of ['..', '.', 'a/b', 'a\\b', 'a..b', 'x/../y', '', 'bad\x00name', 'trail\n'])
    assert.ok(!validDir(bad), JSON.stringify(bad));
});

test('a public list uses github.com argv only, filters owner and visibility, caps at 100', async () => {
  const gh = fakeGh([repo('one'), repo('two'), repo('other', {nameWithOwner: 'someone-else/x'}), repo('odd', {visibility: 'internal'})]);
  const get = fakeGet({'/readme': readmeBody('hello'), '/contents': contentsBody(['src/', 'README.md'])});
  const atlas = await buildAtlas('thesawdawg', {exec: gh.exec, get: get.get, includePrivate: false});
  const list = gh.calls.find(c => c.args[0] === 'repo');
  assert.deepEqual(list.args, listArgs('thesawdawg', false));
  assert.equal(list.env.GH_HOST, 'github.com');
  assert.ok(!('GH_TOKEN' in list.env), 'no credentials on the list call');
  assert.deepEqual(atlas.repos.map(r => r.name), ['one', 'two'], 'exact owner, public only');
  assert.equal(atlas.scope, 'public');
  assert.equal(atlas.truncated, false);

  const many = fakeGh(Array.from({length: ATLAS_MAX_REPOS + 1}, (_, i) => repo(`r${i}`)));
  const capped = await buildAtlas('thesawdawg', {exec: many.exec, get: fakeGet({'/readme': {status: 404, body: ''}, '/contents': {status: 404, body: ''}}).get, includePrivate: false});
  assert.equal(capped.repos.length, ATLAS_MAX_REPOS);
  assert.equal(capped.truncated, true, 'the 101st row reports truncation');
});

test('classification follows the deterministic precedence and shows its evidence', () => {
  assert.deepEqual(classifyRepo({topics: ['cli', 'server'], description: ''}), {label: 'Developer tools', basis: 'topic "cli"'});
  assert.deepEqual(classifyRepo({topics: ['api', 'library'], description: ''}), {label: 'Libraries', basis: 'topic "library"'});
  assert.equal(classifyRepo({topics: [], description: 'A Web App for things'}).label, 'Applications');
  assert.equal(classifyRepo({topics: [], description: 'plain words'}).label, 'Unclassified');
  assert.equal(classifyRepo({topics: [], description: '', readmeParagraph: 'A tutorial on widgets.'}).label, 'Learning & docs');
  assert.equal(classifyRepo({topics: [], description: '', readmeParagraph: 'no match here'}).label, 'Unclassified');
});

test('private scope queries visibility per repo, keeps private detail on gh api, rejects INTERNAL/unknown', async () => {
  const list = [repo('open'), repo('secret', {visibility: 'PRIVATE', pushedAt: '2026-01-01T00:00:00Z'})];
  const calls = [];
  const exec = async (cmd, args, opts) => {
    calls.push(args);
    if (args[0] === 'repo') return {code: 0, stdout: JSON.stringify(list), stderr: ''};
    const endpoint = args.at(-1); // api --hostname github.com --method GET <endpoint>
    if (endpoint.endsWith('/readme')) return {code: 0, stdout: JSON.stringify({content: Buffer.from('private readme').toString('base64')}), stderr: ''};
    if (endpoint.endsWith('/contents')) return {code: 0, stdout: JSON.stringify([{name: 'x', type: 'file'}]), stderr: ''};
    return {code: 0, stdout: JSON.stringify({full_name: 'thesawdawg/secret', visibility: 'private'}), stderr: ''};
  };
  const get = fakeGet({'/readme': readmeBody('public readme'), '/contents': contentsBody(['a'])});
  const atlas = await buildAtlas('thesawdawg', {exec, get: get.get, includePrivate: true});
  assert.equal(atlas.scope, 'private');
  const secret = atlas.repos.find(r => r.visibility === 'private');
  assert.ok(secret, 'PRIVATE (GraphQL enum) is normalized and kept when opted in');
  assert.equal(secret.detail?.readme, 'private readme', 'private README came back through gh api');
  const api = calls.filter(c => c[0] === 'api');
  assert.ok(api.some(c => c.at(-1) === 'repos/thesawdawg/secret/readme'), 'private detail read through gh api');
  assert.ok(api.every(c => c.includes('--hostname') && c.includes('github.com')), 'gh api targets github.com');
  assert.ok(!get.calls.some(u => u.includes('/secret/')), 'private detail never goes over anonymous HTTPS');

  // Opted out: the same private repo is filtered out entirely — never published.
  const off = fakeGh(list);
  const offAtlas = await buildAtlas('thesawdawg', {exec: off.exec, get: get.get, includePrivate: false});
  assert.deepEqual(offAtlas.repos.map(r => r.name), ['open'], 'private repos filtered when opt-in is off');
  assert.equal(offAtlas.scope, 'public');
  assert.ok(off.calls.some(c => c.args.includes('--visibility') && c.args.includes('public')), 'public listing constrains scope');

  const oddGh = fakeGh([repo('weird', {visibility: 'INTERNAL'})]);
  const out = await buildAtlas('thesawdawg', {exec: oddGh.exec, get: get.get, includePrivate: true});
  assert.equal(out.repos.length, 0, 'unknown visibility is dropped, never listed');
});

test('private consent config fails closed on a malformed file', () => {
  mkdirSync(agentDir, {recursive: true});
  const bad = path.join(agentDir, 'repo-atlas-bad', 'repo-atlas');
  mkdirSync(bad, {recursive: true});
  writeFileSync(path.join(bad, 'private.json'), 'not json{', {mode: 0o600});
  assert.equal(loadPrivateAllowed(path.join(agentDir, 'repo-atlas-bad')).size, 0, 'malformed config allows nothing');
  const good = path.join(agentDir, 'repo-atlas-good');
  savePrivateAllowed(good, 'thesawdawg', true);
  assert.ok(loadPrivateAllowed(good).has('thesawdawg'));
  savePrivateAllowed(good, 'thesawdawg', false);
  assert.equal(loadPrivateAllowed(good).size, 0);
});

test('explain ties the payload to the selected folder and needs consent for private', async () => {
  const gh = fakeGh([]);
  const get = fakeGet({'/readme': readmeBody('# Atlas\n\nFirst paragraph.'), '/contents/src': contentsBody(['map.ts', 'list.ts']), '/contents': contentsBody(['src/', 'README.md']), 'thesawdawg/atlas': {status: 200, body: JSON.stringify({visibility: 'public'})}});
  const deps = {exec: gh.exec, get: get.get, privateAllowed: () => false, hasUI: true, modelName: 'fake/model', confirm: async () => true};
  const out = await explainRepo({owner: 'thesawdawg', name: 'atlas', dir: 'src'}, deps);
  assert.equal(out.ok, true);
  assert.ok(out.text.startsWith(EXPLAIN_PROMPT), 'the safe prompt is verbatim');
  const payload = JSON.parse(out.text.slice(EXPLAIN_PROMPT.length).trim());
  assert.equal(payload.dir, 'src');
  assert.deepEqual(payload.entries, ['map.ts', 'list.ts'], 'the folder listing, not the root');
  assert.match(payload.readme, /First paragraph/);
  assert.equal(await explainRepo({owner: 'thesawdawg', name: 'atlas', dir: 'bogus'}, deps).then(r => r.ok), false, 'a dir that is not a listed top-level entry is rejected');

  // A private repo with consent declined: nothing reaches a model or the editor.
  const privGet = fakeGet({'/readme': readmeBody('x'), '/contents': contentsBody(['a'])});
  const api = {exec: async (cmd, args) => ({code: 0, stdout: JSON.stringify({full_name: 'thesawdawg/atlas', visibility: 'private'}), stderr: ''}), get: privGet.get};
  let prefilled;
  const refused = await explainRepo({owner: 'thesawdawg', name: 'atlas'}, {...api, privateAllowed: () => true, hasUI: true, provider: 'fake', modelId: 'model', confirm: async () => false, prefill: t => { prefilled = t; }});
  assert.equal(refused.ok, false);
  assert.equal(prefilled, undefined, 'declined consent sends nothing anywhere');
  const noUi = await explainRepo({owner: 'thesawdawg', name: 'atlas'}, {...api, privateAllowed: () => true, hasUI: false, provider: 'fake', modelId: 'model', confirm: async () => true});
  assert.equal(noUi.ok, false, 'private explain needs an interactive UI');
  const noPrefill = await explainRepo({owner: 'thesawdawg', name: 'atlas'}, {...api, privateAllowed: () => true, hasUI: true, provider: 'fake', modelId: 'model', confirm: async () => true});
  assert.equal(noPrefill.ok, false, 'private explain never becomes a notification — prefill required');
  const noModel = await explainRepo({owner: 'thesawdawg', name: 'atlas'}, {...api, privateAllowed: () => true, hasUI: true, modelId: 'model', confirm: async () => true, prefill: () => {}});
  assert.equal(noModel.ok, false, 'private explain requires a named provider AND model');
  // Consent flipped off mid-fetch: recheck before output still refuses.
  let on = true;
  const flipExec = async (cmd, args) => ({code: 0, stdout: JSON.stringify(args.at(-1).includes('/readme') ? {content: Buffer.from('x').toString('base64')} : args.at(-1).includes('/contents') ? [] : {full_name: 'thesawdawg/atlas', visibility: 'private'}), stderr: ''});
  const flip = await explainRepo({owner: 'thesawdawg', name: 'atlas'}, {exec: flipExec, get: privGet.get, privateAllowed: () => { const v = on; on = false; return v; }, hasUI: true, provider: 'fake', modelId: 'model', confirm: async () => true, prefill: () => {}});
  assert.equal(flip.ok, false, 'revocation mid-fetch blocks the private payload');
});

test('snapshots publish atomically 0600 in an owner dir with escaped data, and disable leaves a placeholder', () => {
  const atlas = {owner: 'thesawdawg', scope: 'public', generatedAt: 'now', truncated: false, repos: [classifyRepo.repo ?? {}], lab: []};
  atlas.repos = [{name: 'x', nameWithOwner: 'thesawdawg/x', description: '</script><script>x', topics: [], visibility: 'public', isFork: false, isArchived: false, kind: {label: 'Unclassified', basis: ''}}];
  const made = publishAtlas(packageRoot, agentDir, atlas);
  const dir = path.join(agentDir, 'repo-atlas', 'thesawdawg');
  assert.equal(made.dir, dir);
  assert.equal(statSync(dir).mode & 0o777, 0o700, 'owner dir is owner-only');
  const data = readFileSync(path.join(dir, 'data.js'), 'utf8');
  assert.equal(statSync(path.join(dir, 'data.js')).mode & 0o777, 0o600);
  assert.ok(data.includes('\\u003c/script>'), 'untrusted text is escaped in the data script');
  assert.ok(!data.includes('</script><script>'), 'no raw script-closing tag survives');
  assert.ok(existsSync(path.join(dir, 'index.html')));

  publishPlaceholder(agentDir, 'thesawdawg');
  const after = readFileSync(path.join(dir, 'data.js'), 'utf8');
  assert.ok(after.includes('placeholder'), 'private-off replaces the snapshot');
  assert.ok(!after.includes('</script>') && !after.includes('x.js'), 'no leftover private detail in the placeholder');
});

test('map refreshes the same owner snapshot with the selected repo enriched and highlighted', async () => {
  const list = Array.from({length: 14}, (_, i) => repo(`r${i}`, {pushedAt: `2025-01-${String(i + 1).padStart(2, '0')}T00:00:00Z`}));
  const gh = fakeGh(list);
  const get = fakeGet({'/readme': readmeBody('read'), '/contents': contentsBody(['x'])});
  const atlas = await buildAtlas('thesawdawg', {exec: gh.exec, get: get.get, includePrivate: false, focus: 'r0'});
  assert.equal(atlas.highlight, 'thesawdawg/r0');
  assert.ok(atlas.repos.find(r => r.name === 'r0')?.detail, 'the selected repo is enriched even outside the top 12');
  assert.ok(get.calls.some(u => u.includes('/r0/readme')));
});
