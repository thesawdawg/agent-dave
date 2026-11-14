// "Something is working": a spinner line above the editor while the guard waits on a model (the
// judge, or the explainer), so a pause never looks like a hang. Lines stack when several requests
// run at once, and each one goes when its request settles, success or failure.
//
// In pi's terminal UI it's an animated widget; hosts without it (RPC: VS Code, Zed) get a footer
// status; with no UI at all, the work just runs.
import { lazyMeasure, type CardTheme } from "./question-card.ts";
import { elapsed, FRAME_MS, spinnerFrame } from "./spinner.ts";

export { SPINNER } from "./spinner.ts";

interface Line { render(width: number): string[]; invalidate(): void; dispose?(): void }
type WidgetFactory = (tui: { requestRender(): void }, theme: CardTheme) => Line;
/** The subset of pi's extension context the board needs. */
export interface ActivityContext {
  hasUI?: boolean;
  mode?: string;
  ui: { setWidget?(key: string, factory: WidgetFactory | undefined): void; setStatus?(key: string, text: string | undefined): void };
}
type Task = { label: string; since: number; limitMs?: number };

/** One board per extension; `key` names its widget and status slot. */
export function activityBoard(key: string) {
  const tasks = new Map<number, Task>();
  const measure = lazyMeasure();
  let next = 0;
  let shown: ActivityContext["ui"] | undefined; // the UI the widget is on, to clear it there
  let timer: ReturnType<typeof setInterval> | undefined;

  /** "label · 4s (up to 30s)", shortening the label (never the timer) to fit `width`. */
  const text = (t: Task, now: number, width: number) => {
    const timer = ` · ${elapsed(t.since, now)}${t.limitMs ? ` (up to ${Math.round(t.limitMs / 1000)}s)` : ""}`;
    const room = width - measure.width(timer);
    const label = measure.width(t.label) <= room ? t.label : `${measure.wrap(t.label, Math.max(1, room - 1))[0] ?? ""}…`;
    return label + timer;
  };
  const stopTimer = () => { if (timer) clearInterval(timer); timer = undefined; };

  /** Bring the widget or status in line with the running tasks. */
  function sync(ctx: ActivityContext) {
    const ui = ctx.ui;
    if (ctx.mode !== "tui" || !ui.setWidget) {
      const first = tasks.values().next().value as Task | undefined;
      ui.setStatus?.(key, first ? `${first.label}…${tasks.size > 1 ? ` (+${tasks.size - 1} more)` : ""}` : undefined);
      return;
    }
    if (!tasks.size) {
      stopTimer();
      shown?.setWidget?.(key, undefined);
      shown = undefined;
      return;
    }
    if (shown) return; // already on screen; it reads the task list live
    shown = ui;
    ui.setWidget(key, (tui, theme) => {
      stopTimer();
      timer = setInterval(() => tui.requestRender(), FRAME_MS);
      return {
        render(width) {
          const now = Date.now();
          return [...tasks.values()].map(t => {
            const line = text(t, now, width - 2);
            return `${theme.fg("accent", spinnerFrame(now))} ${theme.fg("muted", line)}`;
          });
        },
        invalidate() { /* renders from the task list every frame */ },
        dispose: stopTimer,
      };
    });
  }

  return {
    /** Run `work`, showing `label` (and how long it may take, `limitMs`) until it settles. */
    async run<T>(ctx: ActivityContext, label: string, work: () => Promise<T>, limitMs?: number): Promise<T> {
      if (!ctx.hasUI) return work();
      const id = next++;
      tasks.set(id, { label, since: Date.now(), limitMs });
      sync(ctx);
      try {
        return await work();
      } finally {
        tasks.delete(id);
        sync(ctx);
      }
    },
  };
}
