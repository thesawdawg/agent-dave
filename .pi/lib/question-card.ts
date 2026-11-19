// DAVE's question card: a framed, colour-coded prompt for questions that need a decision.
//
// In pi's terminal UI it draws a bordered card (risk-coloured frame, the command in its own
// box, the reason underneath, icon-tagged choices, key hints). Anywhere else — RPC hosts such as
// VS Code or Zed, or a test harness — it falls back to ctx.ui.select with the same text, so the
// answer is always one of the option labels (or undefined on Esc).
//
// A card without options is read-only: the guard uses one ("never" tone) to show what it blocked.
//
// Layout is pure (renderCard) and has no runtime pi imports, so node --test can load it.
// pi-tui's width helpers are loaded lazily, only when a card is actually drawn.

import { elapsed, FRAME_MS, spinnerFrame } from "./spinner.ts";
import { renderExplanationReader } from "./explanation-reader.ts";
import { hiddenCount, visible } from "./visible.ts";

export { hiddenCount, visible };

/** Colours the frame: ask → warning, danger and never (something was blocked) → error, info → accent. */
export type CardTone = "ask" | "danger" | "never" | "info";
/** Picks the option's icon and colour. */
export type OptionKind = "yes" | "no" | "always" | "more" | "explain";

/** A character range in a code block's text to highlight (end is exclusive). */
export type CardSpan = { start: number; end: number };

/** A boxed block of code or config, e.g. the command being approved or the rule that matched it. */
export interface CodeBlock {
  label: string;
  text: string;
  /** Parts of `text` to highlight, e.g. the words a rule matched. */
  highlights?: ReadonlyArray<CardSpan>;
  /** Plain prose (an explanation) rather than code: drawn in the normal text colour. */
  prose?: boolean;
}

/** How a badge is coloured: good (green), warn (amber), bad (red), info (accent), muted (grey). Each also has its own glyph and word, so colour is never the only signal. */
export type BadgeTone = "good" | "warn" | "bad" | "info" | "muted";

/** One line of a section: an optional coloured badge ("ALLOW"), an optional label, the text, and an optional quieter line under it. */
export interface CardRow {
  badge?: string;
  tone?: BadgeTone;
  label?: string;
  text: string;
  /** A second, muted line under the text (a reason, a hint). */
  sub?: string;
}

/** A headed group of rows, for a card that is a report (a status) rather than a question. */
export interface CardSection {
  heading: string;
  rows: ReadonlyArray<CardRow>;
}

export interface CardOption {
  label: string;
  kind?: OptionKind;
  /** A single key that picks this option outright ("y", "a", "n", "m"), drawn as [k] in the terminal UI. */
  key?: string;
  /** A value the left/right arrows cycle through inside the label, where `{value}` appears.
   *  The caller reads `index` after askCard returns; hosts without arrow keys get the first choice. */
  adjust?: { choices: readonly string[]; index: number };
  /** This option may carry a one-line note for what DAVE is told (Tab opens it in the terminal UI). */
  notePrompt?: string;
}

export interface QuestionCard {
  title: string;
  tone: CardTone;
  /** The question itself, shown in bold under the title. */
  lead: string;
  /** What the question is about (a command, a path, a rule), each drawn in its own box. */
  blocks?: ReadonlyArray<CodeBlock>;
  /** Label/value rows under the code boxes, e.g. ["why", "rule 3 in guard.jsonc"]. */
  details?: ReadonlyArray<readonly [string, string]>;
  /** Headed groups of badged rows, between the details and the note. */
  sections?: ReadonlyArray<CardSection>;
  /** An extra paragraph between the details and the options. */
  note?: string;
  /** The choices. Leave out for a read-only card. */
  options?: ReadonlyArray<CardOption>;
  /** What Esc does, e.g. "block this call". Shown in the key-hint footer of a card with options. */
  escHint?: string;
}

/** The subset of pi's Theme that the card uses. */
export interface CardTheme {
  fg(token: CardColor, text: string): string;
  bold(text: string): string;
  underline(text: string): string;
}
export type CardColor = "accent" | "muted" | "dim" | "success" | "error" | "warning" | "text" | "border" | "mdCodeBlock";

/** Measures and wraps plain (unstyled) text in terminal columns. */
export interface Measure {
  width(text: string): number;
  wrap(text: string, width: number): string[];
}

/** The subset of pi's KeybindingsManager the card uses. */
interface CardKeys { matches(data: string, id: string): boolean }
interface CardComponent { render(width: number): string[]; handleInput(data: string): void; invalidate(): void; dispose?(): void }
type CardFactory = (tui: { requestRender(): void }, theme: CardTheme, keys: CardKeys, done: (result: string | undefined) => void) => CardComponent;

/** The subset of pi's extension context that askCard needs. */
export interface CardContext {
  mode?: string;
  ui: {
    select(prompt: string, labels: string[]): Promise<string | undefined>;
    custom?<T>(factory: CardFactory, options?: { blocked?: { kind: "question" | "permission"; message: string } }): Promise<T>;
  };
}

/** The card with every piece of text made visible(). */
function shown(card: QuestionCard): QuestionCard {
  const v = visible;
  return {
    ...card, title: v(card.title), lead: v(card.lead), note: card.note && v(card.note), escHint: card.escHint && v(card.escHint),
    blocks: card.blocks?.map(b => ({ ...b, label: v(b.label), text: v(b.text) })),
    details: card.details?.map(([label, value]) => [v(label), v(value)] as const),
    sections: card.sections?.map(sec => ({ heading: v(sec.heading), rows: sec.rows.map(r => ({ ...r, badge: r.badge && v(r.badge), label: r.label && v(r.label), text: v(r.text), sub: r.sub && v(r.sub) })) })),
    options: card.options?.map(o => ({ ...o, label: v(o.label) })),
  };
}

const MAX_WIDTH = 96;
const TONE: Record<CardTone, CardColor> = { ask: "warning", danger: "error", never: "error", info: "accent" };
const GLYPH: Record<CardTone, string> = { ask: "◆", danger: "▲", never: "✖", info: "●" };
const BADGE: Record<BadgeTone, readonly [glyph: string, color: CardColor]> = {
  good: ["✔", "success"], warn: ["▲", "warning"], bad: ["✖", "error"], info: ["●", "accent"], muted: ["·", "muted"],
};
/** The widest a badge or a label column may grow before the text beside it is squeezed. */
const MAX_BADGE = 10;
const MAX_LABEL = 22;
const ICON: Record<OptionKind, readonly [string, CardColor]> = {
  yes: ["✔", "success"], no: ["✖", "error"], always: ["★", "warning"], more: ["⋯", "muted"], explain: ["?", "accent"],
};

/**
 * A measurer for plain text, used in tests and when pi-tui can't be loaded. It counts code points,
 * so it is right for the ASCII and single-width symbols the guard prints, not for wide CJK/emoji.
 */
export const plainMeasure: Measure = {
  width: text => [...text].length,
  wrap(text, width) {
    const out: string[] = [];
    for (const paragraph of text.split("\n")) {
      let line = "";
      // Split on single spaces so runs of spaces (indentation, alignment) survive.
      for (const word of paragraph.split(" ")) {
        let rest = word;
        if (line && [...line].length + 1 + [...rest].length <= width) { line += " " + rest; continue; }
        if (line) out.push(line);
        while ([...rest].length > width) { out.push([...rest].slice(0, width).join("")); rest = [...rest].slice(width).join(""); }
        line = rest;
      }
      out.push(line);
    }
    return out;
  },
};

/** pi-tui's ANSI- and wide-character-aware helpers. Imported lazily so tests never need pi installed. */
async function loadPiMeasure(): Promise<Measure> {
  const tui = await import("@earendil-works/pi-tui");
  return { width: tui.visibleWidth, wrap: tui.wrapTextWithAnsi };
}

/** A measurer for synchronous renderers: plain until pi-tui's helpers load, then pi-tui's. */
export function lazyMeasure(load: () => Promise<Measure> = loadPiMeasure): Measure {
  let real: Measure | undefined;
  load().then(m => { real = m; }, () => { /* not in pi: stay plain */ });
  return { width: text => (real ?? plainMeasure).width(text), wrap: (text, width) => (real ?? plainMeasure).wrap(text, width) };
}

/** A run of plain text plus how to paint it; rows are built from segments so padding is measured before styling. */
type Seg = readonly [text: string, paint?: (text: string) => string];

/** How much of a tall card to show: the terminal's rows for the card, and how far the body has scrolled. */
export interface CardView { rows: number; scroll: number; noteLine?: string }
/** A laid-out card: the lines to draw, the scroll actually used, the furthest it can go, and where the first highlighted line is. */
export interface CardWindow { lines: string[]; scroll: number; maxScroll: number; focus: number; room: number }

/**
 * Lay the card out for one terminal width. Pure: same input, same lines. Nothing is ever left out: every line of every block,
 * label, heading and row is wrapped, never cut. A card taller than `view.rows` is drawn as a window onto its body, with the
 * options and key hints pinned underneath, ▲/▼ lines saying how much is above and below, and `view.scroll` choosing where it starts.
 */
export function renderCardView(card: QuestionCard, selected: number, width: number, theme: CardTheme, measure: Measure, view?: CardView): CardWindow {
  card = shown(card);
  const w = Math.max(20, Math.min(width, MAX_WIDTH));
  const inner = w - 4; // "│ " + content + " │"
  const frame = (s: string) => theme.fg(TONE[card.tone], s);
  const muted = (s: string) => theme.fg("muted", s);
  const paint = (segs: readonly Seg[]) => segs.map(([text, p]) => (p ? p(text) : text)).join("");
  const segWidth = (segs: readonly Seg[]) => segs.reduce((n, [text]) => n + measure.width(text), 0);
  const row = (...segs: Seg[]) => frame("│") + " " + paint(segs) + " ".repeat(Math.max(0, inner - segWidth(segs))) + " " + frame("│");
  const blank = () => row();
  /** Wrap text to `room` columns; the first line gets `first`, the rest `hang` (same width). */
  const hanging = (text: string, room: number, first: Seg[], hang: Seg[], style?: (s: string) => string) =>
    measure.wrap(text, Math.max(1, room)).map((line, i) => row(...(i === 0 ? first : hang), [line, style]));

  const lines: string[] = [];
  let focus = -1;
  const titleLines = measure.wrap(`${GLYPH[card.tone]} ${card.title}`, w - 6);
  const titleFirst = titleLines[0] ?? "";
  lines.push(frame("╭─ ") + theme.bold(frame(titleFirst)) + frame(" " + "─".repeat(Math.max(0, w - 5 - measure.width(titleFirst))) + "╮"));
  for (const more of titleLines.slice(1)) lines.push(row([more, s => theme.bold(frame(s))]));
  lines.push(blank());
  lines.push(...hanging(card.lead, inner, [], [], s => theme.bold(s)));

  const code = (s: string) => theme.fg("mdCodeBlock", s);
  const marked = (s: string) => theme.underline(theme.bold(frame(s)));
  if (card.blocks?.length) lines.push(blank());
  for (const block of card.blocks ?? []) {
    const labelLines = measure.wrap(block.label, inner - 6);
    const label = labelLines[0] ?? "";
    lines.push(row([`┌ ${label} ${"─".repeat(Math.max(0, inner - 4 - measure.width(label)))}┐`, muted]));
    for (const more of labelLines.slice(1)) lines.push(row(["│ ", muted], [more, muted], [" ".repeat(Math.max(0, inner - 4 - measure.width(more))) + " │", muted]));
    const wrapped = withOffsets(block.text, measure.wrap(block.text, inner - 4));
    for (const { line, at } of wrapped) {
      const style = block.prose ? (s: string) => theme.fg("text", s) : code;
      const body = at < 0 ? [[line, style] as Seg] : highlighted(line, at, block.highlights ?? [], style, marked);
      if (focus < 0 && at >= 0 && (block.highlights ?? []).some(h => h.start < at + line.length && h.end > at)) focus = lines.length;
      lines.push(row(["│ ", muted], ...body, [" ".repeat(Math.max(0, inner - 4 - measure.width(line))) + " │", muted]));
    }
    lines.push(row([`└${"─".repeat(inner - 2)}┘`, muted]));
  }

  if (card.details?.length) {
    if (!card.blocks?.length) lines.push(blank());
    const pad = Math.min(Math.max(...card.details.map(([label]) => measure.width(label))) + 2, Math.max(4, Math.floor(inner / 3)));
    for (const [label, value] of card.details) {
      const shortLabel = measure.wrap(label, pad - 1)[0] ?? "";
      lines.push(...hanging(value, inner - pad, [[shortLabel + " ".repeat(Math.max(0, pad - measure.width(shortLabel))), muted]], [[" ".repeat(pad)]], muted));
    }
  }

  for (const section of card.sections ?? []) {
    lines.push(blank());
    const headLines = measure.wrap(section.heading, inner - 4);
    const head = headLines[0] ?? "";
    lines.push(row([head, s => theme.bold(theme.fg("accent", s))], [" " + "─".repeat(Math.max(0, inner - measure.width(head) - 1)), muted]));
    for (const more of headLines.slice(1)) lines.push(row([more, s => theme.bold(theme.fg("accent", s))]));
    const badges = section.rows.map(r => (r.badge ? measure.width(`${BADGE[r.tone ?? "muted"][0]} ${r.badge}`) : 0));
    const badgeW = Math.min(MAX_BADGE, Math.floor(inner / 4), Math.max(0, ...badges));
    const lead = badgeW ? badgeW + 1 : 0;
    // Columns for badge, label and text; the text keeps at least 20 columns, and a label too wide for its column wraps in it.
    const labelW = Math.min(MAX_LABEL, Math.max(0, inner - lead - 21), Math.max(0, ...section.rows.map(r => (r.label ? measure.width(r.label) : 0))));
    const gutter = lead + (labelW ? labelW + 1 : 0);
    const room = Math.max(10, inner - gutter);
    for (const r of section.rows) {
      const [glyph, color] = BADGE[r.tone ?? "muted"];
      const badgeText = r.badge ? measure.wrap(`${glyph} ${r.badge}`, Math.max(1, badgeW))[0] ?? "" : "";
      const labelLines = labelW && r.label ? measure.wrap(r.label, labelW) : [];
      const textLines = measure.wrap(r.text, room);
      for (let i = 0; i < Math.max(textLines.length, labelLines.length); i++) {
        const segs: Seg[] = [];
        if (badgeW) segs.push([(i === 0 ? badgeText : "") + " ".repeat(Math.max(0, badgeW - measure.width(i === 0 ? badgeText : "")) + 1), s => (i === 0 && r.badge ? theme.bold(theme.fg(color, s)) : s)]);
        if (labelW) segs.push([(labelLines[i] ?? "") + " ".repeat(Math.max(0, labelW - measure.width(labelLines[i] ?? "")) + 1), muted]);
        lines.push(row(...segs, [textLines[i] ?? ""]));
      }
      if (r.sub) lines.push(...hanging(r.sub, room, [[" ".repeat(gutter)]], [[" ".repeat(gutter)]], muted));
    }
  }

  if (card.note) {
    lines.push(blank());
    lines.push(...hanging(card.note, inner, [], []));
  }

  // Everything above scrolls; everything from here (the options and the key hints) stays in view.
  const head = lines;
  const tail: string[] = [blank()];
  const optionAt: number[] = [];
  if (!card.options?.length) {
    tail.push(frame("╰" + "─".repeat(w - 2) + "╯"));
  } else {
    card.options.forEach((option, i) => {
      const on = i === selected;
      const [icon, color] = ICON[option.kind ?? "more"];
      const pointer: Seg = [on ? "❯ " : "  ", s => theme.fg("accent", s)];
      const label = (s: string) => (on ? theme.bold(theme.fg("accent", s)) : s);
      const text = option.label.replace(/\{value\}/g, () => option.adjust?.choices[option.adjust.index] ?? "");
      const keyTag: Seg[] = option.key ? [[`[${option.key}] `, s => theme.bold(theme.fg("accent", s))]] : [];
      optionAt[i] = tail.length;
      tail.push(...hanging(text, inner - 4, [pointer, [icon + " ", s => theme.fg(color, s)], ...keyTag], [["    "]], label));
    });
    tail.push(blank());
    // While a note is being typed it sits above the key hints, with a block cursor at the end.
    if (view?.noteLine !== undefined) tail.push(row(["note ▸ ", muted], [view.noteLine + "▌"]));
    const keys = card.options.some(o => o.key) ? "y/a/n/m keys or ↑↓ move" : "↑↓ move";
    const scope = card.options.some(o => o.adjust) ? " · ←→ scope" : "";
    const tab = card.options.some(o => o.notePrompt) ? " · tab add a note" : "";
    const scrollable = !!view && head.length + tail.length > view.rows;
    tail.push(...hanging(`${keys}${scope} · enter choose${tab}${scrollable ? " · pgup/pgdn scroll" : ""}${card.escHint ? ` · esc ${card.escHint}` : ""}`, inner, [], [], s => theme.fg("dim", s)));
    tail.push(frame("╰" + "─".repeat(w - 2) + "╯"));
  }

  if (!view || head.length + tail.length <= view.rows) return { lines: [...head, ...tail], scroll: 0, maxScroll: 0, focus, room: head.length };
  const note = (text: string) => row([text, muted]);
  // A terminal too short to pin the options: scroll the whole card instead, keeping the chosen option in view.
  if (tail.length > view.rows - 4) {
    const all = [...head, ...tail];
    const room = Math.max(3, view.rows);
    const maxScroll = Math.max(0, all.length - room);
    const wanted = selected >= 0 && optionAt[selected] !== undefined ? head.length + optionAt[selected] : -1;
    let scroll = Math.max(0, Math.min(view.scroll, maxScroll));
    if (wanted >= 0 && wanted < scroll) scroll = wanted;
    if (wanted >= 0 && wanted >= scroll + room) scroll = Math.min(maxScroll, wanted - room + 1);
    return { lines: all.slice(scroll, scroll + room), scroll, maxScroll, focus, room };
  }
  const room = view.rows - tail.length;
  const maxScroll = Math.max(0, head.length - room);
  const scroll = Math.max(0, Math.min(view.scroll, maxScroll));
  const body = head.slice(scroll, scroll + room);
  // The ▲/▼ lines stand in for one body line each. Paging by `room - 2` shows every line in some position.
  if (scroll > 0) body[0] = note(`▲ ${scroll} more line${scroll === 1 ? "" : "s"} above · pgup`);
  if (scroll < maxScroll) body[body.length - 1] = note(`▼ ${head.length - scroll - room + 1} more line${head.length - scroll - room + 1 === 1 ? "" : "s"} below · pgdn`);
  return { lines: [...body, ...tail], scroll, maxScroll, focus, room };
}

/** The card as lines, in full. */
export function renderCard(card: QuestionCard, selected: number, width: number, theme: CardTheme, measure: Measure): string[] {
  return renderCardView(card, selected, width, theme, measure).lines;
}

/** Where each wrapped line starts in the original text (-1 if wrapping changed it beyond recognition). */
function withOffsets(text: string, wrapped: string[]): Array<{ line: string; at: number }> {
  let cursor = 0;
  return wrapped.map(line => {
    const at = text.indexOf(line, cursor);
    if (at >= 0) cursor = at + line.length;
    return { line, at };
  });
}

/** Split one line (starting at offset `at` of the text) into plain and highlighted segments. */
function highlighted(line: string, at: number, spans: ReadonlyArray<CardSpan>, plain: (s: string) => string, mark: (s: string) => string): Seg[] {
  const segs: Seg[] = [];
  const inSpan = (i: number) => spans.some(s => at + i >= s.start && at + i < s.end);
  for (let i = 0; i < line.length;) {
    const on = inSpan(i);
    let j = i + 1;
    while (j < line.length && inSpan(j) === on) j++;
    segs.push([line.slice(i, j), on ? mark : plain]);
    i = j;
  }
  return segs;
}

/** A code block as plain text, with a ^^^ line under each highlighted stretch. */
function plainBlock(block: CodeBlock): string {
  const out = [`${block.label}:`];
  let offset = 0;
  for (const line of block.text.split("\n")) {
    out.push(`  ${line}`);
    const carets = [...line].map((_, i) => ((block.highlights ?? []).some(s => offset + i >= s.start && offset + i < s.end) ? "^" : " ")).join("").trimEnd();
    if (carets) out.push(`  ${carets}`);
    offset += line.length + 1;
  }
  return out.join("\n") + "\n";
}

/** The same card as plain text, for hosts that only have ctx.ui.select. */
export function plainPrompt(card: QuestionCard): string {
  card = shown(card);
  const parts = [`${card.title}\n\n${card.lead}`];
  for (const block of card.blocks ?? []) parts.push(plainBlock(block));
  if (card.details?.length) parts.push(card.details.map(([label, value]) => (label ? `  ${label}: ${value}` : `    ${value}`)).join("\n"));
  for (const section of card.sections ?? []) {
    const rows = section.rows.map(r => [`  ${r.badge ? `[${r.badge}] ` : ""}${r.label ? `${r.label}  ` : ""}${r.text}`, ...(r.sub ? [`      ${r.sub}`] : [])].join("\n"));
    parts.push([`${section.heading}:`, ...rows].join("\n"));
  }
  if (card.note) parts.push(card.note);
  if (card.escHint) parts.push(`Esc: ${card.escHint}.`);
  return parts.join("\n\n");
}

/** An "Explain …" button: its label, which model answers, and what pressing it runs. */
export interface ExplainButton {
  label: string;
  /** Who explains, e.g. "ollama/qwen3:8b", shown while it works and over its answer. */
  by: string;
  run: () => Promise<string>;
}
export interface AskOptions {
  /** Adds an Explain button. Its answer opens in a reading view over the card; the question stays open. */
  explain?: ExplainButton;
  /** How to measure text; pi-tui's helpers by default. */
  loadMeasure?: () => Promise<Measure>;
  /** Filled with the full answer when the card closes: the label, any note typed after Tab, the selected scope. */
  out?: { label?: string; note?: string; adjust?: number };
}

/** The button the Explain/Read action shows as: "Read explanation" once an answer is cached. */
const readLabel = (read: { by: string; text: string } | undefined, explain: ExplainButton): string =>
  read ? "Read explanation" : explain.label;

/** The explanation as a plain prompt for a select-only host: provenance, the text, and nothing else. */
const readPrompt = (read: { by: string; text: string }): string =>
  `Command explanation\n\nby ${read.by} · AI-written, can be wrong\n\n${read.text}`;

/**
 * Ask a card question and return the chosen option's label, or undefined if the user pressed Esc.
 * Draws the card in pi's terminal UI; elsewhere it uses ctx.ui.select with plainPrompt().
 * The Explain button never answers the question: it opens a reading view, and after it the same
 * choices are offered again. A finished answer is kept, so reading it again asks the model nothing.
 */
export async function askCard(ctx: CardContext, card: QuestionCard, { explain, loadMeasure = loadPiMeasure, out }: AskOptions = {}): Promise<string | undefined> {
  const answer = (label: string | undefined, note?: string, adjust?: number): string | undefined => {
    if (out) { out.label = label; out.note = note; out.adjust = adjust; }
    return label;
  };
  // Hosts that only have ctx.ui.select can't move the scope arrows: each adjustable label shows
  // its default value instead of the {value} marker.
  const labels = (card.options ?? []).map(option => option.label.replace(/\{value\}/g, () => option.adjust?.choices[option.adjust.index] ?? ""));
  if (ctx.mode !== "tui" || !ctx.ui.custom) {
    let read: { by: string; text: string } | undefined;
    for (;;) {
      // The host shows labels as they are, so show visible() ones and map the answer back.
      const offered = explain ? [...labels, readLabel(read, explain)] : labels;
      const picked = await ctx.ui.select(plainPrompt(card), offered.map(visible));
      const choice = picked === undefined ? undefined : offered[offered.map(visible).indexOf(picked)] ?? picked;
      if (!explain || choice !== readLabel(read, explain)) return answer(choice);
      if (!read) {
        try { read = { by: explain!.by, text: await explain!.run() }; }
        catch (error) {
          // A failed read is not an answer and not authoritative: it says so and offers only the way back.
          await ctx.ui.select(visible(`couldn't explain — ${error instanceof Error ? error.message : String(error)}`), ["Back to the choices"]);
          continue;
        }
      }
      // Reading the explanation is separate from deciding: its own prompt, only a way back.
      await ctx.ui.select(visible(readPrompt(read)), ["Back to the choices"]);
    }
  }
  const measure = await loadMeasure().catch(() => plainMeasure);
  const blocked = { kind: card.tone === "info" ? "question" as const : "permission" as const, message: card.lead };
  return ctx.ui.custom<string | undefined>((tui, theme, keys, done) => {
    let selected = 0;
    let finished = false;
    let cache: { width: number; rows: number | undefined; lines: string[] } | undefined;
    // The explanation reads in its own view, not on the card: `read` caches a finished answer so
    // "Read explanation" reopens it without asking the model again, and `reader` is the open view.
    let read: { by: string; text: string } | undefined;
    let reader: { status: "loading" | "ready" | "error"; by: string; text: string } | undefined;
    let readerScroll = 0, readerRoom = 1, readerMax = 0;
    let readerCache: { key: string; lines: string[] } | undefined;
    // The one in-flight explain request: when it started, and the interval animating its spinner.
    // Reopening the reader while it runs reuses it — the model is never asked twice.
    let pendingSince: number | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    const refresh = () => { cache = undefined; readerCache = undefined; if (!finished) tui.requestRender(); };
    const options = (): CardOption[] => explain ? [...(card.options ?? []), { label: readLabel(read, explain), kind: "explain" }] : [...(card.options ?? [])];
    const current = (): QuestionCard => ({ ...card, options: options() });
    const count = () => current().options?.length ?? 0;
    const move = (by: number) => { selected = (selected + by + count()) % count(); refresh(); };
    const stopTimer = () => { if (timer) clearInterval(timer); timer = undefined; };
    // A one-line note for what DAVE is told, typed after Tab; noting is true while it is being edited.
    let note = "", noting = false;
    const finish = (result: string | undefined) => { finished = true; stopTimer(); done(answer(result, note || undefined, card.options?.[selected]?.adjust?.index)); };
    /** The Explain button, freshly pressed: the reader opens on "asking…" at once. */
    const startExplaining = () => {
      reader = { status: "loading", by: explain!.by, text: "" };
      readerScroll = 0;
      if (pendingSince === undefined) {
        pendingSince = Date.now();
        timer = setInterval(refresh, FRAME_MS);
        explain!.run().then(
          // A late answer after Esc only warms the cache — it never reopens the view on its own.
          text => { if (finished) return; read = { by: explain!.by, text }; if (reader?.status === "loading") reader = { status: "ready", by: explain!.by, text }; },
          error => { if (finished) return; if (reader?.status === "loading") reader = { status: "error", by: explain!.by, text: `Couldn't get an explanation: ${error instanceof Error ? error.message : String(error)}` }; },
        ).finally(() => { pendingSince = undefined; stopTimer(); refresh(); });
      }
      refresh();
    };
    const openReader = () => { reader = { status: "ready", by: read!.by, text: read!.text }; readerScroll = 0; refresh(); };
    // Back out of the reader: the card returns with the pointer on the explain/read action.
    const backToCard = () => {
      reader = undefined; readerScroll = 0;
      const i = options().findIndex(o => o.kind === "explain");
      if (i >= 0) selected = i;
      refresh();
    };
    // A tall card scrolls inside the terminal's height, with the options pinned (see renderCardView).
    let scroll = 0, room = 0, started = false;
    const termRows = (): number | undefined => {
      const rows = (tui as unknown as { terminal?: { rows?: number } }).terminal?.rows;
      return typeof rows === "number" && rows > 0 ? Math.max(8, rows - 3) : undefined;
    };
    const lay = (width: number): CardWindow => {
      const rows = termRows();
      const noteLine = noting ? note : undefined;
      if (!rows) return renderCardView(current(), selected, width, theme, measure, { rows: Number.MAX_SAFE_INTEGER, scroll: 0, noteLine });
      let result = renderCardView(current(), selected, width, theme, measure, { rows, scroll, noteLine });
      // On first sight, start where the highlighted (risky) line is, if it would be out of view.
      if (!started) {
        started = true;
        if (result.maxScroll > 0 && result.focus >= result.room - 1) {
          scroll = Math.min(result.maxScroll, Math.max(0, result.focus - 2));
          result = renderCardView(current(), selected, width, theme, measure, { rows, scroll });
        }
      }
      scroll = result.scroll;
      room = result.room;
      return result;
    };
    const page = (by: number) => { const before = scroll; scroll = Math.max(0, scroll + by * Math.max(1, room - 2)); refresh(); if (scroll === before) cache = undefined; };
    /** The open reader view as lines, keeping readerScroll/readerRoom honest as space changes. */
    const readerView = (width: number): string[] => {
      const rows = termRows() ?? Number.MAX_SAFE_INTEGER;
      const showing = reader!.status === "loading"
        ? { by: reader!.by, text: `${spinnerFrame()} Asking ${reader!.by} in a clean session, with only this call to go on — ${elapsed(pendingSince ?? Date.now())}`, status: "loading" as const }
        : { by: reader!.by, text: reader!.text, status: reader!.status };
      const key = `${width}|${rows}|${readerScroll}|${showing.status}|${showing.text}`;
      if (readerCache?.key !== key) {
        const view = renderExplanationReader(showing, width, rows, readerScroll, theme, measure);
        readerScroll = view.scroll; readerRoom = view.room; readerMax = view.maxScroll;
        readerCache = { key, lines: view.lines };
      }
      return readerCache.lines;
    };
    return {
      render(width) {
        if (reader) return readerView(width);
        const rows = termRows();
        if (cache?.width !== width || cache.rows !== rows) cache = { width, rows, lines: lay(width).lines };
        return cache.lines;
      },
      handleInput(data) {
        if (reader) {
          // The reader scrolls and goes back — nothing else. Its keys can't reach the card's options.
          if (keys.matches(data, "tui.select.up")) readerScroll = Math.max(0, readerScroll - 1);
          else if (keys.matches(data, "tui.select.down")) readerScroll = Math.min(readerMax, readerScroll + 1);
          else if (keys.matches(data, "tui.select.pageUp")) readerScroll = Math.max(0, readerScroll - Math.max(1, readerRoom - 1));
          else if (keys.matches(data, "tui.select.pageDown")) readerScroll = Math.min(readerMax, readerScroll + Math.max(1, readerRoom - 1));
          else if (data === "\r" || data === "\x1b" || keys.matches(data, "tui.select.confirm") || keys.matches(data, "tui.select.cancel")) backToCard();
          refresh();
          return;
        }
        if (noting) {
          // While the note is open the keyboard types into it; Enter, Esc or Tab close it.
          if (data === "\r" || data === "\x1b" || data === "\t") { noting = false; refresh(); }
          else if (data === "\x7f" || data === "\b") { note = note.slice(0, -1); refresh(); }
          else if (!data.startsWith("\x1b")) { note += data; refresh(); }
          return;
        }
        // A key on an option picks it outright; ←→ cycle an adjustable {value}; Tab opens the note.
        const keyed = current().options?.findIndex(o => o.key === data);
        if (keyed !== undefined && keyed >= 0) { selected = keyed; finish(current().options![keyed].label); return; }
        if (data === "\x1b[C" || data === "\x1b[D") {
          const option = current().options?.[selected];
          if (option?.adjust) { const n = option.adjust.choices.length; option.adjust.index = (option.adjust.index + (data === "\x1b[C" ? 1 : n - 1)) % n; refresh(); }
          return;
        }
        if (data === "\t") { if (current().options?.some(o => o.notePrompt)) { noting = true; refresh(); } return; }
        if (keys.matches(data, "tui.select.up")) move(-1);
        else if (keys.matches(data, "tui.select.down")) move(1);
        else if (keys.matches(data, "tui.select.pageUp")) page(-1);
        else if (keys.matches(data, "tui.select.pageDown")) page(1);
        else if (keys.matches(data, "tui.select.cancel")) finish(undefined);
        else if (keys.matches(data, "tui.select.confirm")) {
          const label = current().options?.[selected]?.label;
          if (explain && label === readLabel(read, explain)) (read ? openReader : startExplaining)();
          else finish(label);
        }
      },
      invalidate() { cache = undefined; readerCache = undefined; },
      dispose() { finished = true; stopTimer(); },
    };
  }, { blocked });
}
