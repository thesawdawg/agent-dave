import type { Outgoing, TgKeyboard, UiRequest, UiResponse } from "./types.ts";

/** A dialog pi is waiting on. `choices` is set for select and confirm, absent for free text. */
interface Pending { id: string; kind: "select" | "confirm" | "text"; choices?: string[] }

/** Past this many characters a button label may be cut by the phone, so the options are also listed in the text. */
const LONG_LABEL = 28;
const CANCEL = "✖ Cancel (Esc)";

/**
 * Turns pi's extension-UI requests into Telegram messages and the answers back into responses.
 * Callback data is `u<seq>:<n>` (n = choice index, or x for cancel); a stale or repeated tap finds
 * no pending request and does nothing. Messages are plain text on purpose: a command that contains
 * Markdown characters must show exactly as it is.
 */
export class UiBridge {
  private pending = new Map<number, Pending>();
  private next = 1;

  /** The message to show for a request, or undefined when there is nothing to show (status bars, titles, widgets). */
  present(req: UiRequest): Outgoing | undefined {
    switch (req.method) {
      case "notify": {
        const mark = req.notifyType === "error" ? "✖ " : req.notifyType === "warning" ? "⚠ " : "";
        return req.message ? { text: mark + req.message } : undefined;
      }
      case "select": return this.choice(req, "select", req.options ?? []);
      case "confirm": return this.choice(req, "confirm", ["Yes", "No"]);
      case "input": return this.freeText(req, req.placeholder ? `(${req.placeholder})` : "");
      case "editor": return this.freeText(req, req.prefill ? `Current text:\n${req.prefill}\n\nSend the new text.` : "");
      default: return undefined;
    }
  }

  private choice(req: UiRequest, kind: "select" | "confirm", choices: string[]): Outgoing {
    const seq = this.next++;
    this.pending.set(seq, { id: req.id, kind, choices });
    const lead = [req.title, kind === "confirm" ? req.message : undefined].filter(Boolean).join("\n\n");
    const list = choices.some((c) => c.length > LONG_LABEL) ? "\n\n" + choices.map((c, i) => `${i + 1}. ${c}`).join("\n") : "";
    const keyboard: TgKeyboard = [
      ...choices.map((c, i) => [{ text: c, callback_data: `u${seq}:${i}` }]),
      [{ text: CANCEL, callback_data: `u${seq}:x` }],
    ];
    return { text: lead + list, keyboard, seq };
  }

  private freeText(req: UiRequest, extra: string): Outgoing {
    const seq = this.next++;
    this.pending.set(seq, { id: req.id, kind: "text" });
    const text = [req.title, extra, "Reply with your answer."].filter(Boolean).join("\n\n");
    return { text, keyboard: [[{ text: CANCEL, callback_data: `u${seq}:x` }]], seq };
  }

  /** The answer for a button tap, with the label to show as a toast; undefined if the tap matches nothing pending. */
  tap(data: string): { response: UiResponse; label: string } | undefined {
    const m = /^u(\d+):(\d+|x)$/.exec(data);
    if (!m) return undefined;
    const seq = Number(m[1]);
    const p = this.pending.get(seq);
    if (!p) return undefined;
    this.pending.delete(seq);
    if (m[2] === "x") return { response: { type: "extension_ui_response", id: p.id, cancelled: true }, label: "Cancelled" };
    const label = p.choices?.[Number(m[2])];
    if (label === undefined) return undefined;
    if (p.kind === "confirm") return { response: { type: "extension_ui_response", id: p.id, confirmed: m[2] === "0" }, label };
    return { response: { type: "extension_ui_response", id: p.id, value: label }, label };
  }

  /** True while a free-text question waits, so the next plain message is its answer, not a new prompt. */
  get awaitingText(): boolean {
    return [...this.pending.values()].some((p) => p.kind === "text");
  }

  /** The newest free-text question answered with this text, or undefined if none waits. */
  answerText(text: string): UiResponse | undefined {
    const seqs = [...this.pending.entries()].filter(([, p]) => p.kind === "text").map(([s]) => s);
    const seq = seqs.at(-1);
    if (seq === undefined) return undefined;
    const p = this.pending.get(seq)!;
    this.pending.delete(seq);
    return { type: "extension_ui_response", id: p.id, value: text };
  }

  /** Cancels every open question (for /stop and when pi exits) and returns the responses to send. */
  cancelAll(): UiResponse[] {
    const out = [...this.pending.values()].map((p): UiResponse => ({ type: "extension_ui_response", id: p.id, cancelled: true }));
    this.pending.clear();
    return out;
  }

  /** Forgets every open question without answering, for when the pi process that asked them is gone. */
  clear(): void { this.pending.clear(); }
}
