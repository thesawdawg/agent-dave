/** Short inline lists for Pi's terminal. RPC clients keep their native selection dialogs. */
import type {ExtensionContext} from '@earendil-works/pi-coding-agent';
import {lazyMeasure} from './question-card.ts';
import {notifyReadable} from './terminal-text.ts';
import {visible} from './visible.ts';

const measure = lazyMeasure();
const line = (text: string) => visible(text).replaceAll('\n', ' ');

function fit(text: string, width: number): string {
  if (measure.width(text) <= width) return text;
  if (width < 2) return '…';
  let prefix = '';
  for (const char of text) {
    if (measure.width(prefix + char) >= width) break;
    prefix += char;
  }
  return prefix + '…';
}

/** Keep focus on the section just visited, even if its status text changed. */
export async function setupChoice(ctx: ExtensionContext, title: string, options: string[], focus = 0): Promise<string | undefined> {
  if (!options.length) return;
  if (ctx.mode !== 'tui' || !ctx.ui.custom) return ctx.ui.select(title, options);
  const labels = options.map(line);
  return ctx.ui.custom<string | undefined>((tui, theme, keys, done) => {
    let index = Math.max(0, Math.min(focus, labels.length - 1));
    let room = 5;
    return {
      render(width) {
        room = Math.max(1, Math.min(5, labels.length, Math.floor(tui.terminal.rows / 4)));
        const start = Math.max(0, Math.min(index - Math.floor(room / 2), labels.length - room));
        const count = room < labels.length ? `  ${index + 1}/${labels.length}` : '';
        const header = visible(title).split('\n').flatMap(text => measure.wrap(text, Math.max(1, width - 1)));
        return [
          ...header.map((text, i) => i ? theme.fg('text', text) : theme.bold(theme.fg('accent', text))),
          ...labels.slice(start, start + room).map((text, i) => {
            const active = start + i === index;
            return theme.fg(active ? 'accent' : 'text', fit((active ? '› ' : '  ') + text, width));
          }),
          theme.fg('muted', fit(`↑↓ move  Enter select  Esc ${title === 'DAVE setup' ? 'close' : 'back'}${count}`, width)),
        ];
      },
      handleInput(data) {
        if (keys.matches(data, 'tui.select.cancel')) return done(undefined);
        if (keys.matches(data, 'tui.select.confirm') || data === '\n') return done(options[index]);
        if (keys.matches(data, 'tui.select.up') || data === 'k') index--;
        else if (keys.matches(data, 'tui.select.down') || data === 'j') index++;
        else if (keys.matches(data, 'tui.select.pageUp')) index -= room;
        else if (keys.matches(data, 'tui.select.pageDown')) index += room;
        else return;
        index = Math.max(0, Math.min(labels.length - 1, index));
        tui.requestRender();
      },
      invalidate() {},
    };
  });
}

/** A report stays in the editor until dismissed, so the next menu cannot cover it. */
export async function setupDetails(ctx: ExtensionContext, title: string, message: string): Promise<void> {
  if (ctx.mode !== 'tui' || !ctx.ui.custom) {
    if (ctx.hasUI) await ctx.ui.select(visible(`${title}\n${message}`), ['Back']);
    else notifyReadable(ctx, message);
    return;
  }
  const paragraphs = visible(message).split('\n');
  return ctx.ui.custom<void>((tui, theme, keys, done) => {
    let top = 0, room = 1, max = 0;
    return {
      render(width) {
        const lines = paragraphs.flatMap(text => text ? measure.wrap(text, Math.max(1, width - 1)) : ['']);
        room = Math.max(1, Math.min(10, tui.terminal.rows - 6));
        max = Math.max(0, lines.length - room);
        top = Math.min(top, max);
        const help = max ? `↑↓ scroll  Enter/Esc back  ${top + room}/${lines.length}` : 'Enter/Esc back';
        return [
          theme.bold(theme.fg('accent', fit(title, width))),
          ...lines.slice(top, top + room).map(text => theme.fg('text', text)),
          theme.fg('muted', fit(help, width)),
        ];
      },
      handleInput(data) {
        if (keys.matches(data, 'tui.select.cancel') || keys.matches(data, 'tui.select.confirm') || data === '\n') return done();
        if (keys.matches(data, 'tui.select.up') || data === 'k') top--;
        else if (keys.matches(data, 'tui.select.down') || data === 'j') top++;
        else if (keys.matches(data, 'tui.select.pageUp')) top -= room;
        else if (keys.matches(data, 'tui.select.pageDown')) top += room;
        else return;
        top = Math.max(0, Math.min(max, top));
        tui.requestRender();
      },
      invalidate() {},
    };
  });
}
