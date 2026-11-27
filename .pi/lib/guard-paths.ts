// Which paths a tool call touches, and whether it reads or writes them. File rules and the built-in
// protection both start here, so a path is found the same way whichever tool the model picks.
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ASSIGNERS, ASSIGNMENT, CHANGES_ALL, CHANGES_LAST, READS_CODE, gitInvocation, gitReadsDirectory, inlineCode, jqInlineFilter, readOnlyStep, shellSteps, writeTargets, type Span, type Step } from "./guard-command.ts";
import { realish } from "./guard-protect.ts";

/** A path a call names, where it sits in the command (for highlighting), and what the call does to it. */
export type TouchedPath = Span & {
  text: string;
  abs: string;
  access: "read" | "write";
  /** A glob (cat .e*): what it names is only known when it runs. */
  glob: boolean;
  /** After a cd the guard couldn't follow (cd $X), only the file's name is known, not its folder. */
  nameOnly: boolean;
  /** The call reads everything under this path, if it's a folder (grep -r, tar, cp -r, the grep tool). */
  readsAll: boolean;
  /** The call really changes this path: a redirect target, or what rm, mv, tee, touch… (or the destination of cp) name. */
  changes: boolean;
  /** The path is what the step runs: its program, or the script given to an interpreter (bash x.sh, python3 x.py). */
  runs: boolean;
  /** The step only lists or describes what it names (ls, stat, find, tree…): it shows names and sizes, never contents. */
  lists?: boolean;
};

/** Programs that show names, sizes and kinds of files, never what is in them. A glob they're given isn't a read of a secret. */
const LIST_ONLY = new Set(["ls", "stat", "find", "du", "tree", "realpath", "readlink", "basename", "dirname", "file"]);



/** Programs that read every file under a folder they're given, always or with -r/-R/-a. */
const READS_ALL = new Set(["rg", "ag", "ack", "tar", "zip", "7z", "rsync", "scp", "du"]);
const READS_ALL_WITH_FLAG = new Set(["grep", "egrep", "fgrep", "cp", "chmod", "chown", "ls"]);

/** Tools that only read, and tools that write, by pi's built-in names. Any other tool may do either. */
export const READ_TOOLS = new Set(["read", "grep", "find", "ls"]);
export const WRITE_TOOLS = new Set(["write", "edit"]);
/** The input fields tools use for paths, including MCP tools (path, file_path, target, …). */
const PATH_FIELDS = ["path", "file", "file_path", "filePath", "filename", "target", "destination", "dest", "source", "src", "dir", "directory", "cwd"];
const PATH_LISTS = ["paths", "files", "sources"];

/**
 * A leading ~, and $HOME or ${HOME} anywhere in the word, as the home folder: the shell expands all
 * of them before the program runs, so "cat $HOME/.aws/credentials" names the same file as "~/.aws/…".
 */
export const expandHome = (p: string) => p.replace(/^~(?=[\\/]|$)/, os.homedir()).replace(/\$(?:HOME(?![A-Za-z0-9_])|\{HOME\})/gi, () => os.homedir());
const isGlob = (p: string) => /[*?[{]/.test(p);

/** The paths a non-shell tool names in its input. */
export function toolPaths(toolName: string, input: Record<string, unknown>, cwd: string): TouchedPath[] {
  const access = READ_TOOLS.has(toolName) ? "read" : "write";
  const found: Array<{ text: string; pattern?: boolean }> = [];
  for (const key of PATH_FIELDS) if (typeof input[key] === "string") found.push({ text: input[key] as string });
  for (const key of PATH_LISTS) if (Array.isArray(input[key])) found.push(...(input[key] as unknown[]).filter((v): v is string => typeof v === "string").map(text => ({ text })));
  // grep's file filter can name files too: grep {glob: ".env*"}.
  if (toolName === "grep" && typeof input.glob === "string") found.push({ text: path.join(typeof input.path === "string" ? input.path : ".", input.glob), pattern: true });
  if (!found.length && READ_TOOLS.has(toolName)) found.push({ text: "." });
  return found.map(({ text, pattern }) => {
    // Native tools take Pi's spellings: an optional @, non-breaking spaces, file:// URLs, ~ and POSIX drive paths.
    const native = READ_TOOLS.has(toolName) || WRITE_TOOLS.has(toolName);
    const normalized = native ? text.replace(/^@/, "").replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ") : text;
    const operand = native && normalized.startsWith("file://") ? fileURLToPath(normalized) : normalized;
    // ~ alone or ~/ on every platform; ~\\ is a Windows path separator, so only there.
    let expanded = native ? operand.replace(process.platform === "win32" ? /^~(?=$|[\/\\])/ : /^~(?=$|\/)/, os.homedir()) : expandHome(operand);
    // POSIX spellings of Windows drives (as pi accepts them): /c/…, /mnt/c/…, /cygdrive/c/… → C:/…
    if (process.platform === "win32" && !expanded.includes("\\")) expanded = expanded.replace(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i, (_m, drive, rest) => `${drive.toUpperCase()}:/${rest ?? ""}`);
    const abs = path.resolve(cwd, expanded);
    // read accepts a few fallback spellings of a real file (pi tries them before failing); judge it by the one that exists.
    let resolved = abs;
    if (toolName === "read" && !existsSync(abs)) {
      const nfd = abs.normalize("NFD");
      resolved = [abs.replace(/ (AM|PM)\./gi, "\u202f$1."), nfd, abs.replace(/'/g, "\u2019"), nfd.replace(/'/g, "\u2019")].find(candidate => candidate !== abs && existsSync(candidate)) ?? abs;
    }
    return { text, start: 0, end: text.length, abs: resolved, access, glob: pattern === true || (!native && isGlob(expanded)), nameOnly: false, readsAll: toolName === "grep", changes: access === "write", runs: false };
  });
}

/**
 * The paths a shell command names, step by step. A literal "cd dir" moves where later relative
 * paths resolve (G-16); after one it can't follow, only names are judged. Redirect targets and
 * anything a step that isn't read-only names count as written.
 */
export function shellPaths(line: string, cwd: string, heredocs = false): TouchedPath[] {
  const out: TouchedPath[] = [];
  const seen = new Set<string>();
  let dir: string | undefined = cwd;
  for (const step of shellSteps(line, 0, 0, heredocs)) {
    const base = step.nested ? cwd : dir;
    const writes = new Set(writeTargets(step).map(w => `${w.start}:${w.text}`));
    const readOnly = readOnlyStep(step);
    const flags = step.variants.at(-1)!.map(w => w.text);
    // The words after the program that aren't flags: what rm, tee, cp… act on.
    const args = step.variants.at(-1)!.slice(1).filter(w => !w.text.startsWith("-"));
    const changed = new Set((CHANGES_ALL.has(step.program) || (step.program === "sed" && flags.some(f => /^-\w*i/.test(f))) ? args : CHANGES_LAST.has(step.program) ? args.slice(-1) : []).map(w => w.start));
    // What this step runs: its program word, and the script an interpreter is given. Not for code built at run time.
    const first = step.variants.at(-1)![0];
    const script = READS_CODE.has(step.program) ? args[0] : undefined;
    const runWords = new Set<number>(step.dynamic ? [] : [first?.start, script?.start].filter((n): n is number => n !== undefined));
    // cp and install read every operand but the last (the destination), unless -t names the destination first.
    const sources = new Set((step.program === "cp" || step.program === "install") && !flags.some(f => /^(-\w*t\w*|--target-directory.*)$/.test(f)) ? args.slice(0, -1).map(w => w.start) : []);
    // tar with c or t reads the files it names; only the archive (the word after the f flag) is written
    // in create mode. Extraction (x) and everything else stays a write.
    const tarRead = new Set<number>(), tarWrite = new Set<number>();
    if (step.program === "tar") {
      const fi = args.findIndex(w => /^-{0,2}[a-zA-Z]*[ctx][a-zA-Z]*$/.test(w.text));
      if (fi >= 0 && !/x/.test(args[fi].text)) {
        const archive = /f/.test(args[fi].text) ? args[fi + 1] : undefined;
        const creates = /c/.test(args[fi].text);
        for (const w of args.slice(fi + 1)) (w === archive && creates && w.text !== "-" ? tarWrite : tarRead).add(w.start);
      }
    }
    const readsAll = READS_ALL.has(step.program) || (READS_ALL_WITH_FLAG.has(step.program) && flags.some(f => /^-\w*[rRa]\w*$|^--recursive$/.test(f)) && step.program !== "ls");
    // "X=.env" (alone, in front of a command, or after export) sets a variable; it doesn't touch the file. A later "cat $X" is decided at run time.
    const assigned = new Set<number>();
    for (const w of step.variants[0]) { if (!ASSIGNMENT.test(w.text)) break; assigned.add(w.start); }
    if (ASSIGNERS.has(step.program)) for (const w of args) if (ASSIGNMENT.test(w.text)) assigned.add(w.start);
    // git -C DIR… moves where later relative operands resolve; each literal dir is touched by the
    // subcommand — read only when it's proved to just inspect (git -C /etc status reads /etc; git -C
    // X init writes it). A dir it can't be trusted with already made the step opaque.
    const git = step.program === "git" ? gitInvocation(step.variants.at(-1)!) : undefined;
    const gitBases = new Map<number, string | undefined>();
    let gitBase = base;
    for (const dir of git?.directories ?? []) {
      gitBases.set(dir.start, gitBase);
      gitBase = gitBase === undefined && !path.isAbsolute(expandHome(dir.text)) ? undefined : realish(path.resolve(gitBase ?? cwd, expandHome(dir.text)));
    }
    const gitReads = gitReadsDirectory(git?.sub, step.variants.at(-1)!.slice((git?.subIndex ?? 0) + 1)) && !git?.opaque;
    // A jq filter is code given to jq, not a file it names.
    const jqFilter = step.program === "jq" ? jqInlineFilter(step.variants.at(-1)!) : undefined;
    // Literal inline code (a code heredoc's body, the code after -c or -e) is read in full, but its words are
    // only what the script mentions: a path there counts as read (so a secret it names still blocks), and
    // code that merely looks like a glob ([{a:1}], *args) is not one. A shell's own commands in it are steps.
    const inline = step.dynamic ? undefined : inlineCode(step.variants.at(-1)!);
    const codeSpans: Span[] = [
      ...(step.heredoc?.kind === "code" && step.heredoc.literal ? [{ start: step.heredoc.bodyStart, end: step.heredoc.bodyEnd }] : []),
      ...(inline?.literal ? [{ start: inline.word.start, end: inline.word.end }] : []),
    ];
    const mentioned = (w: Span) => codeSpans.some(s => w.start >= s.start && w.start < s.end);
    const lists = readOnly && LIST_ONLY.has(step.program);
    for (const w of [...step.readings.flat(), ...writeTargets(step)]) {
      // Skip assignments and the jq filter word itself plus any word parsed out of its quoted text.
      if (assigned.has(w.start) || (jqFilter && w.start >= jqFilter.start && w.end <= jqFilter.end)) continue;
      if (mentioned(w)) {
        for (const piece of w.text.split(/[<>=]/)) {
          const text = piece.replace(/^@/, "");
          const expanded = expandHome(text);
          const key = `${w.start}:${text}`;
          if (!text || text.startsWith("-") || isGlob(expanded) || seen.has(key)) continue;
          seen.add(key);
          out.push({ text, start: w.start, end: w.end, abs: path.isAbsolute(expanded) ? expanded : path.resolve(base ?? cwd, expanded), access: "read", glob: false, nameOnly: !base && !path.isAbsolute(expanded), readsAll: false, changes: false, runs: false });
        }
        continue;
      }
      if (gitBases.has(w.start)) {
        // A -C directory names exactly one place, not every piece of the word.
        const key = `${w.start}:${w.text}`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push({ text: w.text, start: w.start, end: w.end, abs: path.resolve(gitBases.get(w.start) ?? cwd, expandHome(w.text)), access: gitReads ? "read" : "write", glob: false, nameOnly: true, readsAll: false, changes: false, runs: false });
        }
        continue;
      }
      // git writes the file --output names: "git diff --output=f" and "git diff --output f".
      const gitOutput = step.program === "git" && (w.text.startsWith("--output=") || step.variants.at(-1)!.some((item, i, all) => item.text === "--output" && all[i + 1]?.start === w.start));
      // "a=b>c" names a, b and c; a leading @ (curl -d @.env, -F f=@.env) sends that file.
      let at = w.start;
      const exactPlace = w.raw === w.text;
      for (const piece of w.text.split(/[<>=]/)) {
        const start = exactPlace ? at : w.start, end = exactPlace ? at + piece.length : w.end;
        at += piece.length + 1;
        const text = piece.replace(/^@/, "");
        if (!text || text.startsWith("-")) continue;
        const key = `${start}:${text}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const expanded = expandHome(text);
        // Operands resolve where git -C moved to; a redirection is the shell's, not git's (base).
        const wordBase = writes.has(`${w.start}:${w.text}`) ? base : gitBase;
        const abs = path.isAbsolute(expanded) ? expanded : path.resolve(wordBase ?? cwd, expanded);
        const changes = writes.has(`${w.start}:${w.text}`) || changed.has(w.start) || tarWrite.has(w.start) || gitOutput;
        const access = tarRead.has(w.start) ? "read" : changes || (!readOnly && !sources.has(w.start)) ? "write" : "read";
        out.push({ text, start, end, abs, access, glob: isGlob(expanded), nameOnly: !wordBase && !path.isAbsolute(expanded), readsAll, changes, runs: runWords.has(w.start) && text === w.text, lists: lists && !changes });
      }
    }
    if (!step.nested && step.program === "cd") dir = cdTarget(step, dir);
  }
  return out;
}

/** Where a literal cd leads, or undefined when it can't be known before it runs (cd $X, cd -). */
export function cdTarget(step: Step, from: string | undefined): string | undefined {
  const arg = step.variants.at(-1)!.slice(1).find(w => !w.text.startsWith("-"));
  if (!arg) return os.homedir();
  const target = expandHome(arg.text);
  if (arg.text === "-" || /[$`*?[]/.test(target)) return undefined;
  return path.isAbsolute(target) ? target : from && path.resolve(from, target);
}
