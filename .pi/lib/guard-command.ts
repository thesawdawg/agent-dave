// How the guard reads a shell command line: split it into simple commands, see past wrappers
// like sudo/env/xargs, and match "command" rules against the words. Every word keeps its place in
// the original line, so an approval card can highlight exactly what a rule matched.

/** A character range in the original command line (end is exclusive). */
export type Span = { start: number; end: number };
/** One word of a command, where it sits in the original line. Quoted text reads as the word "_". */
export type Word = Span & { text: string };
/** The text of a quoted string, where that text starts in the line, and whether it was "double-quoted". */
type Quoted = { text: string; start: number; double: boolean };
/** One simple command of a line, as it reads in the line, with every way the guard reads it. */
export type Step = Span & {
  text: string;
  /** Its words, with and without wrappers like sudo in front (see commandWords). */
  variants: Word[][];
  /** The variants plus commands inside its quoted strings (bash -c "rm x"), for ask/never/check rules. */
  readings: Word[][];
  quoted: Quoted[];
};

/** Programs that run another command: "sudo rm x" is checked as both "sudo rm x" and "rm x". */
export const WRAPPERS = new Set(["sudo", "doas", "env", "nohup", "time", "nice", "exec", "command", "xargs", "timeout", "watch", "builtin"]);
// "&" separates commands, except in redirections like &> and 2>&1.
const SEPARATORS = /\|\||&&|[;|\n()`]|(?<![>&])&(?![>&])|\$\(/g;
/** Shell syntax that can come before a command: "if git push", "then rm x", "! cmd", "{ cmd". Skipped. */
const KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{", "}", "fi", "done", "esac"]);
/** Shell syntax whose words aren't a command at all: "for f in a b", "case $x in". The part is skipped. */
const HEADERS = new Set(["for", "select", "case", "function"]);
const QUOTES = /'([^']*)'|"((?:\\.|[^"\\])*)"/g;

/** A glob as a regex: * stays within one path segment, ** crosses them, ? is one character. */
export const globRe = (glob: string, flags = "i") =>
  new RegExp("^" + glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\0").replace(/\*/g, "[^/]*").replace(/\?/g, ".").replace(/\0/g, ".*") + "$", flags);
/** "/usr/bin/RM.exe" → "rm". */
export const baseWord = (w: string) => w.split(/[\\/]/).pop()!.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, "");
export const squash = (s: string) => s.trim().replace(/\s+/g, " ");

/**
 * The simple commands in a command line, one entry per command, each listing the ways it can be
 * read (with and without sudo/env/xargs in front), plus the quoted strings to check separately.
 * "cd x && sudo rm -rf y | tee z" → [[cd x]] [[sudo rm -rf y], [rm -rf y]] [[tee z]]
 */
export function commandWords(line: string, base = 0): { parts: Word[][][]; quoted: Quoted[] } {
  // Quoted strings become a separate " _ " word. startOf/endOf map each character of that
  // stand-in text back to the original line, so the "_" word spans the whole quoted string.
  const quoted: Quoted[] = [];
  let bare = "";
  const startOf: number[] = [], endOf: number[] = [];
  const keep = (from: number, to: number) => { for (let i = from; i < to; i++) { bare += line[i]; startOf.push(i); endOf.push(i + 1); } };
  let last = 0;
  for (const m of line.matchAll(QUOTES)) {
    keep(last, m.index);
    quoted.push({ text: m[1] ?? m[2], start: base + m.index + 1, double: m[2] !== undefined });
    const end = m.index + m[0].length;
    bare += " _ ";
    startOf.push(m.index, m.index, end);
    endOf.push(m.index, end, end);
    last = end;
  }
  keep(last, line.length);

  const parts: Word[][][] = [];
  let pieceStart = 0;
  const pieces: Span[] = [];
  for (const m of bare.matchAll(SEPARATORS)) { pieces.push({ start: pieceStart, end: m.index }); pieceStart = m.index + m[0].length; }
  pieces.push({ start: pieceStart, end: bare.length });
  for (const piece of pieces) {
    const all: Word[] = [...bare.slice(piece.start, piece.end).matchAll(/\S+/g)].map(m => {
      const from = piece.start + m.index, to = from + m[0].length;
      return { text: m[0], start: base + startOf[from], end: base + endOf[to - 1] };
    });
    // find ... -exec rm {} runs a second command
    const starts = [all, ...all.flatMap((w, i) => (/^-(exec|execdir|ok)$/.test(w.text) ? [all.slice(i + 1)] : []))];
    for (let words of starts) {
      const variants: Word[][] = [];
      while (words.length) {
        // Keywords and braces aren't programs: "then rm x" runs rm. Without this, a rule for rm never sees it.
        if (KEYWORDS.has(words[0].text)) { words = words.slice(1); continue; }
        if (HEADERS.has(words[0].text)) break;
        variants.push(words);
        if (/^[A-Za-z_]\w*=/.test(words[0].text)) { words = words.slice(1); continue; }
        if (!WRAPPERS.has(baseWord(words[0].text))) break;
        words = words.slice(1);
        while (words.length && /^(-|\d)/.test(words[0].text)) words = words.slice(1);
      }
      if (variants.length) parts.push(variants);
    }
  }
  return { parts, quoted };
}

/** commandWords without positions: each reading as a list of plain words. */
export function commandParts(line: string): { parts: string[][][]; quoted: string[] } {
  const { parts, quoted } = commandWords(line);
  return { parts: parts.map(variants => variants.map(words => words.map(w => w.text))), quoted: quoted.map(q => q.text) };
}

/** Every reading of every command, including text in quotes, so bash -c "rm x" doesn't slip past. */
export function commandsIn(line: string, depth = 0, base = 0): Word[][] {
  const { parts, quoted } = commandWords(line, base);
  const out = parts.flat();
  if (depth < 3) for (const q of quoted) out.push(...commandsIn(q.text, depth + 1, q.start));
  return out;
}

/** The words a "command" rule pattern matched ("git push" → the git and push words), or undefined. */
export function commandMatchHits(pattern: string, words: Word[]): Word[] | undefined {
  const [first, ...rest] = pattern.trim().split(/\s+/);
  if (!words.length || !globRe(first.toLowerCase()).test(baseWord(words[0].text))) return undefined;
  const hits = [words[0]];
  let at = 1;
  for (const want of rest) {
    const re = globRe(want);
    while (at < words.length && !re.test(words[at].text)) at++;
    if (at >= words.length) return undefined;
    hits.push(words[at++]);
  }
  return hits;
}

/**
 * Does a command rule match this command line? Returns the matched spans, or undefined for no match.
 * - "exact": the whole line must equal one of the rule's commands.
 * - "allow": every command in the line must be one the rule allows, so "pip install x && rm -rf ~"
 *   isn't waved through by an allow rule for pip install.
 * - "ask", "never", "check": any one command matching is enough.
 */
export function commandRuleHits(r: { command: string[]; exact?: boolean; mode: string }, line: string): Span[] | undefined {
  if (r.exact) {
    if (!r.command.some(p => squash(p) === squash(line))) return undefined;
    const start = line.length - line.trimStart().length;
    return [{ start, end: line.trimEnd().length }];
  }
  const hitsIn = (words: Word[]) => r.command.map(p => commandMatchHits(p, words)).find(Boolean);
  if (r.mode === "allow") {
    const { parts } = commandWords(line);
    const each = parts.map(variants => variants.map(hitsIn).find(Boolean));
    return parts.length > 0 && each.every(Boolean) ? each.flatMap(hits => hits!) : undefined;
  }
  const hits = commandsIn(line).flatMap(words => hitsIn(words) ?? []);
  return hits.length ? hits : undefined;
}

/**
 * The steps of a command line: each simple command it runs, in order, where it sits, and how it
 * reads. Commands run by $(…) or `…` inside double quotes are steps too, wherever the quotes are.
 */
export function shellSteps(line: string, base = 0, depth = 0): Step[] {
  const { parts, quoted } = commandWords(line, base);
  const steps: Step[] = parts.map(variants => {
    const first = variants[0];
    const start = first[0].start, end = first.at(-1)!.end;
    const inside = quoted.filter(q => q.start > start && q.start < end);
    const nested = inside.flatMap(q => commandsIn(q.text, 1, q.start));
    return { start, end, text: line.slice(start - base, end - base), variants, readings: [...variants, ...nested], quoted: inside };
  });
  if (depth < 3) {
    for (const q of quoted) if (q.double) for (const sub of substitutions(q.text)) steps.push(...shellSteps(sub.text, q.start + sub.start, depth + 1));
  }
  return steps;
}

/** The commands a double-quoted string runs: the insides of each $(…) and `…`, with where they start. */
function substitutions(text: string): Array<{ text: string; start: number }> {
  const found: Array<{ text: string; start: number }> = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\") { i++; continue; }
    if (text[i] === "`") {
      const end = text.indexOf("`", i + 1);
      if (end < 0) break;
      found.push({ text: text.slice(i + 1, end), start: i + 1 });
      i = end;
    } else if (text.startsWith("$(", i)) {
      let depth = 1, j = i + 2;
      for (; j < text.length && depth; j++) depth += text[j] === "(" ? 1 : text[j] === ")" ? -1 : 0;
      found.push({ text: text.slice(i + 2, depth ? j : j - 1), start: i + 2 });
      i = j - 1;
    }
  }
  return found;
}

/** Redirect targets that write nothing: /dev/null and friends, or another file descriptor (>&2, 2>&1). */
const HARMLESS_TARGET = /^(&(\d+|-)?|\/dev\/(null|stdout|stderr|tty))$/;

/** Does this step write a file through a redirection (> file, >> file, &> file)? */
function writesFile(step: Step): boolean {
  return step.variants[0].some((word, i, words) => {
    const at = word.text.lastIndexOf(">");
    if (at < 0) return false;
    const target = word.text.slice(at + 1) || words[i + 1]?.text || "";
    return !HARMLESS_TARGET.test(target);
  });
}

/**
 * Can an allow rule cover this step? Not if it writes a file through a redirection ("echo x > f"),
 * or runs a command hidden in double quotes ("echo "$(rm x)""): those go on to the next rule.
 */
export function allowable(step: Step): boolean {
  return !writesFile(step) && !step.quoted.some(q => q.double && /\$\(|`/.test(q.text));
}

/**
 * Does a command rule decide this step? Returns the matched spans, or undefined.
 * - "exact": the step, or the whole line, equals one of the rule's commands.
 * - "allow": one reading of the step itself matches, and the step is allowable().
 * - "ask", "never", "check": any reading matches, including commands inside its quotes.
 */
export function stepRuleHits(r: { command: string[]; exact?: boolean; mode: string }, step: Step, line: string): Span[] | undefined {
  const whole: Span[] = [{ start: step.start, end: step.end }];
  if (r.exact) return r.command.some(p => squash(p) === squash(step.text) || squash(p) === squash(line)) ? whole : undefined;
  const hitsIn = (words: Word[]) => r.command.map(p => commandMatchHits(p, words)).find(Boolean);
  if (r.mode === "allow") return allowable(step) ? step.variants.map(hitsIn).find(Boolean) : undefined;
  const hits = step.readings.flatMap(words => hitsIn(words) ?? []);
  return hits.length ? hits : undefined;
}
