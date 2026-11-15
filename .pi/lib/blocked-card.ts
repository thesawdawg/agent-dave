// Read-only "blocked" cards: when a guard blocks a tool call on its own (a never rule, the judge,
// nobody there to ask), the user sees what was blocked and why, not just the model.
//
// The card is a custom session entry: it shows in the chat transcript, stays in the session
// history, and is never sent to the model. Hosts without pi's terminal UI get a notification.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { lazyMeasure, plainPrompt, renderCard, type CardTone, type QuestionCard } from "./question-card.ts";

/** What a transcript card holds: a question card with nothing to choose. The tone defaults to "never". */
export type BlockedCard = Omit<QuestionCard, "tone" | "options" | "escHint"> & { tone?: CardTone };
/** The subset of pi's extension context that showing a card needs. */
interface BlockedContext { hasUI?: boolean; mode?: string; ui: { notify(message: string, level: "info" | "warning"): void } }

const asCard = (card: BlockedCard): QuestionCard => ({ ...card, tone: card.tone ?? "never" });

/**
 * Register the transcript renderer for `customType` and return the function that shows a card.
 * Each extension uses its own customType, so two extensions never register the same renderer.
 */
export function blockedCards(pi: Pick<ExtensionAPI, "appendEntry" | "registerEntryRenderer">, customType: string) {
  const measure = lazyMeasure();
  pi.registerEntryRenderer<BlockedCard>(customType, (entry, _options, theme) => {
    const card = entry.data;
    if (!card) return undefined;
    return { render: (width: number) => renderCard(asCard(card), -1, width, theme, measure), invalidate() { /* renders from entry data */ } };
  });
  return (ctx: BlockedContext, card: BlockedCard): void => {
    pi.appendEntry(customType, card);
    if (ctx.hasUI && ctx.mode !== "tui") ctx.ui.notify(plainPrompt(asCard(card)), asCard(card).tone === "info" ? "info" : "warning");
  };
}
