// Find one element of a top-level array in a JSONC file as it was written: comments, spacing and
// all, with its line number. The guard uses it to show "rule 3" exactly as it reads in guard.jsonc.

/**
 * The source text and 1-based line of element `index` in the array under top-level `key`,
 * or undefined if there's no such element. The text is dedented, so nested lines line up.
 */
export function arrayElementSource(text: string, key: string, index: number): { text: string; line: number } | undefined {
  let depth = 0, lastKey: string | undefined, arrayDepth = -1, element = 0, start = -1, end = -1;
  const found = () => (element === index && start >= 0 ? cut(text, start, end) : undefined);
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "/" && text[i + 1] === "/") { while (i < text.length && text[i] !== "\n") i++; continue; }
    if (c === "/" && text[i + 1] === "*") { const close = text.indexOf("*/", i + 2); i = close < 0 ? text.length : close + 1; continue; }
    if (/\s/.test(c)) continue;
    if (depth === arrayDepth && c === ",") {
      const hit = found();
      if (hit) return hit;
      element++;
      start = -1;
      continue;
    }
    if (depth === arrayDepth && start < 0) start = i;
    if (c === '"') {
      const from = i;
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++;
      if (depth === 1 && arrayDepth < 0) lastKey = text.slice(from + 1, i);
    } else if (c === "{" || c === "[") {
      if (c === "[" && depth === 1 && arrayDepth < 0 && lastKey === key) { arrayDepth = 2; depth++; continue; }
      depth++;
    } else if (c === "}" || c === "]") {
      depth--;
      if (arrayDepth > 0 && depth < arrayDepth) return found(); // the array closed
    }
    if (depth === arrayDepth && start >= 0) end = i + 1;
  }
  return undefined;
}

/** text[start, end) with its first line's indentation, dedented, and its line number. */
function cut(text: string, start: number, end: number): { text: string; line: number } {
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const lines = (" ".repeat(start - lineStart) + text.slice(start, end)).split("\n");
  const indent = Math.min(...lines.filter(l => l.trim()).map(l => l.length - l.trimStart().length));
  return { text: lines.map(l => l.slice(indent)).join("\n"), line: text.slice(0, start).split("\n").length };
}
