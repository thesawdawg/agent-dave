// One look for everything setup prints from Node: the same marks and palette as setup.sh. Colour and the "?" prompt mark appear
// only on a terminal (and never with NO_COLOR), so piped output and logs stay plain text.
export const fancy = Boolean(process.stdout.isTTY || process.env.FORCE_COLOR) && !process.env.NO_COLOR && process.env.TERM !== 'dumb';
export const paint = (code, text) => (fancy ? `\x1b[${code}m${text}\x1b[0m` : text);
export const say = (s = '') => process.stdout.write(`${s}\n`);
export const ok = (s) => say(`  ${paint('32', '✓')} ${s}`);
export const warn = (s) => say(`  ${paint('33', '!')} ${s}`);
export const note = (s) => say(`  ${paint('2', s)}`);

/** Styles a question such as "  Address [default]: " with a mark, a bold question and a dim default. Plain text off a terminal. */
export function q(question) {
  if (!fancy) return question;
  const m = question.match(/^(\s*)([\s\S]*?)(\s*\[[^\]]*\])?(:?\s*)$/);
  if (!m) return question;
  const [, lead, text, def = '', tail] = m;
  return `${lead}${paint('1;36', '?')} ${paint('1', text)}${paint('2', def)}${tail}`;
}

/** The DAVE banner, one colour per line (blue to cyan), as an array of lines. */
export function banner(lines) {
  const tint = ['1;36', '1;36', '1;96', '1;96', '1;94'];
  return lines.map((line, i) => `  ${paint(tint[i % tint.length], line)}`);
}
