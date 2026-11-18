// The classifier corpus: one line per command shape, saying the effect the guard should see and the
// mode it should reach under the plain balanced dial with no rules. Add a line when a command shape
// changes classification; keep it to the shapes that matter (the floor, writes, network, tar).
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {validate} from '../.pi/lib/guard-config.ts';
import {decide} from '../.pi/lib/guard-decide.ts';

const corpus = readFileSync(new URL('./fixtures/guard-corpus.jsonl', import.meta.url), 'utf8')
  .trim().split('\n').map((line) => JSON.parse(line));

// The reference policy: no rules and no otherCommands, so the effect and the dial decide alone.
const config = validate({rules: [], noOneToAsk: 'never'}, 'corpus');

test('the corpus: every command classifies to its documented effect and mode', async (t) => {
  for (const row of corpus) {
    await t.test(row.command, () => {
      const cwd = mkdtempSync(path.join(tmpdir(), 'dave-corpus-'));
      for (const f of row.files ?? []) {
        const p = path.join(cwd, f);
        mkdirSync(path.dirname(p), {recursive: true});
        writeFileSync(p, 'x');
      }
      const d = decide(config, 'bash', {command: row.command}, cwd);
      const worst = (d.steps ?? []).reduce((a, s) => (s.mode !== 'allow' ? s : a), undefined);
      const facts = worst?.effect ?? d.effect;
      if (row.effect) assert.equal(facts?.effect, row.effect, `${row.command}: effect`);
      assert.equal(d.mode, row.mode, `${row.command}: mode (${d.source})`);
      if (row.personOnly) assert.ok(d.personOnly || worst?.personOnly, `${row.command}: a person must answer`);
    });
  }
});
