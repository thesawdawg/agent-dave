import assert from 'node:assert/strict';
import test from 'node:test';
import { notifyReadable, renderToolResult } from '../.pi/lib/terminal-text.ts';

const theme = {
  fg: (token, text) => `<${token}>${text}</${token}>`,
};

test('terminal notices clear Pi’s faint style while bridge notices keep their original text and severity', () => {
  const messages = [];
  const ui = { theme, notify: (...args) => messages.push(args) };
  const text = 'First line\nSecond line\x1b[2K';

  notifyReadable({ mode: 'tui', hasUI: true, ui }, text, 'info');
  assert.deepEqual(messages[0], ['\x1b[22m<text>First line\nSecond line␛[2K</text>', 'info']);
  notifyReadable({ mode: 'rpc', hasUI: true, ui }, text, 'warning');
  assert.deepEqual(messages[1], [text, 'warning']);
});

test('tool output uses the readable panel foreground and preserves the collapsed preview', () => {
  const result = {
    content: [{ type: 'text', text: Array.from({ length: 30 }, (_, i) => `Line ${i + 1}`).join('\n') }],
  };
  const options = { keyText: () => 'Ctrl+O' };
  const collapsed = renderToolResult(result, { expanded: false }, theme, options).render(90).join('\n');
  const expanded = renderToolResult(result, { expanded: true }, theme, options).render(90).join('\n');

  assert.match(collapsed, /<toolTitle>Line 1/);
  assert.match(collapsed, /more lines.*Ctrl\+O/);
  assert.doesNotMatch(collapsed, /Line 30/);
  assert.match(expanded, /Line 30/);
  assert.doesNotMatch(expanded, /more lines/);
});
