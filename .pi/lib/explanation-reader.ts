// The explanation reader: a whole-card view for what a model said about a call. It is for reading,
// not deciding — the body gets the full width, it scrolls, and its only key back is Esc; no answer
// the card underneath offers can be pressed from here.

import { visible } from "./visible.ts";
import type { CardTheme, Measure } from "./question-card.ts";

const MAX_WIDTH = 96;

/** What the reader is showing: the model's answer, its progress, or its failure. */
export interface ExplanationResult {
  /** Who wrote it, e.g. "ollama/qwen3:8b". */
  by: string;
  /** The answer text, a progress note, or an error message — sanitized and wrapped here. */
  text: string;
  status: "loading" | "ready" | "error";
}

/** One laid-out view: the lines to draw, the scroll actually used, the body room, and how far it can scroll. */
export interface ReaderWindow { lines: string[]; scroll: number; room: number; maxScroll: number }

/**
 * Lay the reader out for one terminal size. Pure: same input, same lines. The body is never cut —
 * it scrolls — and at least one body line always shows, however small the terminal is. The header
 * says whose words these are; the pinned footer carries the keys and, when it fits, the position.
 */
export function renderExplanationReader(
  result: ExplanationResult,
  width: number,
  rows: number,
  scroll: number,
  theme: CardTheme,
  measure: Measure,
): ReaderWindow {
  const w = Math.max(20, Math.min(width, MAX_WIDTH));
  const inner = w - 4; // "│ " + content + " │"
  const frame = (s: string) => theme.fg("accent", s);
  const muted = (s: string) => theme.fg("muted", s);
  const row = (text = "", paint?: (s: string) => string) =>
    frame("│") + " " + (paint ? paint(text) : text) + " ".repeat(Math.max(0, inner - measure.width(text))) + " " + frame("│");

  // A narrow terminal gets the short title; a long provenance moves into the scrollable body
  // (answer first, full source note last) instead of pinning several lines at the top.
  const title = measure.width("Command explanation") <= w - 5 ? "Command explanation" : "Explanation";
  const source = result.status === "error"
    ? `${visible(result.by)} · couldn't explain — choose as you would have`
    : `${visible(result.by)} · AI-written, can be wrong`;
  const sourceLines = measure.wrap(source, inner);
  const sourceTall = sourceLines.length > 1;
  const pinnedSource = sourceTall
    ? result.status === "error" ? "couldn't explain — choose as you would have" : "AI-written, can be wrong"
    : source;
  const head = [
    frame("╭─ ") + theme.bold(frame(title)) + frame(" " + "─".repeat(Math.max(0, w - 5 - measure.width(title))) + "╮"),
    ...measure.wrap(pinnedSource, inner).map(line => row(line, muted)),
    row(),
  ];

  const textPaint = (s: string) => theme.fg("text", s);
  const body = visible(result.text).split("\n").flatMap((paragraph) => {
    const wrapped = measure.wrap(paragraph, Math.max(1, inner));
    return wrapped.length ? wrapped : [""]; // a blank paragraph stays a blank line
  }).map(text => ({ text, paint: textPaint }));
  if (sourceTall) body.push({ text: "", paint: textPaint }, ...sourceLines.map(text => ({ text, paint: muted })));
  const total = body.length;

  // The footer says how to scroll and get out; the position joins it only when there is room.
  const room = Math.max(1, rows - head.length - 2); // the hint line and the bottom border stay put
  const maxScroll = Math.max(0, total - room);
  const at = Math.max(0, Math.min(scroll, maxScroll));
  const end = Math.min(at + room, total);
  const hints = [
    `↑↓ scroll · PgUp/PgDn page · Esc back${maxScroll > 0 ? ` · ${end}/${total}` : ""}`,
    "PgUp/PgDn scroll · Esc back",
    "Esc back",
  ];
  const hint = hints.find(h => measure.width(h) <= inner) ?? "Esc back";

  const lines: string[] = [
    ...head,
    ...body.slice(at, at + room).map(line => row(line.text, line.paint)),
    row(hint, s => theme.fg("dim", s)),
    frame("╰" + "─".repeat(w - 2) + "╯"),
  ];
  return { lines, scroll: at, room, maxScroll };
}
