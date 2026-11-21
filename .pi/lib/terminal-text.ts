import { lazyMeasure } from "./question-card.ts";
import { visible } from "./visible.ts";

type Severity = "info" | "warning" | "error";
type TextColor = "text" | "toolTitle";
type TextTheme = { fg(color: TextColor, text: string): string };
type TextBlocks = readonly { type: string; text?: string }[];
type NoticeContext = {
  mode?: string;
  hasUI?: boolean;
  ui: { theme?: TextTheme; notify(message: string, severity: Severity): void };
};

const PREVIEW_LINES = 10; // Match Pi's default tool-result preview.
const columns = lazyMeasure();

function plainText(text: string): string {
  // External commands can supply their own SGR colors. Keep the characters and apply our own style.
  return visible(text.replace(/\x1b\[[0-9;:]*m/g, "").replace(/\r\n/g, "\n").replace(/\t/g, "   "));
}

/** Keep native notifications ephemeral and clear Pi's outer faint style in the local terminal. */
export function notifyReadable(ctx: NoticeContext, message: string, severity: Severity = "info"): void {
  const theme = ctx.hasUI && ctx.mode === "tui" ? ctx.ui.theme : undefined;
  if (theme) {
    ctx.ui.notify(`\x1b[22m${theme.fg("text", plainText(message))}`, severity);
    return;
  }
  ctx.ui.notify(message, severity);
}

export function textOf(content: string | TextBlocks): string {
  return typeof content === "string" ? content
    : content.flatMap(block => block.type === "text" && block.text !== undefined ? [block.text] : []).join("\n");
}

/** A plain-text component that wraps before styling, using Pi's own terminal column measurement. */
export function renderTerminalText(message: string, theme: TextTheme, color: TextColor, outputPad = 0) {
  const text = plainText(message);
  return {
    render(width: number): string[] {
      if (!text.trim()) return [];
      const padding = Math.min(outputPad, Math.max(0, Math.floor((width - 1) / 2)));
      const margin = " ".repeat(padding);
      return columns.wrap(text, Math.max(1, width - padding * 2)).map(line => margin + theme.fg(color, line) + margin);
    },
    invalidate(): void { /* rendered with the current theme and width */ },
  };
}

/** Use Pi's panel foreground while keeping its backgrounds, expansion and error state. */
export function renderToolResult(
  result: { content: TextBlocks },
  { expanded }: { expanded: boolean },
  theme: TextTheme,
  { keyText }: { keyText(action: "app.tools.expand"): string },
) {
  const lines = textOf(result.content).split("\n");
  const remaining = lines.length - PREVIEW_LINES;
  if (expanded || remaining <= 0) return renderTerminalText(lines.join("\n"), theme, "toolTitle");
  const shortcut = keyText("app.tools.expand");
  const hint = `… (${remaining} more lines${shortcut ? `, ${shortcut} to expand` : ""})`;
  return renderTerminalText([...lines.slice(0, PREVIEW_LINES), hint].join("\n"), theme, "toolTitle");
}
