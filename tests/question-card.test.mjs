import test from 'node:test';
import assert from 'node:assert/strict';
import {askCard, plainMeasure, plainPrompt, renderCard, renderCardView} from '../.pi/lib/question-card.ts';
import {renderExplanationReader} from '../.pi/lib/explanation-reader.ts';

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
  assert.ok(code.includes('\x1b[4m\x1b[1m\x1b[39mrm\x1b[0m'), 'the highlighted "rm" is underlined in the normal text colour');
  assert.ok(!code.includes('\x1b[4m\x1b[1m\x1b[39m -r'), 'and nothing past it');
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

test('approval controls and explanations use the normal text foreground', () => {
  const styled = {
    fg: (token, text) => `<${token}>${text}</${token}>`,
    bold: text => text,
    underline: text => text,
  };
  const approval = renderCard({
    ...card,
    blocks: [{label: 'Full command', text: 'ls'}],
    sections: [{heading: 'Details', rows: [{text: 'Decision', sub: 'Review reason'}]}],
  }, 1, 80, styled, plainMeasure).join('\n');
  const runs = Array.from(approval.matchAll(/<text>(.*?)<\/text>/g), match => match[1]);
  for (const text of ['Full command', 'ls', 'otherCommands in .pi/guard.jsonc', 'Review reason', 'enter choose', 'esc block this call']) {
    assert.ok(runs.some(run => run.includes(text)), text);
  }

  const reader = renderExplanationReader({by: 'test model', text: 'Explanation', status: 'ready'}, 80, 12, 0, styled, plainMeasure).lines.join('\n');
  assert.match(reader, /<text>test model .*AI-written, can be wrong<\/text>/);
  assert.match(reader, /Esc back<\/text>/);
});

test('Explain opens a reading view: it scrolls, never answers, and reopens from cache', async () => {
  const command = 'rm -r build/ && echo ' + 'x'.repeat(150);
  const explainText = Array.from({length: 30}, (_, i) => `point ${i}: ` + 'word '.repeat(9)).join('\n\n');
  let runs = 0, component, result, release;
  const explain = {label: 'Explain command', by: 'fake/model', run: () => { runs++; return new Promise(r => { release = () => r(explainText); }); }};
  const keys = {matches: (data, id) => data === id};
  const ctx = {mode: 'tui', ui: {custom: (factory) => new Promise(resolve => {
    component = factory({terminal: {rows: 14}, requestRender() {}}, theme, keys, value => { result = value; resolve(value); });
  })}};
  const review = {...card, blocks: [{label: 'bash', text: command}], options: [{label: 'Yes, once', kind: 'yes', key: 'y'}, {label: 'No', kind: 'no', key: 'n'}]};
  const asked = askCard(ctx, review, {explain, loadMeasure: async () => plainMeasure});
  const view = () => component.render(32).map(plain); // narrow and short on purpose
  await new Promise(r => setTimeout(r, 0));
  component.handleInput('tui.select.down'); // options: Yes, No, Explain command
  component.handleInput('tui.select.down');
  component.handleInput('tui.select.confirm');
  const loading = view();
  assert.ok(loading.some(l => l.includes('Command explanation')), 'the reader opens at once');
  assert.ok(loading.some(l => l.includes('fake/model')) && loading.some(l => /Asking/.test(l)), 'a loading view while it works');
  assert.ok(!loading.some(l => l.includes('Yes, once')), 'no decision options in the reader');
  component.handleInput('\x1b'); // Esc while the request is still in flight
  const cardBack = view();
  assert.ok(cardBack.some(l => l.includes('Yes, once')) && cardBack.some(l => /❯.*Explain command/.test(l)), 'back to the review, pointer on Explain');
  component.handleInput('tui.select.confirm'); // reopen while pending: same request, no second run
  assert.ok(view().some(l => /Asking/.test(l)), 'the reader reopens on the in-flight request');
  assert.equal(runs, 1, 'a pending request is reused, not repeated');
  release();
  await new Promise(r => setTimeout(r, 0));
  const top = view();
  assert.ok(top.some(l => l.includes('point 0')), 'the answer opens at the top');
  assert.ok(top.every(l => [...l].length <= 32), 'no line overflows the narrow view');
  assert.ok(!top.some(l => l.includes('Yes, once') || l.includes('rm -r')), 'no command or choices clutter');
  component.handleInput('y'); // a card key must not answer from inside the reader
  await new Promise(r => setTimeout(r, 0));
  assert.equal(result, undefined);
  assert.ok(view().some(l => l.includes('Command explanation')), 'still reading');
  for (let i = 0; i < 30; i++) component.handleInput('tui.select.pageDown');
  const last = view();
  assert.ok(last.some(l => l.includes('point 29')), 'the last line is reachable in a short terminal');
  for (let i = 0; i < 30; i++) component.handleInput('tui.select.pageUp');
  assert.ok(view().some(l => l.includes('point 0')), 'scrolling back up reaches the top again');
  component.handleInput('\x1b'); // Esc: back to the review, unanswered
  const back = view();
  assert.ok(back.some(l => l.includes('Yes, once')), 'the review card returns');
  assert.ok(back.some(l => /❯.*Read explanation/.test(l)), 'the pointer lands on Read explanation');
  component.handleInput('tui.select.confirm'); // reopen: cached, no second model call
  await new Promise(r => setTimeout(r, 0));
  assert.ok(view().some(l => l.includes('point 0')));
  assert.equal(runs, 1, 'reopening reads the cache');
  component.handleInput('\x1b');
  component.handleInput('y');
  assert.equal(await asked, 'Yes, once');
});

test('on a select-only host the explanation is read separately, then Back returns to the choices', async () => {
  const explain = {label: 'Explain command', by: 'fake/model', run: async () => 'Deletes the build folder.\n\nSecond paragraph.'};
  const asked = [];
  const ctx = {mode: 'rpc', ui: {select: async (prompt, labels) => {
    asked.push({prompt, labels});
    return asked.length === 1 ? 'Explain command' : asked.length === 2 ? 'Back to the choices' : 'No';
  }}};
  assert.equal(await askCard(ctx, card, {explain}), 'No');
  assert.match(asked[1].prompt, /Command explanation/);
  assert.ok(asked[1].prompt.includes('fake/model') && asked[1].prompt.includes('Deletes the build folder.'));
  assert.ok(!asked[1].prompt.includes(card.blocks[0].text), 'the reading view carries no command blob');
  assert.deepEqual(asked[1].labels, ['Back to the choices'], 'the reading view only offers the way back');
  assert.ok(asked[2].labels.includes('Read explanation'), 'the answer stays cached as a re-open');
});

test('the reader shrinks its title when narrow and moves a tall provenance into the scrollable body', () => {
  const longBy = 'provider/' + 'x'.repeat(40);
  const text = Array.from({length: 20}, (_, i) => `para ${i}`).join('\n');
  const narrow = renderExplanationReader({by: 'fake/model', text, status: 'ready'}, 21, 9, 0, theme, plainMeasure);
  assert.ok(narrow.lines[0].includes('Explanation') && !narrow.lines[0].includes('Command explanation'), 'short title when the full one overflows');
  assert.ok(narrow.lines.every(l => [...plain(l)].length <= 21));
  const tall = renderExplanationReader({by: longBy, text, status: 'ready'}, 40, 10, 0, theme, plainMeasure).lines.map(plain);
  assert.ok(!tall.slice(0, 4).some(l => l.includes('provider')), 'a wrapped provenance is not pinned');
  assert.ok(tall.slice(0, 4).some(l => l.includes('AI-written, can be wrong')), 'a short note stays pinned');
  const bottom = renderExplanationReader({by: longBy, text, status: 'ready'}, 40, 10, 99, theme, plainMeasure).lines.map(plain).join('');
  assert.ok(bottom.includes('provider/xxxxx') && bottom.includes('can be wrong'), 'the full provenance scrolls at the bottom');
});

test('a card shows control and direction characters instead of obeying them', () => {
  const text = 'echo hi\x1b[2K\rgit push‮fdp.exe​';
  const lines = renderCard({...card, lead: 'x\x1b]0;evil\x07', blocks: [{label: 'bash', text, highlights: [{start: 13, end: 21}]}]}, 0, 80, theme, plainMeasure).map(plain).join('\n');
  for (const c of ['\x1b', '\r', '‮', '​', '\x07']) assert.ok(!lines.includes(c), JSON.stringify(c));
  for (const c of ['␛', '␍', '▯']) assert.ok(lines.includes(c), c);
  assert.ok(plainPrompt({...card, blocks: [{label: 'bash', text}]}).includes('␛[2K␍git push▯'));
});

test('a long command is shown in full, never condensed, and the risky line stays highlighted', () => {
  const text = [...Array.from({length: 20}, (_, i) => `echo step${i}`), 'python3 evil.py', 'echo done'].join('\n');
  const at = text.indexOf('python3');
  const lines = renderCard({...card, blocks: [{label: 'bash', text, highlights: [{start: at, end: at + 15}]}]}, 0, 80, theme, plainMeasure).map(plain);
  for (let i = 0; i < 20; i++) assert.ok(lines.some(l => l.includes(`echo step${i}`)), `step${i} is shown`);
  assert.ok(lines.some(l => l.includes('python3 evil.py')) && lines.some(l => l.includes('echo done')));
  assert.ok(!lines.some(l => /… \d+ lines …/.test(l)), 'nothing is left out');
});

test('a tall card scrolls inside its rows with the options pinned, and paging shows every line', () => {
  const body = Array.from({length: 60}, (_, i) => `line ${i}`);
  const at = body.join('\n').indexOf('line 45');
  const tall = {...card, blocks: [{label: 'bash', text: body.join('\n'), highlights: [{start: at, end: at + 7}]}]};
  const rows = 20;
  const first = renderCardView(tall, 0, 80, theme, plainMeasure, {rows, scroll: 0});
  assert.ok(first.lines.length <= rows && first.maxScroll > 0);
  assert.ok(first.focus > first.room, 'the highlighted line starts out of view, so the card opens scrolled to it');
  const seen = new Set();
  for (let scroll = 0; ; scroll += first.room - 2) {
    const win = renderCardView(tall, 0, 80, theme, plainMeasure, {rows, scroll});
    const text = win.lines.map(plain);
    assert.ok(text.length <= rows, 'never taller than the terminal');
    assert.ok(text.some(l => l.includes('Yes, once')) && text.some(l => l.includes('esc block this call')) && /^╰─+╯$/.test(text.at(-1)), 'options and hints are always visible');
    assert.ok(text.every(l => [...l].length <= 80));
    body.forEach(l => { if (text.some(t => t.includes(`│ ${l} `))) seen.add(l); });
    if (win.scroll >= win.maxScroll) break;
  }
  assert.equal(seen.size, body.length, 'every line was visible in some position');
  const middle = renderCardView(tall, 0, 80, theme, plainMeasure, {rows, scroll: 10}).lines.map(plain).join('\n');
  assert.match(middle, /▲ 10 more lines above/);
  assert.match(middle, /▼ \d+ more lines below/);
});

test('long titles, labels, headings and values wrap in full at any width instead of being cut or overflowing', () => {
  const long = 'a-very-long-name-' + 'x'.repeat(60);
  const wide = {title: `guard · ${long}`, tone: 'ask', lead: `Lead ${long}`,
    blocks: [{label: `label ${long}`, text: `body ${long}`}],
    details: [['folder', `/home/${long}/${long}`]],
    sections: [{heading: `heading ${long}`, rows: [{badge: 'ALLOW', tone: 'good', label: long, text: `row ${long}`, sub: `sub ${long}`}]}],
    note: `note ${long}`, options: [{label: `option ${long}`, kind: 'yes'}], escHint: 'x'};
  for (const width of [80, 40, 24]) {
    const lines = renderCard(wide, 0, width, theme, plainMeasure).map(plain);
    for (const line of lines) assert.ok([...line].length <= width, `${width}: "${line}"`);
    const text = lines.join('').replace(/[│┌┐└┘╭╮╰╯─❯✔▲●·\s]/g, '');
    for (const piece of ['guard', 'Lead', 'label', 'body', 'heading', 'row', 'sub', 'note', 'option', '/home/'])
      assert.ok(text.includes(piece), `${width}: "${piece}" is shown`);
    assert.equal(text.split('x'.repeat(60)).length - 1 >= 8 || text.split('x').length - 1 >= 8 * 60, true, `${width}: every long value is fully present`);
  }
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
  assert.ok(coloured.some(l => l.includes('\x1b[32m✔\x1b[0m\x1b[1m\x1b[39m ALLOW')), 'allow pairs a green glyph with bold text');
  assert.ok(coloured.some(l => l.includes('\x1b[31m✖\x1b[0m\x1b[1m\x1b[39m NEVER')), 'never pairs a red glyph with bold text');
  assert.match(plainPrompt(report), /Your rules \(2\):\n  \[ALLOW\] 3  tool: dave_task\n      maintain local task records/);
});

test('in the terminal UI a tall card opens on its risky line, pgup/pgdn scroll it, and the options never leave the screen', async () => {
  const body = Array.from({length: 60}, (_, i) => `line ${i}`);
  const at = body.join('\n').indexOf('line 45');
  const tall = {...card, blocks: [{label: 'bash', text: body.join('\n'), highlights: [{start: at, end: at + 7}]}]};
  let component, result;
  const keys = {matches: (data, id) => data === id};
  const ctx = {mode: 'tui', ui: {select: async () => undefined, custom: (factory) => new Promise(resolve => {
    component = factory({terminal: {rows: 24}, requestRender() {}}, theme, keys, value => { result = value; resolve(value); });
  })}};
  const asked = askCard(ctx, tall, {loadMeasure: async () => plainMeasure});
  await new Promise(r => setTimeout(r, 0));
  const view = () => component.render(80).map(plain);
  const opened = view();
  assert.ok(opened.length <= 24);
  assert.ok(opened.some(l => l.includes('line 45')), 'opens with the risky line in view');
  assert.ok(opened.some(l => l.includes('Yes, once')) && opened.some(l => l.includes('pgup/pgdn scroll')));
  component.handleInput('tui.select.pageDown');
  const down = view();
  assert.notDeepEqual(down, opened, 'pgdn moved the body');
  assert.ok(down.some(l => l.includes('Yes, once')), 'options pinned');
  for (let i = 0; i < 6; i++) component.handleInput('tui.select.pageUp');
  assert.ok(view().some(l => l.includes('line 0 ')) && view().some(l => l.includes('guard · approval needed')), 'back at the top: the title is there');
  component.handleInput('tui.select.confirm');
  assert.equal(await asked, 'Yes, once');
  assert.equal(result, 'Yes, once');
});
