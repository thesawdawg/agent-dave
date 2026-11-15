import type { TgChat, TgUser } from "./types.ts";

/**
 * True only for a private chat with a user on the allowlist. Everyone else, groups included, is ignored
 * without a reply, so the bot gives a stranger nothing to probe.
 */
export function isAllowed(allowed: readonly number[], from: TgUser | undefined, chat: TgChat | undefined): boolean {
  return !!from && !!chat && chat.type === "private" && chat.id === from.id && allowed.includes(from.id);
}
