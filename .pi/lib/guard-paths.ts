// Which paths a tool call touches, and whether it reads or writes them. File rules and the built-in
// protection both start here, so a path is found the same way whichever tool the model picks.
import os from "node:os";
import path from "node:path";
import { ASSIGNERS, ASSIGNMENT, CHANGES_ALL, CHANGES_LAST, READS_CODE, readOnlyStep, shellSteps, writeTargets, type Span, type Step } from "./guard-command.ts";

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
};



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
  const found: string[] = [];
  for (const key of PATH_FIELDS) if (typeof input[key] === "string") found.push(input[key] as string);
  for (const key of PATH_LISTS) if (Array.isArray(input[key])) found.push(...(input[key] as unknown[]).filter((v): v is string => typeof v === "string"));
  // grep's file filter can name files too: grep {glob: ".env*"}.
  if (toolName === "grep" && typeof input.glob === "string") found.push(path.join(typeof input.path === "string" ? input.path : ".", input.glob));
  if (!found.length && READ_TOOLS.has(toolName)) found.push(".");
  return found.map(text => ({ text, start: 0, end: text.length, abs: path.resolve(cwd, expandHome(text)), access, glob: isGlob(expandHome(text)), nameOnly: false, readsAll: toolName === "grep", changes: access === "write" , runs: false}));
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
    for (const w of [...step.readings.flat(), ...writeTargets(step)]) {
      if (assigned.has(w.start)) continue;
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
        const abs = path.isAbsolute(expanded) ? expanded : path.resolve(base ?? cwd, expanded);
        const changes = writes.has(`${w.start}:${w.text}`) || changed.has(w.start) || tarWrite.has(w.start);
        const access = tarRead.has(w.start) ? "read" : changes || (!readOnly && !sources.has(w.start)) ? "write" : "read";
        out.push({ text, start, end, abs, access, glob: isGlob(expanded), nameOnly: !base && !path.isAbsolute(expanded), readsAll, changes, runs: runWords.has(w.start) && text === w.text });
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
