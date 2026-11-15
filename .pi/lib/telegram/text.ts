/** Telegram rejects messages over 4096 characters; stay a little under (counted in UTF-16 units). */
export const MAX_MESSAGE = 4000;

/**
 * Splits text into chunks of at most `max` units, preferring to cut at a line break, then a space.
 * Nothing is ever dropped: an approval that shows a command must show all of it.
 */
export function splitText(text: string, max: number = MAX_MESSAGE): string[] {
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max / 2) cut = rest.lastIndexOf(" ", max);
    if (cut < max / 2) {
      cut = max;
      // Never cut between the two halves of a surrogate pair.
      const code = rest.charCodeAt(cut - 1);
      if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
    }
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, "");
  }
  chunks.push(rest);
  return chunks;
}
