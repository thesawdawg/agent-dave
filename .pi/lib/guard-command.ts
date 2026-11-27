// How the guard reads a shell command line: split it into the simple commands ("steps") it runs,
// see past wrappers like sudo/env/xargs and shell keywords, read each word the way the shell will
// (quotes removed, escapes applied), and match "command" rules against those words. Every word keeps
// its place in the original line, so an approval card can highlight exactly what a rule matched.
//
// It is a careful reader, not a shell: when a command is built at run time ($G push, eval, piping
// text into sh), the step is marked dynamic so the guard never allows it without asking.

import { SHELL_LANGUAGE, leadingHeredoc, type StepHeredoc } from "./guard-heredoc.ts";

/** A character range in the original command line (end is exclusive). */
export type Span = { start: number; end: number };
/**
 * One word of a command. `text` is what the shell will pass (quotes and escapes undone), `raw` is
 * how it was written, and `bare` is `raw` with quoted characters masked, for finding redirections.
 */
export type Word = Span & { text: string; raw: string; bare: string };
/** The text of a quoted string, where that text starts in the line, and whether it was "double-quoted". */
type Quoted = { text: string; start: number; double: boolean };
/** One simple command of a line, as it reads in the line, with every way the guard reads it. */
export type Step = Span & {
  text: string;
  /** Its words, with and without wrappers like sudo in front ("sudo rm x" → [sudo rm x], [rm x]). */
  variants: Word[][];
  /** The variants plus every other way it may run something: code given to sh -c or eval, quoted commands. */
  readings: Word[][];
  quoted: Quoted[];
  /** The program it runs, after wrappers: "/usr/bin/sudo rm x" → "rm". */
  program: string;
  /** Why this command is only decided at run time ($G push, eval, text piped into sh), if it is. */
  dynamic?: string;
  /** True for a command found inside another (bash -c '...', "$(...)"), not written at the top level. */
  nested?: boolean;
  /** A supported leading heredoc this step is: the header is the command, the body is data to it. */
  heredoc?: StepHeredoc;
};

/** Programs that run another command: "sudo rm x" is checked as both "sudo rm x" and "rm x". */
export const WRAPPERS = new Set([
  "sudo", "doas", "env", "nohup", "time", "nice", "exec", "command", "xargs", "timeout", "watch", "builtin", "eval",
  "setsid", "stdbuf", "strace", "ltrace", "ionice", "chrt", "taskset", "flock", "unbuffer", "chroot", "coproc", "nocorrect",
  "busybox", "pkexec", "runuser", "setpriv", "unshare", "nsenter", "systemd-run", "firejail", "bwrap",
]);
/** Wrapper flags that take the next word as their value ("env -u X cmd": X isn't the command). */
const WRAPPER_VALUE_FLAGS: Record<string, RegExp> = {
  env: /^(-u|--unset|-C|--chdir)$/, sudo: /^(-u|-g|-C|-D|-h|-p|-r|-t|-T|-U|-R)$/, doas: /^(-u|-C)$/, pkexec: /^--user$/,
  timeout: /^(-s|-k|--signal|--kill-after)$/, time: /^(-o|-f|--output|--format)$/, stdbuf: /^(-i|-o|-e)$/, exec: /^-a$/,
  strace: /^(-o|-e|-p|-u|-s|-E|-O|-S|-a|-I|-b|-P|-X)$/, ltrace: /^(-o|-e|-p|-u|-s|-a|-l|-n)$/,
  runuser: /^(-u|-g|-G|-c)$/, nsenter: /^(-t|-S|-G|-F|-w|-W)$/, "systemd-run": /^(-p|-u|-E|-G|--unit|--property)$/,
};
/** Wrappers whose first word after the flags isn't the command: "flock FILE cmd", "chroot DIR cmd". */
const WRAPPER_OPERANDS: Record<string, number> = { flock: 1, chroot: 1 };
// "&" and "|" separate commands, except in redirections like &>, 2>&1 and >|.
// "|&" pipes stdout and stderr: it separates like "|" and is read as one.
const SEPARATORS = /\|&|\|\||&&|[;\n()`]|(?<!>)\||(?<![>&])&(?![>&])|\$\(/g;
/** Shell syntax that can come before a command: "if git push", "then rm x", "! cmd", "{ cmd". Skipped. */
const KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{", "}", "fi", "done", "esac"]);
/** Shell syntax whose words aren't a command at all: "for f in a b", "case $x in". The part is skipped. */
const HEADERS = new Set(["for", "select", "case"]);
/** Shells: given -c, they run the next word as a command line. */
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "ash", "mksh", "fish", "su", "script"]);
/** Programs that run code they read from a pipe or a redirect when given no script. */
export const READS_CODE = new Set([...SHELLS, "source", ".", "python", "python3", "node", "perl", "ruby", "php", "deno", "bun", "lua", "tclsh"]);
/** Interpreters and the flags that make them run code written on the command line. */
const INLINE_CODE: Record<string, RegExp> = {
  python: /^-\w*c$/, python3: /^-\w*c$/, node: /^(-e|-p|--eval|--print)$/, deno: /^eval$/, bun: /^(-e|--eval)$/,
  perl: /^-\w*[eE]$/, ruby: /^-\w*e$/, php: /^-r$/, lua: /^-e$/, osascript: /^-e$/, awk: /system\s*\(/,
};
/** Programs that print their arguments instead of running them: quoted text after them is only text. */
const PRINTERS = new Set(["echo", "printf"]);
/** Programs that only read the files they're given (find and git only for their read-only forms). echo and printf only print their words and cd only moves, so a path among them is read at most. */
const READ_ONLY = new Set(["echo", "printf", "cd", "pushd", "popd", "cat", "head", "tail", "less", "more", "wc", "ls", "stat", "file", "grep", "egrep", "fgrep", "rg",
  "diff", "cmp", "md5sum", "sha1sum", "sha256sum", "sha512sum", "du", "tree", "realpath", "readlink", "basename", "dirname", "jq", "yq", "nl", "od", "xxd", "hexdump", "strings"]);
/** Programs that change every path they're given, and ones that change only the last (the destination). */
export const CHANGES_ALL = new Set(["rm", "rmdir", "mv", "touch", "mkdir", "chmod", "chown", "chgrp", "truncate", "shred", "tee", "unlink"]);
export const CHANGES_LAST = new Set(["cp", "install", "ln"]);
/** Programs whose words are values, not files: a $VAR after them isn't a path. */
const NOT_FILES = new Set(["echo", "printf", "cd", "pushd", "popd"]);
/** Programs that set variables from "NAME=value" words: the value is text, not a file the command touches. */
export const ASSIGNERS = new Set(["export", "local", "declare", "typeset", "readonly"]);
/** $NAME or ${NAME} other than $HOME: a path that holds one is only known when the command runs. */
const UNKNOWN_VAR = /\$\{?(?!HOME(?![A-Za-z0-9_]))[A-Za-z_]/;
/** An assignment word, NAME=value. */
export const ASSIGNMENT = /^[A-Za-z_]\w*=/;
// git commands that only look at a working directory: their -C directory counts as read, not written.
const GIT_INSPECT = new Set(["status", "diff", "log", "show", "ls-files", "blame", "grep", "rev-parse", "describe"]);
// git commands that don't change the files they name (add and commit change git's records, not the files).
const GIT_READ_ONLY = new Set([...GIT_INSPECT, "branch", "remote", "add", "commit"]);
/** Short and long flags that make git branch or git tag change refs instead of listing them. */
const GIT_REF_CHANGE = /^(-[A-Za-z]*[dDmMcCfu][A-Za-z]*|--(delete|move|copy|force|set-upstream-to|unset-upstream|edit-description|track|no-track|create-reflog|annotate|sign|message|file)\b.*)$/;

/**
 * Whether a subcommand is proved to only inspect the directory -C points at: the inspecting ones,
 * and the listing forms of the ones that can also change things (git branch --show-current, git tag,
 * git stash list, git remote -v, git config --get). `rest` is the words after the subcommand.
 */
export function gitReadsDirectory(sub?: string, rest: readonly Word[] = []): boolean {
  if (sub === undefined) return false;
  if (GIT_INSPECT.has(sub)) return true;
  const args = rest.map(w => w.text);
  const operands = args.filter(a => !a.startsWith("-"));
  if (sub === "branch" || sub === "tag") return !operands.length && !args.some(a => GIT_REF_CHANGE.test(a));
  if (sub === "stash") return operands[0] === "list" || operands[0] === "show";
  if (sub === "remote") return !operands.length || operands[0] === "get-url";
  if (sub === "config") return args.some(a => /^(--get|--get-all|--get-regexp|--list|-l)$/.test(a));
  return false;
}

/** Find Git's subcommand and literal working-directory operands. Unmodeled global flags may change its behavior. */
export function gitInvocation(words: Word[]): { sub?: string; subIndex?: number; directories: Word[]; opaque: boolean } {
  const directories: Word[] = [];
  let i = 1;
  for (; i < words.length && words[i].text.startsWith("-"); i++) {
    const flag = words[i].text;
    if (flag === "-C") {
      const dir = words[++i];
      if (!dir || !dir.text || /[$`*?[{}]/.test(dir.text) || dir.text.split(/[\\/]/).includes("..") || (dir.text.startsWith("~") && !dir.raw.startsWith("~/")))
        return { directories, opaque: true };
      directories.push(dir);
    } else if (!["--no-pager", "--paginate", "-p", "-P", "--literal-pathspecs", "--glob-pathspecs", "--noglob-pathspecs", "--icase-pathspecs", "--no-optional-locks", "--version", "--help"].includes(flag)) {
      return { directories, opaque: true };
    }
  }
  return { sub: words[i]?.text, subIndex: i, directories, opaque: false };
}

/** Find a literal inline jq filter, not a file operand or a filter that can load more code. */
export function jqInlineFilter(words: Word[]): Word | undefined {
  for (const word of words.slice(1)) {
    if (/^-[nrRscCaSMje]+$/.test(word.text) || /^--(?:null-input|raw-input|slurp|compact-output|raw-output|ascii-output|sort-keys|monochrome-output|color-output|join-output|exit-status)$/.test(word.text)) continue;
    if (!/^'[^']*'$/.test(word.raw) && !/^"[^"$`\\]*"$/.test(word.raw)) return undefined;
    return word;
  }
}

/** A glob as a regex: * stays within one path segment, ** crosses them, ? is one character. */
export const globRe = (glob: string, flags = "i") =>
  new RegExp("^" + glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\0").replace(/\*/g, "[^/]*").replace(/\?/g, ".").replace(/\0/g, ".*") + "$", flags);
/** "/usr/bin/RM.exe" → "rm". */
export const baseWord = (w: string) => w.split(/[\\/]/).pop()!.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, "");
export const squash = (s: string) => s.trim().replace(/\s+/g, " ");

const MASK = "\u0001";

/** Decode $'…' text: \n, \t, \xHH, \NNN and the other C escapes. */
function ansiC(s: string): string {
  const named: Record<string, string> = { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", v: "\v", "\\": "\\", "'": "'", '"': '"', "?": "?" };
  return s.replace(/\\(x[0-9a-fA-F]{1,2}|[0-7]{1,3}|.)/g, (_m, e: string) =>
    e[0] === "x" ? String.fromCharCode(parseInt(e.slice(1), 16)) : /^[0-7]/.test(e) ? String.fromCharCode(parseInt(e, 8)) : named[e] ?? e);
}

/** Where $'…' starting at `from` (the $) ends, just past its closing quote. */
function ansiCEnd(text: string, from: number): number {
  let j = from + 2;
  while (j < text.length && text[j] !== "'") j += text[j] === "\\" ? 2 : 1;
  return Math.min(text.length, j + 1);
}

/** A word as the shell passes it: quotes removed, backslash escapes and $'…' applied. */
export function unquote(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length;) {
    const c = raw[i];
    if (c === "\\") { if (raw[i + 1] !== "\n") out += raw[i + 1] ?? ""; i += 2; continue; }
    if (c === "'") {
      const end = raw.indexOf("'", i + 1);
      out += raw.slice(i + 1, end < 0 ? raw.length : end);
      i = end < 0 ? raw.length : end + 1;
      continue;
    }
    if (c === "$" && raw[i + 1] === "'") {
      const end = ansiCEnd(raw, i);
      out += ansiC(raw.slice(i + 2, raw[end - 1] === "'" ? end - 1 : end));
      i = end;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < raw.length && raw[j] !== '"') {
        if (raw[j] === "\\" && /[$`"\\\n]/.test(raw[j + 1] ?? "")) { if (raw[j + 1] !== "\n") out += raw[j + 1]; j += 2; }
        else out += raw[j++];
      }
      i = j + 1;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/**
 * Mask what the shell won't split on (quoted text, escapes, $((…)) arithmetic) and blank out
 * comments, keeping every character at its place. Separators and spaces are then found in `bare`.
 */
function scan(line: string, base: number): { bare: string; quoted: Quoted[] } {
  let bare = "";
  const quoted: Quoted[] = [];
  let wordStart = true;
  const mask = (from: number, to: number) => { bare += MASK.repeat(to - from); wordStart = false; return to; };
  for (let i = 0; i < line.length;) {
    const c = line[i];
    if (c === "\\") { i = mask(i, Math.min(line.length, i + 2)); continue; }
    if (c === "'") {
      const end = line.indexOf("'", i + 1);
      const stop = end < 0 ? line.length : end + 1;
      quoted.push({ text: line.slice(i + 1, end < 0 ? line.length : end), start: base + i + 1, double: false });
      i = mask(i, stop);
      continue;
    }
    if (c === "$" && line[i + 1] === "'") {
      const stop = ansiCEnd(line, i);
      quoted.push({ text: ansiC(line.slice(i + 2, stop - 1)), start: base + i + 2, double: false });
      i = mask(i, stop);
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < line.length && line[j] !== '"') j += line[j] === "\\" ? 2 : 1;
      const stop = Math.min(line.length, j + 1);
      quoted.push({ text: line.slice(i + 1, Math.min(j, line.length)), start: base + i + 1, double: true });
      i = mask(i, stop);
      continue;
    }
    if (line.startsWith("$((", i)) {
      // Arithmetic is one word. It can still run $(…) inside, so it's kept like double-quoted text.
      let depth = 0, j = i + 1;
      for (; j < line.length; j++) { depth += line[j] === "(" ? 1 : line[j] === ")" ? -1 : 0; if (!depth) break; }
      const stop = Math.min(line.length, j + 1);
      quoted.push({ text: line.slice(i + 3, Math.max(i + 3, stop - 2)), start: base + i + 3, double: true });
      i = mask(i, stop);
      continue;
    }
    if (c === "#" && wordStart) {
      const end = line.indexOf("\n", i);
      const stop = end < 0 ? line.length : end;
      bare += " ".repeat(stop - i);
      i = stop;
      continue;
    }
    bare += c;
    wordStart = /[\s;&|()`]/.test(c);
    i++;
  }
  return { bare, quoted };
}

/** A part of a line between separators, and what came before it. */
type Piece = Span & { after: string; afterOutput: boolean; heredoc?: StepHeredoc };

/** A line's pieces: the stretches between separators, each noting the separator before it. */
function piecesOf(bare: string): Piece[] {
  const pieces: Piece[] = [];
  let pieceStart = 0, after = "", backticks = 0;
  for (const m of bare.matchAll(SEPARATORS)) {
    pieces.push({ start: pieceStart, end: m.index, after, afterOutput: false });
    if (m[0] === "`") backticks++;
    // A piece right after a closing ")" or "`" continues a command that began with that output.
    after = m[0] === "`" ? (backticks % 2 ? "`open" : "`close") : m[0] === "|&" ? "|" : m[0];
    pieceStart = m.index + m[0].length;
  }
  pieces.push({ start: pieceStart, end: bare.length, after, afterOutput: false });
  for (const piece of pieces) piece.afterOutput = piece.after === ")" || piece.after === "`close";
  return pieces;
}

/**
 * The simple commands in a command line, one entry per command, each listing the ways it can be
 * read (with and without sudo/env/xargs in front), plus the quoted strings to check separately.
 * "cd x && sudo rm -rf y | tee z" → [[cd x]] [[sudo rm -rf y], [rm -rf y]] [[tee z]]
 */
export function commandWords(line: string, base = 0, heredocs = false): { parts: Array<{ variants: Word[][]; piece: Piece }>; quoted: Quoted[] } {
  const { bare, quoted: scanned } = scan(line, base);
  let quoted = scanned;
  const parts: Array<{ variants: Word[][]; piece: Piece }> = [];
  const emit = (piece: Piece, b: string) => {
    const all: Word[] = [...b.slice(piece.start, piece.end).matchAll(/\S+/g)].map(m => {
      const from = piece.start + m.index, to = from + m[0].length;
      const raw = line.slice(from, to);
      return { text: unquote(raw), raw, bare: m[0], start: base + from, end: base + to };
    });
    // find ... -exec rm {} runs a second command
    const starts = [all, ...all.flatMap((w, i) => (/^-(exec|execdir|ok|okdir)$/.test(w.text) ? [all.slice(i + 1)] : []))];
    for (let words of starts) {
      const variants: Word[][] = [];
      while (words.length) {
        // Keywords and braces aren't programs: "then rm x" runs rm. Without this, a rule for rm never sees it.
        if (KEYWORDS.has(words[0].text)) { words = words.slice(1); continue; }
        // "function f { … }" defines a command like "f() { … }" does: its body is only decided when f runs (a fork bomb hides here).
        if (words[0].text === "function") { piece.afterOutput = true; words = words.slice(2); continue; }
        if (HEADERS.has(words[0].text)) break;
        variants.push(words);
        if (/^[A-Za-z_]\w*=/.test(words[0].text)) { words = words.slice(1); continue; }
        if (!WRAPPERS.has(baseWord(words[0].text))) break;
        const wrapper = baseWord(words[0].text);
        words = words.slice(1);
        while (words.length && /^(-|\d)/.test(words[0].text)) words = words.slice(WRAPPER_VALUE_FLAGS[wrapper]?.test(words[0].text) ? 2 : 1);
        words = words.slice(WRAPPER_OPERANDS[wrapper] ?? 0);
      }
      if (variants.length) parts.push({ variants, piece });
    }
  };
  let view = bare;
  let pieces = piecesOf(bare);
  // A supported heredoc on the first line of a bash line is one unit: header, body and terminator
  // are split off once, the suffix is scanned on its own so a body's fake quotes can't hide it, and
  // quote spans that started inside the body are dropped, not trusted. A plain prefix before a code
  // heredoc (cd dir &&) is read as ordinary steps first.
  const hd = heredocs && base === 0 ? leadingHeredoc(line) : undefined;
  if (hd) {
    const bodyStart = hd.at + hd.header.length + 1;
    if (hd.at) for (const piece of piecesOf(bare.slice(0, hd.at))) emit(piece, view);
    emit({ start: hd.at, end: hd.at + hd.header.length, after: hd.after, afterOutput: false,
      heredoc: { ...hd, end: base + hd.end, bodyStart: base + bodyStart, bodyEnd: base + bodyStart + hd.body.length } }, view);
    quoted = quoted.filter(q => q.start < base + bodyStart);
    const rest = line.slice(hd.end);
    if (/\S/.test(rest)) {
      const { bare: restBare, quoted: restQuoted } = scan(rest, base + hd.end);
      quoted.push(...restQuoted);
      view = MASK.repeat(hd.end) + restBare;
      pieces = piecesOf(restBare).map(p => ({ ...p, start: p.start + hd.end, end: p.end + hd.end }));
      if (pieces.length) pieces[0].after = "\n";
    } else pieces = [];
  }
  for (const piece of pieces) emit(piece, view);
  return { parts, quoted };
}

/** Code given to an interpreter on its command line (python3 -c CODE, node -e CODE, bash -c CODE), and whether it is literal. */
export type InlineCode = { code: string; word: Word; literal: boolean; shell: boolean };

/**
 * The code an interpreter is given on its command line, if it is: the word after -c, -e, --eval….
 * It is literal when the shell passes it exactly as written: single-quoted, double-quoted without
 * $ ` or \, or a plain word. Anything else is only known when it runs.
 */
export function inlineCode(words: Word[]): InlineCode | undefined {
  const program = baseWord(words[0]?.text ?? "");
  const shell = SHELLS.has(program) && program !== "su" && program !== "script";
  const flag = shell ? /^-\w*c\w*$/ : program === "awk" ? undefined : INLINE_CODE[program];
  if (!flag) return undefined;
  const at = words.findIndex((w, i) => i > 0 && flag.test(w.text));
  const word = at > 0 ? words[at + 1] : undefined;
  if (!word) return undefined;
  const literal = /^'[^']*'$/.test(word.raw) || /^"[^"$`\\]*"$/.test(word.raw) || (word.raw === word.text && !/[$`*?[{~\\]/.test(word.raw));
  return { code: word.text, word, literal, shell };
}

/** Why a command is only decided at run time, if it is: see Step.dynamic. */
function dynamicReason(variants: Word[][], piece: Piece, first: boolean, heredoc?: StepHeredoc): string | undefined {
  const words = variants.at(-1)!;
  const name = words[0].text;
  const programs = variants.map(v => baseWord(v[0].text));
  if (first && piece.afterOutput) return "it runs another command's output as a command";
  if (programs.includes("eval")) return "eval runs text as a command";
  if (programs.includes("xargs")) return "xargs builds the command from its input";
  if (/\$/.test(name) || (name.length > 1 && name !== "[[" && /[*?[]/.test(name))) return "its program name is only known when it runs";
  const program = baseWord(name);
  const args = words.slice(1);
  if (READS_CODE.has(program)) {
    // "… | sh", "bash < x", "sh <<< text", "bash <(…)": the code comes from input, not from a script it names.
    // A recognized code heredoc is that input, read in full by the guard: its body is the script.
    const fromRedirect = heredoc?.kind !== "code" && args.some(w => w.bare.startsWith("<"));
    const script = args.some(w => !w.text.startsWith("-") && !/^[<>]/.test(w.bare));
    const given = args.some(w => /^-\w*c\w*$/.test(w.text));
    if (fromRedirect || (piece.after === "|" && !script && !given)) return `${program} runs code it reads from its input`;
  }
  // "cat $FILE", "rm $DIR/x", "> $OUT": the file can't be checked before it runs, so it's decided then (asks).
  const takesFiles = (READ_ONLY.has(program) && !NOT_FILES.has(program)) || CHANGES_ALL.has(program) || CHANGES_LAST.has(program);
  // A jq filter holds its own variables ($foo is jq's, not the shell's): it is not a file.
  const jqFilter = program === "jq" ? jqInlineFilter(words) : undefined;
  const files = args.filter(w => !w.text.startsWith("-") && w !== jqFilter);
  const redirected = args.some((w, i) => /^\d*(>>?|>\||&>>?)/.test(w.bare) && UNKNOWN_VAR.test(/^\d*(>>?|>\||&>>?)$/.test(w.bare) ? args[i + 1]?.text ?? "" : w.text));
  if ((takesFiles && files.some(w => UNKNOWN_VAR.test(w.text))) || redirected) return `a file it names is held in a variable, so it's only known when it runs`;
  // Literal code on the command line is as readable as a script file; code built from $VARS isn't.
  const inline = INLINE_CODE[program];
  if (inline && args.some(w => inline.test(w.text)) && !inlineCode(words)?.literal) return `${program} runs code written on the command line`;
  return undefined;
}

/** The code a shell -c, eval or env -S runs, and the word(s) it came from. */
function codeGiven(words: Word[]): { code: string; from: Word; to: Word } | undefined {
  const program = baseWord(words[0].text);
  if (program === "eval" && words.length > 1) return { code: words.slice(1).map(w => w.text).join(" "), from: words[1], to: words.at(-1)! };
  const flag = words.findIndex((w, i) => i > 0 && (SHELLS.has(program) ? /^-\w*c\w*$/.test(w.text) : program === "env" && /^(-S|--split-string)$/.test(w.text)));
  const arg = flag > 0 ? words[flag + 1] : undefined;
  return arg ? { code: arg.text, from: arg, to: arg } : undefined;
}

/** Move every span in these steps onto one span: for code whose exact place in the line isn't known. */
function pinTo(steps: Step[], span: Span): Step[] {
  const pin = (w: Word): Word => ({ ...w, start: span.start, end: span.end });
  return steps.map(s => ({ ...s, start: span.start, end: span.end, variants: s.variants.map(v => v.map(pin)), readings: s.readings.map(v => v.map(pin)) }));
}

/**
 * The steps of a command line: each simple command it runs, in order, where it sits, and how it
 * reads. Commands run by $(…) or `…` inside double quotes, or given to sh -c or eval, are steps too.
 */
export function shellSteps(line: string, base = 0, depth = 0, heredocs = false): Step[] {
  const { parts, quoted } = commandWords(line, base, heredocs && depth === 0);
  const steps: Step[] = [];
  const nested: Step[] = [];
  let lastPiece: Piece | undefined;
  let previous: Step | undefined;
  for (const { variants, piece } of parts) {
    const hd = piece.heredoc;
    const first = variants[0];
    const start = first[0].start, end = hd ? hd.end : first.at(-1)!.end;
    const words = variants.at(-1)!;
    const program = baseWord(words[0].text);
    // A literal write's body is inert data: its quotes aren't commands. Executable or expanding
    // bodies keep their quotes checked, like before.
    const inside = quoted.filter(q => q.start > start && q.start < end && (!hd || q.start < hd.bodyStart || hd.kind === "code" || !hd.literal));
    // "sudo env -u X git push": every later word could be the program, so ask/never rules try each.
    const suffixes = variants.length > 1 ? first.slice(1).map((_, i) => first.slice(i + 1)) : [];
    // Quoted text is checked as a command too (bash -c "rm x"), except after echo and printf, which only
    // print it; printf -v stores it in a variable, which can be run later, so that still counts.
    const printsOnly = PRINTERS.has(program) && !words.some(w => w.text === "-v");
    const quotedCommands = printsOnly || depth >= 3 ? [] : inside.flatMap(q => commandsIn(q.text, depth + 1, q.start));
    const step: Step = {
      start, end, text: line.slice(start - base, end - base), variants, quoted: inside, program,
      readings: [...variants, ...suffixes, ...quotedCommands],
      dynamic: dynamicReason(variants, piece, piece !== lastPiece, hd) ?? (hd && !hd.literal ? "its heredoc expands $VARS and $(…) when it runs" : undefined),
      nested: depth > 0 || undefined,
      heredoc: hd,
    };
    // An executable or expanding body isn't a step, but it stays visible to the rules and the
    // path checks, and an unquoted body's $(…) and `…` are real steps: the shell runs them.
    // A literal shell body is more shell: its commands are steps, decided one by one.
    if (hd && (hd.kind === "code" || !hd.literal) && depth < 3) {
      step.readings.push(...commandsIn(hd.body, depth + 1, hd.bodyStart));
      if (!hd.literal) for (const sub of substitutions(hd.body)) nested.push(...shellSteps(sub.text, hd.bodyStart + sub.start, depth + 1));
      else if (hd.lang === SHELL_LANGUAGE) nested.push(...shellSteps(hd.body, hd.bodyStart, depth + 1));
    }
    // "printf 'git push' | sh": what echo or printf prints into a shell is a command, read on the shell's step.
    if (previous && piece.after === "|" && READS_CODE.has(program) && PRINTERS.has(previous.program) && depth < 3) {
      const printed = previous.variants.at(-1)!.slice(1).filter(w => !w.text.startsWith("-")).map(w => w.text).join(" ");
      const at = { start: previous.start, end: previous.end };
      step.readings.push(...commandsIn(printed, depth + 1).map(ws => ws.map(w => ({ ...w, ...at }))));
    }
    lastPiece = piece;
    previous = step;
    steps.push(step);
    // Code given to sh -c or eval: its commands are steps, and readings of this step.
    const given = depth < 3 ? variants.map(codeGiven).find(Boolean) : undefined;
    if (given) {
      const exactPlace = given.from === given.to && (given.from.raw === `'${given.code}'` || given.from.raw === `"${given.code}"`);
      const inner = shellSteps(given.code, exactPlace ? given.from.start + 1 : 0, depth + 1);
      const placed = exactPlace ? inner : pinTo(inner, { start: given.from.start, end: given.to.end });
      step.readings.push(...placed.flatMap(s => s.readings));
      nested.push(...placed);
    }
  }
  if (depth < 3) {
    // A heredoc body's quotes aren't shell: a literal one's are inert, an expanding one's $(…)
    // was already taken from the body itself.
    const bodies = parts.flatMap(({ piece }) => piece.heredoc ? [{ start: piece.heredoc.bodyStart, end: piece.heredoc.bodyEnd }] : []);
    for (const q of quoted) if (q.double && !bodies.some(b => q.start >= b.start && q.start < b.end)) for (const sub of substitutions(q.text)) nested.push(...shellSteps(sub.text, q.start + sub.start, depth + 1));
  }
  return [...steps, ...nested.map(s => ({ ...s, nested: true }))];
}

/** Every reading of every command, including text in quotes, so bash -c "rm x" doesn't slip past. */
export function commandsIn(line: string, depth = 0, base = 0): Word[][] {
  return shellSteps(line, base, depth).flatMap(s => s.readings);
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
    } else if (text.startsWith("$(", i) && !text.startsWith("$((", i)) {
      let depth = 1, j = i + 2;
      for (; j < text.length && depth; j++) depth += text[j] === "(" ? 1 : text[j] === ")" ? -1 : 0;
      found.push({ text: text.slice(i + 2, depth ? j : j - 1), start: i + 2 });
      i = j - 1;
    }
  }
  return found;
}

/** One redirection in a step: its operator, its target, and whether it writes a file. */
export type Redirect = { op: string; target: Word; writes: boolean };
const REDIRECT_OP = /^(&>>|&>|>>|>\||>&|<>|<<<|<<-|<<|<&|>|<)/;
/** Targets that write nothing: /dev/null and friends. A file-descriptor target (>&2, 2>&1) is checked by op. */
/** Redirect targets that are not files: sending output here changes nothing. */
export const NOWHERE = /^\/dev\/(null|stdout|stderr|tty|fd\/\d+)$/;

/** The redirections in a step: "> f", ">>f", "2>&1", ">& f", "&> f", "<> f", "< f", heredocs. */
export function redirects(step: Step): Redirect[] {
  const out: Redirect[] = [];
  const words = step.variants[0];
  words.forEach((w, i) => {
    let at = w.bare.search(/[<>]/);
    if (at < 0) return;
    if (at > 0 && w.bare[at - 1] === "&") at--;
    const op = REDIRECT_OP.exec(w.bare.slice(at))![0];
    const rest = w.raw.slice(at + op.length);
    const next = words[i + 1];
    const target: Word | undefined = rest
      ? { text: unquote(rest), raw: rest, bare: w.bare.slice(at + op.length), start: w.start + at + op.length, end: w.end }
      : next;
    if (!target) return;
    const output = !["<", "<<", "<<-", "<<<", "<&"].includes(op);
    // ">&2" and "2>&1" copy a file descriptor; ">& file" (bash's "&> file") writes the file.
    const duplicate = (op === ">&" || op === "<&") && /^(\d+|-)$/.test(target.text);
    out.push({ op, target, writes: output && !duplicate && !NOWHERE.test(target.text) });
  });
  return out;
}

/** The files a step writes through redirections. */
export const writeTargets = (step: Step): Word[] => redirects(step).filter(r => r.writes).map(r => r.target);

/** Does this step only read the files it names (cat, grep, ls, git status …), with no writing redirect? */
export function readOnlyStep(step: Step): boolean {
  if (step.dynamic || writeTargets(step).length) return false;
  const words = step.variants.at(-1)!;
  if (READ_ONLY.has(step.program)) return !(step.program === "tree" && words.some(w => w.text === "-o"));
  if (step.program === "find") return !words.some(w => /^-(delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/.test(w.text));
  if (step.program === "git") { const git = gitInvocation(words); return !git.opaque && GIT_READ_ONLY.has(git.sub ?? ""); }
  return false;
}

/**
 * Can an allow rule cover this step? Not if it writes a file through a redirection ("echo x > f"),
 * runs a command hidden in double quotes ("echo "$(rm x)""), or is only decided at run time.
 */
export function allowable(step: Step): boolean {
  return !step.dynamic && !writeTargets(step).length && !step.quoted.some(q => q.double && /\$\(|`/.test(q.text));
}

const keys = new Map<string, string>();
/** A command line as its top-level steps, for comparing "exact" rules: spacing inside a step doesn't matter, step breaks do. */
export function stepsKey(line: string, heredocs = false): string {
  const id = (heredocs ? "h" : "s") + line;
  let key = keys.get(id);
  if (key === undefined) {
    key = shellSteps(line, 0, 0, heredocs).filter(s => !s.nested).map(s => squash(s.text)).join("\n");
    if (keys.size > 500) keys.clear();
    keys.set(id, key);
  }
  return key;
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

type CommandRule = { command: string[]; exact?: boolean; mode: string };
const hitsIn = (r: CommandRule, words: Word[]) => r.command.map(p => commandMatchHits(p, words)).find(Boolean);
const spanOf = (w: Span): Span => ({ start: w.start, end: w.end });
/** Spans without repeats: one word can match through several readings ("sudo rm x" and "rm x"). */
const unique = (spans: Span[]): Span[] => [...new Map(spans.map(s => [`${s.start}:${s.end}`, s])).values()];

/**
 * Does a command rule match this command line? Returns the matched spans, or undefined for no match.
 * - "exact": the whole line must be the rule's command, step for step.
 * - "allow": every command in the line must be one the rule allows, so "pip install x && rm -rf ~"
 *   isn't waved through by an allow rule for pip install.
 * - "ask", "never", "check": any one command matching is enough.
 */
export function commandRuleHits(r: CommandRule, line: string, heredocs = false): Span[] | undefined {
  if (r.exact) {
    if (!r.command.some(p => stepsKey(p) === stepsKey(line, heredocs))) return undefined;
    const start = line.length - line.trimStart().length;
    return [{ start, end: line.trimEnd().length }];
  }
  const steps = shellSteps(line, 0, 0, heredocs);
  if (r.mode === "allow") {
    const each = steps.map(s => (allowable(s) ? s.variants.map(v => hitsIn(r, v)).find(Boolean) : undefined));
    return steps.length > 0 && each.every(Boolean) ? unique(each.flatMap(hits => hits!.map(spanOf))) : undefined;
  }
  const hits = steps.flatMap(s => s.readings).flatMap(words => hitsIn(r, words) ?? []);
  return hits.length ? unique(hits.map(spanOf)) : undefined;
}

/**
 * Does a command rule decide this step? Returns the matched spans, or undefined.
 * - "exact": the step, or the whole line, is one of the rule's commands.
 * - "allow": one reading of the step itself matches, and the step is allowable().
 * - "ask", "never", "check": any reading matches, including commands inside its quotes.
 */
export function stepRuleHits(r: CommandRule, step: Step, line: string, heredocs = false): Span[] | undefined {
  if (r.exact) return r.command.some(p => stepsKey(p) === squash(step.text) || stepsKey(p) === stepsKey(line, heredocs)) ? [spanOf(step)] : undefined;
  if (r.mode === "allow") return allowable(step) ? step.variants.map(v => hitsIn(r, v)).find(Boolean)?.map(spanOf) : undefined;
  const hits = step.readings.flatMap(words => hitsIn(r, words) ?? []);
  return hits.length ? unique(hits.map(spanOf)) : undefined;
}

/** The line without # comments, for showing to the judge: a comment is a note to whoever reads it. */
export function withoutComments(line: string): string {
  const { bare } = scan(line, 0);
  return [...line].map((c, i) => (bare[i] === " " && c !== " " && !/\s/.test(c) ? "" : c)).join("").replace(/[ \t]+\n/g, "\n").trimEnd();
}
