import test from 'node:test';
import assert from 'node:assert/strict';
import {homedir} from 'node:os';
import {outboundFolder, outboundInput, outboundText} from '../.pi/lib/guard-disclose.ts';

test('helper models get secrets masked, home folded to ~, and strings cut at 400', () => {
  const text = outboundText(`curl -H "Authorization: Bearer sk-abcdef0123456789" ${homedir()}/x`);
  assert.ok(!text.includes('sk-abcdef0123456789'), 'the token is masked');
  assert.ok(!text.includes(homedir()), 'the home path is folded');
  assert.ok(text.includes('~/x'));
  assert.equal(outboundFolder(homedir()), '~');
  assert.equal(outboundFolder('/srv' + homedir()), '/srv' + homedir(), 'not folded mid-path');
  assert.equal(outboundText('key sk-abcdefghijklmnopqrstuv'), 'key ***', 'an all-letter key is masked too');

  const out = outboundInput({path: 'a', content: 'x'.repeat(1000), nested: {k: 'AKIA1234567890ABCDEF'}});
  assert.equal(out.path, 'a');
  assert.match(out.content, /^x{400}… \[600 more characters not sent\]$/);
  assert.equal(out.nested.k, '***');
});
