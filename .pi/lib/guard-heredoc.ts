// Reading heredocs the way a person reads them: `python3 <<'EOF'` runs the body as code and
// `cat <<'EOF' > file` writes it literally. Only simple, unambiguous headers are recognized —
// anything else is left to the ordinary step parser, which stays conservative on its own.
//
// The parser (guard-command.ts) uses this to group header, body and terminator into one step so
// the body is never misread as commands; the card (guard.ts) shows a bounded preview instead of
// a wall of text. Quoting matters: an unquoted delimiter means the shell expands the body at run
// time, so those stay on the opaque person-only floor.

/** A supported heredoc found at the very start of a command. */
export type Heredoc = {
  /** The header line, as written (its newline isn't included). */
  header: string;
  /** The body text between the header line and the terminator line, as written. */
  body: string;
  /** The offset just past the terminator line (including its newline), or the command's end. */
  end: number;
  /** How many lines the body holds. */
  lines: number;
  /** "python": run as code; "write": cat writes the body to a file. */
  kind: "python" | "write";
  /** For "write": the destination as written. */
  target?: string;
  /** The delimiter was quoted ('EOF' or "EOF"): the body is literal text. A bare delimiter expands. */
  literal: boolean;
};

/**
 * A heredoc inside a parsed line (guard-command.ts): the same fields, but `end` is an absolute
 * offset into the whole command line and `bodyStart`/`bodyEnd` mark where the body sits.
 */
export type StepHeredoc = Heredoc & { bodyStart: number; bodyEnd: number };

const NAME = /^[A-Za-z_]\w*$/;
/** A plain path: no spaces, quotes, globs, variables or metacharacters, and never `~user` (someone else's home) or a flag. */
const isPath = (word: string): boolean =>
  /^(?:~(?:\/|$)|[./A-Za-z0-9_])[./A-Za-z0-9_~-]*$/.test(word) && !word.startsWith("-");

type Head = { kind: "python" | "write"; target?: string; append?: boolean; delimiter: string; literal: boolean; stripTabs: boolean };

/** The delimiter token after <<: quoted ('EOF' or "EOF") means the body is literal; bare means it expands. */
function delimToken(text: string): { name: string; literal: boolean; end: number } | undefined {
  const q = text[0];
  if (q === "'" || q === '"') {
    const close = text.indexOf(q, 1);
    const name = close < 0 ? "" : text.slice(1, close);
    return NAME.test(name) ? { name, literal: true, end: close + 1 } : undefined;
  }
  const m = /^[A-Za-z_]\w*/.exec(text);
  return m ? { name: m[0], literal: false, end: m[0].length } : undefined;
}

/**
 * `cat` with exactly one `>`/`>>` plain path and one `<<[-]` delimiter, either order. Each word is
 * one token — `>out` is fine, but `cat>out` and `>out<<'E'` are not: the redirections must be their
 * own words so the write target is plainly visible to the rest of the parser.
 */
function catHead(line: string): Head | undefined {
  const m = /^[ \t]*cat[ \t]+(.+?)[ \t]*$/.exec(line);
  if (!m) return undefined;
  const words = m[1].split(/[ \t]+/).filter(Boolean);
  let target: string | undefined, append = false, delimiter = "", literal = false, stripTabs = false;
  for (let i = 0; i < words.length;) {
    const w = words[i], next = words[i + 1];
    const out = /^>>?(.+)?$/.exec(w);
    if (out && w[0] === ">") {
      const given = out[1];
      if (target !== undefined) return undefined;
      if (given !== undefined) { if (!isPath(given)) return undefined; target = given; i++; }
      else { if (!next || !isPath(next)) return undefined; target = next; i += 2; }
      append = w.startsWith(">>");
    } else if (w === "<<" || w === "<<-") {
      if (delimiter) return undefined;
      if (!next) return undefined;
      const d = delimToken(next);
      if (!d || d.end !== next.length) return undefined;
      delimiter = d.name; literal = d.literal; stripTabs = w === "<<-"; i += 2;
    } else if (w.startsWith("<<")) {
      if (delimiter) return undefined;
      const d = delimToken(w.slice(w[2] === "-" ? 3 : 2));
      if (!d || d.end !== w.length - (w[2] === "-" ? 3 : 2)) return undefined;
      delimiter = d.name; literal = d.literal; stripTabs = w[2] === "-"; i++;
    } else return undefined;
  }
  return target !== undefined && delimiter ? { kind: "write", target, append, delimiter, literal, stripTabs } : undefined;
}

/**
 * The header line, as one of the two supported shapes:
 * - `python[3] [-] <<[-]DELIM` — Python reads its program from standard input.
 * - `cat <<[-]DELIM > path` or `cat > path <<[-]DELIM` — a literal file write (>> appends).
 * The whole line must match; anything extra (flags, other words, metacharacters) is left alone.
 */
function headOf(line: string): Head | undefined {
  const py = /^[ \t]*python3?[ \t]+(?:-[ \t]+)?<<(-)?/.exec(line);
  if (py) {
    const at = py[0].length + (/^[ \t]*/.exec(line.slice(py[0].length))?.[0].length ?? 0);
    const d = delimToken(line.slice(at));
    if (d && /^[ \t]*$/.test(line.slice(at + d.end))) return { kind: "python", delimiter: d.name, literal: d.literal, stripTabs: py[1] === "-" };
    return undefined;
  }
  return catHead(line);
}

/**
 * Is this command a supported heredoc, right at its start? Only these exact, simple headers count —
 * `python[3] [-] <<[-]DELIM` and `cat` with a `>`/`>>` literal path and a `<<[-]DELIM` in either order,
 * each as the whole header line. The terminator must be a line of its own matching the delimiter
 * exactly (tab-indented is allowed for `<<-`); no CR folding and no trailing whitespace. An
 * unquoted body containing a backslash-newline has an ambiguous end, so it's left to the ordinary
 * conservative parse.
 */
export function leadingHeredoc(command: string): Heredoc | undefined {
  const nl = command.indexOf("\n");
  if (nl < 0) return undefined;
  const header = command.slice(0, nl);
  const head = headOf(header);
  if (!head) return undefined;
  for (let at = nl + 1;;) {
    const eol = command.indexOf("\n", at);
    const stop = eol < 0 ? command.length : eol;
    const text = command.slice(at, stop);
    const term = head.stripTabs ? text.replace(/^\t+/, "") : text;
    if (term === head.delimiter) {
      const body = command.slice(nl + 1, at);
      const lines = body === "" ? 0 : (body.match(/\n/g)?.length ?? 0) + (body.endsWith("\n") ? 0 : 1);
      return { header, body, end: eol < 0 ? command.length : eol + 1, lines, kind: head.kind, target: head.target, literal: head.literal };
    }
    // For a bare delimiter "\<newline>" is a continuation — where the body really ends is unclear.
    if (!head.literal && text.endsWith("\\")) return undefined;
    if (eol < 0) return undefined;
    at = eol + 1;
  }
}

/** The delimiter a header names, for drawing its terminator line. */
export function delimiterOf(header: string): string {
  const m = /<<-?[ \t]*(?:'([A-Za-z_]\w*)'|"([A-Za-z_]\w*)"|([A-Za-z_]\w*))/.exec(header);
  return m?.[1] ?? m?.[2] ?? m?.[3] ?? "";
}

/** The label for a heredoc review unit: "Run inline Python · 3 lines", "Write out.txt · 1 line". */
export function heredocLabel(hd: { kind: "python" | "write"; target?: string; literal: boolean; lines: number; header: string }): string {
  const n = `${hd.lines} line${hd.lines === 1 ? "" : "s"}`;
  const expands = hd.literal ? "" : " · expands at run time";
  return hd.kind === "python" ? `Run inline Python · ${n}${expands}` : `${hd.header.includes(">>") ? "Append" : "Write"} ${hd.target} · ${n}${expands}`;
}

const PREVIEW_LINES = 3;
const PREVIEW_LINE_CHARS = 160;

/**
 * The bounded card preview of a heredoc: the header, the first body lines, an explicit count of
 * what was left out, and the terminator. Everything past the first lines stays hidden until v.
 */
export function heredocPreview(hd: { header: string; body: string; lines: number }): string {
  const bodyLines = hd.body === "" ? [] : hd.body.endsWith("\n") ? hd.body.split("\n").slice(0, -1) : hd.body.split("\n");
  const shown = bodyLines.slice(0, PREVIEW_LINES).map((l) => (l.length > PREVIEW_LINE_CHARS ? l.slice(0, PREVIEW_LINE_CHARS - 1) + "…" : l));
  const omitted = bodyLines.length - shown.length;
  const marker = omitted ? [`… ${hd.lines} body lines · ${omitted} omitted (v for full source)`] : [];
  return [hd.header, ...shown, ...marker, delimiterOf(hd.header)].join("\n");
}
