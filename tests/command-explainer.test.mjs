import test from 'node:test';
import assert from 'node:assert/strict';
import {explainCall} from '../.pi/lib/command-explainer.ts';

test('the explainer gets only the command, as untrusted data, and its answer is made terminal-safe', async () => {
  let sent;
  const registry = {complete: async (model, context, options) => {
    sent = {model, context, options};
    return {stopReason: 'stop', content: [{type: 'thinking', thinking: 'hm'}, {type: 'text', text: 'Deletes \x1b[31mbuild\x1b[0m.\x07\n\tDone \x1b]8;;http://x\x07'}]};
  }};
  assert.equal(await explainCall(registry, {id: 'm'}, {tool: 'bash', text: 'rm -r build/', folder: '/work'}), 'Deletes build.\n  Done');
  assert.equal(sent.context.messages.length, 1, 'no conversation history');
  assert.ok(sent.context.messages[0].content.includes('rm -r build/') && sent.context.messages[0].content.includes('/work'));
  const tag = /<(untrusted-[0-9a-f]{8,})>/.exec(sent.context.messages[0].content)?.[1];
  assert.ok(tag && sent.context.messages[0].content.includes(`</${tag}>`), 'a random tag around the call, so it cannot close it early');
  assert.ok(sent.context.systemPrompt.includes('untrusted-'));
  assert.match(sent.context.systemPrompt, /untrusted/i);
  assert.equal(sent.context.tools, undefined, 'no tools');
  assert.ok(sent.options.signal instanceof AbortSignal);
  await assert.rejects(explainCall({complete: async () => ({stopReason: 'error', errorMessage: 'no key', content: []})}, {}, {tool: 'bash', text: 'ls', folder: '/'}), /no key/);
});
