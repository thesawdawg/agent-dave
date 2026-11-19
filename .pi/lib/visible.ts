// Text a terminal can't be made to obey: escapes that move the cursor or clear lines, carriage
// returns, and invisible or direction-changing Unicode are drawn as visible symbols of the same
// length, so model-written text can't redraw or hide what the user reads.

const CONTROL = /[\x00-\x09\x0b-\x1f\x7f-\x9f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

/** Characters a terminal obeys instead of showing, drawn as visible symbols of the same length. */
export function visible(text: string): string {
  return text.replace(CONTROL, c => {
    const code = c.charCodeAt(0);
    if (code === 0x1b) return "␛";
    if (code === 0x0d) return "␍";
    if (code === 0x09) return "⇥";
    if (code < 0x20) return String.fromCharCode(0x2400 + code);
    if (code === 0x7f) return "␡";
    return code <= 0x9f ? "�" : "▯";
  });
}

/** How many characters in this text a terminal would obey or hide (tabs don't count). */
export const hiddenCount = (text: string) => [...text.matchAll(CONTROL)].filter(m => m[0] !== "\t").length;
