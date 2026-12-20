import test from 'node:test';
import assert from 'node:assert/strict';
import {withhold} from '../.pi/lib/guard-isolation.ts';

const toolResult = (id, text) => ({role: 'toolResult', toolCallId: id, toolName: 'read', content: [{type: 'text', text}], isError: false, timestamp: 1});
const keyA = JSON.stringify(['local', 'one', 'http://127.0.0.1:11434/v1']);
const keyB = JSON.stringify(['cloud', 'big', 'https://api.example.com/v1']);

test('a trusted read is withheld from every other model until shared', () => {
  const read = toolResult('call-1', 'the file text');
  const other = toolResult('call-2', 'ordinary result');
  const log = new Map([['call-1', keyA]]);

  const forB = withhold([read, other], log, keyB, new Set());
  assert.equal(forB.withheld, 1);
  assert.notEqual(forB.messages[0], read);
  assert.match(forB.messages[0].content[0].text, /read under trusted reads for local\/one/);
  assert.match(forB.messages[0].content[0].text, /withheld from cloud\/big/);
  assert.equal(forB.messages[1], other, 'untouched messages keep their identity');

  const forA = withhold([read, other], log, keyA, new Set());
  assert.equal(forA.withheld, 0);
  assert.equal(forA.messages[0], read);

  const shared = withhold([read, other], log, keyB, new Set([`call-1 ${keyB}`]));
  assert.equal(shared.withheld, 0);
  assert.equal(shared.messages[0], read);
});
