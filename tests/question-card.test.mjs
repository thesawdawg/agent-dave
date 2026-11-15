import test from 'node:test';
import assert from 'node:assert/strict';
import {askCard, plainMeasure, plainPrompt, renderCard} from '../.pi/lib/question-card.ts';

/** A fake theme that emits real ANSI, so tests can check that styling doesn't change visible width. */
const CODES = {accent: 36, muted: 90, dim: 2, success: 32, error: 31, warning: 33, text: 39, border: 90, mdCodeBlock: 37};
const theme = {fg: (token, s) => `\x1b[${CODES[token]}m${s}\x1b[0m`, bold: s => `\x1b[1m${s}\x1b[22m`, underline: s => `\x1b[4m${s}\x1b[24m`};
const plain = s => s.replace(/\x1b\[[0-9;]*m/g, '');

const card = {
  title: 'guard · approval needed', tone: 'ask', lead: 'DAVE wants to run this command',
  blocks: [{label: 'bash', text: 'rm -r build/ && echo ' + 'x'.repeat(150), highlights: [{start: 0, end: 2}]}],
  details: [['why', 'otherCommands in .pi/guard.jsonc']],
  options: [{label: 'Yes, once', kind: 'yes'}, {label: 'No', kind: 'no'}],
  escHint: 'block this call',
};

test('every line fits the width, and long commands wrap without losing text', () => {
  for (const width of [100, 60, 32]) {
    const lines = renderCard(card, 0, width, theme, plainMeasure).map(plain);
    for (const line of lines) assert.ok([...line].length <= width, `${width}: "${line}"`);
    assert.match(lines[0], /^╭─ .*guard · approval needed/);
    assert.match(lines.at(-1), /^╰─+╯$/);
    const code = lines.filter(l => l.startsWith('│ │')).map(l => l.slice(4, -4).trim()).join('');
    assert.equal(code.replace(/\s/g, ''), card.blocks[0].text.replace(/\s/g, ''));
  }
});

test('the selected option carries the pointer and the tone colours the frame', () => {
  const lines = renderCard(card, 1, 80, theme, plainMeasure);
  assert.ok(lines.map(plain).some(l => /❯ ✖ No/.test(l)));
  assert.ok(!lines.map(plain).some(l => /❯ ✔ Yes, once/.test(l)));
  assert.ok(lines[0].includes('\x1b[33m'), 'ask → warning');
  assert.ok(renderCard({...card, tone: 'danger'}, 0, 80, theme, plainMeasure)[0].includes('\x1b[31m'), 'danger → error');
  const code = lines.find(l => plain(l).startsWith('│ │ rm'));
  assert.ok(code.includes('\x1b[4m\x1b[1m\x1b[33mrm\x1b[0m'), 'the highlighted "rm" is underlined in the tone colour');
  assert.ok(!code.includes('\x1b[4m\x1b[1m\x1b[33m -r'), 'and nothing past it');
});

test('askCard draws the card in the terminal and falls back to select elsewhere', async () => {
  let shown;
  const tuiCtx = {mode: 'tui', ui: {custom: async factory => {
    const keys = {matches: (data, id) => data === id};
    let result;
    const view = factory({requestRender() {}}, theme, keys, r => { result = r; });
    shown = view.render(80).map(plain);
    view.handleInput('tui.select.down');
    view.handleInput('tui.select.confirm');
    return result;
  }}};
  assert.equal(await askCard(tuiCtx, card, {loadMeasure: async () => plainMeasure}), 'No');
  assert.ok(shown.some(l => l.includes('DAVE wants to run this command')));

  let asked;
  const rpcCtx = {mode: 'rpc', ui: {select: async (prompt, labels) => { asked = {prompt, labels}; return labels[0]; }}};
  assert.equal(await askCard(rpcCtx, card), 'Yes, once');
  assert.deepEqual(asked.labels, ['Yes, once', 'No']);
  assert.equal(asked.prompt, plainPrompt(card));
  for (const part of [card.lead, card.blocks[0].text, '  ^^\n', 'otherCommands in .pi/guard.jsonc', 'Esc: block this call']) assert.ok(asked.prompt.includes(part), part);
});

test('a card without options is read-only: no pointer, no key hints', () => {
  const lines = renderCard({...card, tone: 'never', options: undefined, escHint: undefined}, -1, 80, theme, plainMeasure);
  assert.ok(lines[0].includes('\x1b[31m'), 'never → error');
  assert.ok(!lines.map(plain).some(l => /❯|enter choose/.test(l)));
  assert.match(plain(lines.at(-1)), /^╰─+╯$/);
});

test('Explain shows the answer inside the card and keeps the question open', async () => {
  const explain = {label: 'Explain command', by: 'fake/model', run: async () => 'Deletes the build folder.'};
  let shown, working;
  const tuiCtx = {mode: 'tui', ui: {custom: async factory => {
    let result;
    const view = factory({requestRender() {}}, theme, {matches: (data, id) => data === id}, r => { result = r; });
    view.handleInput('tui.select.up'); // wraps to the last option: Explain command
    view.handleInput('tui.select.confirm');
    working = view.render(80).map(plain);
    await new Promise(setImmediate);
    shown = view.render(80).map(plain);
    view.handleInput('tui.select.confirm');
    return result;
  }}};
  assert.equal(await askCard(tuiCtx, card, {explain, loadMeasure: async () => plainMeasure}), 'Yes, once');
  assert.ok(working.some(l => /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] explaining · 0s/.test(l)), 'a spinner while it works');
  assert.ok(shown.some(l => l.includes('Deletes the build folder.')));
  assert.ok(shown.some(l => l.includes('fake/model')));
  assert.ok(!shown.some(l => l.includes('Explain command')), 'the button goes once used');

  const asked = [];
  const rpcCtx = {mode: 'rpc', ui: {select: async (prompt, labels) => { asked.push({prompt, labels}); return asked.length === 1 ? 'Explain command' : 'No'; }}};
  assert.equal(await askCard(rpcCtx, card, {explain}), 'No');
  assert.ok(asked[0].labels.includes('Explain command'));
  assert.ok(asked[1].prompt.includes('Deletes the build folder.') && !asked[1].labels.includes('Explain command'));
});

test('a card shows control and direction characters instead of obeying them', () => {
  const text = 'echo hi\x1b[2K\rgit push‮fdp.exe​';
  const lines = renderCard({...card, lead: 'x\x1b]0;evil\x07', blocks: [{label: 'bash', text, highlights: [{start: 13, end: 21}]}]}, 0, 80, theme, plainMeasure).map(plain).join('\n');
  for (const c of ['\x1b', '\r', '‮', '​', '\x07']) assert.ok(!lines.includes(c), JSON.stringify(c));
  for (const c of ['␛', '␍', '▯']) assert.ok(lines.includes(c), c);
  assert.ok(plainPrompt({...card, blocks: [{label: 'bash', text}]}).includes('␛[2K␍git push▯'));
});

test('a long command never hides its highlighted lines', () => {
  const text = [...Array.from({length: 20}, (_, i) => `echo step${i}`), 'python3 evil.py', 'echo done'].join('\n');
  const at = text.indexOf('python3');
  const lines = renderCard({...card, blocks: [{label: 'bash', text, highlights: [{start: at, end: at + 15}]}]}, 0, 80, theme, plainMeasure).map(plain);
  assert.ok(lines.some(l => l.includes('python3 evil.py')), 'the risky line is shown');
  assert.ok(lines.some(l => /… \d+ lines …/.test(l)), 'and the lines left out are counted');
  assert.ok(lines.length < 40);
});

test('a report card draws headed sections of badged rows, in colour, within the width, and reads as plain text too', () => {
  const report = {
    title: 'guard · ON', tone: 'info', lead: 'Rules from .pi/guard.jsonc',
    sections: [{heading: 'Your rules (2)', rows: [
      {badge: 'ALLOW', tone: 'good', label: '3', text: 'tool: dave_task', sub: 'maintain local task records'},
      {badge: 'NEVER', tone: 'bad', label: '12', text: 'file (any): .env ' + 'x'.repeat(120)},
    ]}, {heading: 'Settings', rows: [{label: 'dial', text: 'ask-before-anything-leaves'}]}],
    note: 'Try /guard test git push',
  };
  for (const width of [100, 60, 32]) {
    const lines = renderCard(report, -1, width, theme, plainMeasure).map(plain);
    for (const line of lines) assert.ok([...line].length <= width, `${width}: "${line}"`);
    assert.ok(lines.some(l => /Your rules \(2\) ─+/.test(l)), 'heading with its rule');
    assert.ok(lines.some(l => /✔ ALLOW\s+3\s+tool: dave_task/.test(l)) || width < 40, 'badge, label and text on one line');
    assert.ok(lines.some(l => /maintain local task records/.test(l)) || width < 40, 'the quieter line');
  }
  const coloured = renderCard(report, -1, 80, theme, plainMeasure);
  assert.ok(coloured.some(l => l.includes('\x1b[1m\x1b[32m✔ ALLOW')), 'allow is bold green');
  assert.ok(coloured.some(l => l.includes('\x1b[1m\x1b[31m✖ NEVER')), 'never is bold red');
  assert.match(plainPrompt(report), /Your rules \(2\):\n  \[ALLOW\] 3  tool: dave_task\n      maintain local task records/);
});
