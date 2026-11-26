// One look for everything setup prints from Node: the same marks and palette as setup.sh. Colour appears only on a terminal
// (and never with NO_COLOR), so piped output and logs stay plain text.
//
// Inside a panel that setup.sh opened (scripts/panel.sh exports DAVE_PANEL=1), every line goes inside that box: wrapped to
// DAVE_PANEL_WIDTH, between its edges, with [  OK  ] / [ WARN ] / [ FAIL ] status tags. Run on their own, the scripts print
// plain lines with ✓ and ! marks, as before.
export const fancy = Boolean(process.stdout.isTTY || process.env.FORCE_COLOR) && !process.env.NO_COLOR && process.env.TERM !== 'dumb';
export const paint = (code, text) => (fancy ? `\x1b[${code}m${text}\x1b[0m` : text);

/** True while setup.sh has a panel open around this script's output. */
const inPanel = () => process.env.DAVE_PANEL === '1';
/** A terminal that can move the cursor (to redraw an answered question), with or without colour. */
const cursor = Boolean(process.stdout.isTTY) && process.env.TERM !== 'dumb';
const ascii = process.env.DAVE_PANEL_ASCII === '1';

const ANSI = /\x1b\[[0-9;]*m/g;
/** The width a string takes on screen: its length without colour codes (every character setup prints is one column). */
export const visible = (s) => s.replace(ANSI, '').length;

/**
 * Splits text into lines of at most `max` visible characters, breaking at spaces and keeping runs of spaces (so columns stay
 * lined up). A word longer than a line is cut. A colour that is still on at a break is switched on again on the next line.
 * @param {string} text
 * @param {number} max
 * @returns {string[]}
 */
export function wrap(text, max) {
  const lines = [];
  let line = '', gap = '';
  const push = () => {
    lines.push(line);
    const codes = line.match(ANSI) ?? [];
    const last = codes[codes.length - 1];
    line = last && last !== '\x1b[0m' && last !== '\x1b[m' ? last : '';
  };
  for (const part of String(text).split(/( +)/)) {
    if (/^ +$/.test(part)) { gap = part; continue; }
    if (!part) continue;
    let word = part;
    if (visible(line) && visible(line) + gap.length + visible(word) > max) { push(); gap = ''; }
    if (visible(line)) { line += gap; gap = ''; }
    else if (!lines.length && gap) { line += gap; gap = ''; } // leading spaces of the first line are indentation
    while (visible(line) + visible(word) > max) {
      // Only a word with no colour inside is cut; a coloured one is moved whole to its own line.
      const plain = word.replace(ANSI, '');
      const room = max - visible(line);
      if (plain !== word || room <= 0) { if (visible(line)) push(); line += word; word = ''; break; }
      line += plain.slice(0, room); push(); word = plain.slice(room);
    }
    line += word;
  }
  if (visible(line) || !lines.length) lines.push(line);
  return lines;
}

/** A box drawn with single (┌─┐) or double (╔═╗) lines, `width` characters of text wide. */
export class Box {
  /**
   * @param {{style?: 'single' | 'double', width?: number}} [options]
   */
  constructor({style = 'single', width = Number(process.env.DAVE_PANEL_WIDTH) || 68} = {}) {
    const sets = ascii ? {single: '-|++++++', double: '=|++++++'} : {single: '─│┌┐└┘├┤', double: '═║╔╗╚╝╠╣'};
    /** @type {string[]} horizontal, vertical, top-left, top-right, bottom-left, bottom-right, left tee, right tee */
    this.g = [...sets[style]];
    this.width = width;
    this.edge = style === 'double' ? '1;96' : '2';
  }

  /** One line between the edges; `text` may carry colour and must fit. */
  row(text = '') {
    const pad = Math.max(0, this.width - visible(text));
    return `  ${paint(this.edge, this.g[1])} ${text}${fancy ? '\x1b[0m' : ''}${' '.repeat(pad)} ${paint(this.edge, this.g[1])}`;
  }

  /** Text after a prefix, wrapped, with continuation lines lined up under the text. */
  rows(text, prefix = '', code = '') {
    const pw = visible(prefix);
    return wrap(text, this.width - pw).map((line, i) => this.row(`${i ? ' '.repeat(pw) : prefix}${code && line ? paint(code, line) : line}`));
  }

  /** ┌─ TITLE ────── RIGHT ─┐ ; `right` may carry colour. */
  top(title, right = '') {
    const [h, , tl, tr] = this.g;
    const left = ` ${title} `;
    const n = this.width + 2 - 1 - visible(left) - (right ? visible(right) + 3 : 0);
    return `  ${paint(this.edge, tl + h)}${paint('1', left)}${paint(this.edge, h.repeat(Math.max(0, n)))}${right ? ` ${right} ${paint(this.edge, h)}` : ''}${paint(this.edge, tr)}`;
  }

  /** ├──────┤, or ├─ TITLE ───── RIGHT ─┤ ; `right` may carry colour. */
  rule(title = '', right = '') {
    const [h] = this.g, l = this.g[6], r = this.g[7];
    if (!title) return `  ${paint(this.edge, l + h.repeat(this.width + 2) + r)}`;
    const left = ` ${title} `;
    let n = this.width + 2 - 1 - visible(left) - (right ? visible(right) + 3 : 0);
    if (n < 1) { right = ''; n = this.width + 1 - visible(left); }
    return `  ${paint(this.edge, l + h)}${paint('1', left)}${paint(this.edge, h.repeat(Math.max(0, n)))}${right ? ` ${right} ${paint(this.edge, h)}` : ''}${paint(this.edge, r)}`;
  }
  bottom() { return `  ${paint(this.edge, this.g[4] + this.g[0].repeat(this.width + 2) + this.g[5])}`; }
}

const panel = () => new Box();
const write = (lines) => process.stdout.write(lines.map(l => `${l}\n`).join(''));
const TAGS = {ok: ['32', '  OK  '], warn: ['33', ' WARN '], fail: ['31', ' FAIL ']};
const tagged = (kind, s) => write(panel().rows(String(s), `${paint(`1;${TAGS[kind][0]}`, `[${TAGS[kind][1]}]`)} `));

/** Prints a line. Inside a panel the old two-space indent is dropped and any deeper indent kept as a hanging indent. */
export function say(s = '') {
  if (!inPanel()) return process.stdout.write(`${s}\n`);
  for (const line of String(s).split('\n')) {
    const indent = Math.max(0, line.match(/^ */)[0].length - 2);
    write(panel().rows(line.trimStart(), ' '.repeat(indent)));
  }
}
export const ok = (s) => (inPanel() ? tagged('ok', s) : say(`  ${paint('32', '✓')} ${s}`));
export const warn = (s) => (inPanel() ? tagged('warn', s) : say(`  ${paint('33', '!')} ${s}`));
/** True while setup.sh has a panel open, where long output is cut to a summary. */
export const panelOpen = inPanel;
export const fail = (s) => (inPanel() ? tagged('fail', s) : say(`  ${paint('31', '✗')} ${s}`));
export const note = (s) => (inPanel() ? write(panel().rows(String(s), ' '.repeat(9), '2')) : say(`  ${paint('2', s)}`));
/** A line led by a mark (such as ◆), with continuation lines indented past it. */
export const marked = (mark, s) => (inPanel() ? write(panel().rows(String(s), `${mark} `)) : say(`  ${mark} ${s}`));
/** A section heading, such as "GitHub, part 1: …"; inside a panel it gets a blank line above it. */
export const heading = (s) => (inPanel() ? write([panel().row(), ...panel().rows(String(s), '', '1;96')]) : say(`\n  ${paint('1;36', s)}`));

/** Styles a question such as "  Address [default]: " with a mark, a bold question and a dim default. Plain text off a terminal. */
export function q(question) {
  if (!fancy) return question;
  const m = question.match(/^(\s*)([\s\S]*?)(\s*\[[^\]]*\])?(:?\s*)$/);
  if (!m) return question;
  const [, lead, text, def = '', tail] = m;
  return `${lead}${paint('1;36', '?')} ${paint('1', text)}${paint('2', def)}${tail}`;
}

/**
 * The prompt to show for a question. Outside a panel: the question itself, styled. Inside one: the question is printed as
 * rows of the panel, and the prompt is an input line ("│ › ") that `answered` later redraws with its right edge.
 * @param {string} question  e.g. "  Model endpoint address [http://localhost:11434]: "
 * @returns {string} what to pass to readline (or write before reading)
 */
export function prompt(question) {
  if (!inPanel()) return q(question);
  const [, text = question, def = ''] = question.trim().match(/^([\s\S]*?)(\s*\[[^\]]*\])?:?$/) ?? [];
  write(panel().rows(`${paint('1', text)}${def ? paint('2', def) : ''}`, `${paint('1;96', '?')} `));
  // A blank line between the input line and the terminal's bottom edge (the cursor goes back up to the input line).
  if (cursor) process.stdout.write('\n\x1b[1A');
  return cursor ? `  ${paint('2', ascii ? '|' : '│')} ${paint('1;96', ascii ? '>' : '›')} ` : '';
}

/**
 * Redraws the input line of a question inside the panel, now that it has an answer: the box's right edge goes back on, and
 * a hidden answer shows as dots. Does nothing outside a panel.
 * @param {string} answer
 * @param {{hidden?: boolean}} [options]
 */
export function answered(answer, {hidden = false} = {}) {
  if (!inPanel()) return;
  const shown = !answer ? paint('2', '(default)') : hidden ? `${'•'.repeat(8)} ${paint('2', '(hidden)')}` : answer;
  const line = panel().row(`${paint('1;96', ascii ? '>' : '›')} ${shown}`);
  if (!cursor) return write([line]);
  // A terminal echoed the answer and a newline, so the input line is above the cursor (more than one line if it wrapped).
  const echoed = process.stdin.isTTY ? Math.max(1, Math.ceil((6 + (hidden ? answer.length : visible(answer))) / (process.stdout.columns || 80))) : 0;
  process.stdout.write(`${echoed ? `\x1b[${echoed}A` : ''}\r\x1b[J${line}\n`);
}

/** The DAVE banner, one colour per line (blue to cyan), as an array of lines. */
export function banner(lines) {
  const tint = ['1;36', '1;36', '1;96', '1;96', '1;94'];
  return lines.map((line, i) => `  ${paint(tint[i % tint.length], line)}`);
}
