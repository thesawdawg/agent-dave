import test from 'node:test';
import assert from 'node:assert/strict';
import {claim, release, yieldToLoadedCopy} from '../.pi/lib/single-copy.ts';

test('a second copy of DAVE steps aside instead of colliding; a reload of the same file does not', () => {
  const events = [];
  const pi = name => ({on: (event, handler) => events.push({name, event, handler})});
  const folder = 'file:///work/clone/.pi/extensions/dave.ts', installed = 'file:///home/u/.pi/agent/dave/.pi/extensions/dave.ts';

  assert.equal(yieldToLoadedCopy(pi('a'), 'dave', folder), false, 'the first copy runs');
  assert.equal(yieldToLoadedCopy(pi('b'), 'dave', installed), true, 'the installed copy yields');
  assert.equal(claim('dave', '/work/clone/.pi/extensions/dave.ts'), undefined, 'loading the holder again (a reload) is fine');

  const notes = [];
  events.find(e => e.name === 'b' && e.event === 'session_start').handler({}, {hasUI: true, ui: {notify: m => notes.push(m)}});
  assert.match(notes[0], /already loaded from \/work\/clone/);

  events.find(e => e.name === 'a' && e.event === 'session_shutdown').handler();
  assert.equal(claim('dave', '/home/u/.pi/agent/dave/.pi/extensions/dave.ts'), undefined, 'after the session ends, the next load decides again');
  release('dave', '/home/u/.pi/agent/dave/.pi/extensions/dave.ts');
});
