import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, realpathSync, symlinkSync, writeFileSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import path from 'node:path';
import {globMayHitSecret, protection} from '../.pi/lib/guard-protect.ts';

const home = homedir();
const project = realpathSync(mkdtempSync(path.join(tmpdir(), 'dave-protect-')));
const level = (p) => protection(path.resolve(project, p.replace(/^~/, home)), project)?.level;

test('secrets are protected wherever they are, by name or by place', () => {
  for (const p of ['~/.ssh/id_ed25519', '~/.ssh/config', '~/.aws/credentials', '~/.pi/agent/auth.json', '~/.netrc', '~/.config/gh/hosts.yml',
    '.env', '.env.local', 'config/.env.production', 'deploy/server.pem', 'keys/id_rsa'])
    assert.equal(level(p), 'secret', p);
  for (const p of ['.env.example', 'keys/id_rsa.pub', 'notes.md', '~/.pi/agent/sessions/x.jsonl']) assert.notEqual(level(p), 'secret', p);
});

test("the guard's own files and agent config need RUN; instructions and CI ask", () => {
  for (const p of ['.pi/guard.jsonc', '.pi/guard.schema.json', '.pi/extensions/guard.ts', '.pi/lib/x.ts', '.pi/mcp.json', '.pi/settings.json', '.pi/checks.json', '~/.pi/agent/settings.json', '~/.bashrc'])
    assert.equal(level(p), 'guard', p);
  for (const p of ['AGENTS.md', '.vscode/tasks.json', '.envrc', '.github/workflows/ci.yml']) assert.equal(level(p), 'sensitive', p);
});

test('a symlink is judged by what it points at', () => {
  writeFileSync(path.join(project, '.env'), 'KEY=1');
  symlinkSync(path.join(project, '.env'), path.join(project, 'notes.txt'));
  assert.equal(level('notes.txt'), 'secret');
});

test('a glob counts as naming a secret when it would expand to one', () => {
  writeFileSync(path.join(project, 'server.pem'), 'key');
  writeFileSync(path.join(project, 'notes.md'), 'hi');
  for (const w of ['.e*', '.en?', '.[e]nv', '.{e,}nv', '*.pem', '~/.s*/id_*', '.env*']) assert.ok(globMayHitSecret(w, project), w);
  for (const w of ['*.md', 'src/*.ts', '.eslintrc*', 'missing/*']) assert.equal(globMayHitSecret(w, project), false, w);
  assert.equal(globMayHitSecret('*', path.join(project, 'sub')), false, 'a folder with no secrets in it');
});
