import type { TgKeyboard, TgUpdate } from "./types.ts";

/** The Telegram Bot API calls the bridge uses. An interface so tests can stand in for the network. */
export interface TelegramApi {
  getUpdates(offset: number, timeoutSec: number, signal?: AbortSignal): Promise<TgUpdate[]>;
  sendMessage(chatId: number, text: string, keyboard?: TgKeyboard): Promise<number>;
  clearKeyboard(chatId: number, messageId: number): Promise<void>;
  answerCallback(callbackId: string, text?: string): Promise<void>;
  sendTyping(chatId: number): Promise<void>;
  /** The bot's own username, to prove the token works. */
  getMe(): Promise<string>;
}

interface ApiReply<T> { ok: boolean; result?: T; description?: string }

/** Talks to api.telegram.org over fetch. The token is part of the URL, so it is kept out of every error message. */
export function createTelegramApi(token: string, fetchImpl: typeof fetch = fetch): TelegramApi {
  async function call<T>(method: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    let res: Response;
    try {
      res = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new Error(`telegram ${method}: network error (${error instanceof Error ? error.name : "unknown"})`);
    }
    const reply = (await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }))) as ApiReply<T>;
    if (!reply.ok) throw new Error(`telegram ${method}: ${reply.description ?? `HTTP ${res.status}`}`);
    return reply.result as T;
  }
  return {
    getUpdates: (offset, timeoutSec, signal) => call<TgUpdate[]>("getUpdates", { offset, timeout: timeoutSec, allowed_updates: ["message", "callback_query"] }, signal),
    sendMessage: async (chatId, text, keyboard) =>
      (await call<{ message_id: number }>("sendMessage", { chat_id: chatId, text, ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}) })).message_id,
    clearKeyboard: async (chatId, messageId) => {
      await call("editMessageReplyMarkup", { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } });
    },
    answerCallback: async (callbackId, text) => { await call("answerCallbackQuery", { callback_query_id: callbackId, ...(text ? { text } : {}) }); },
    sendTyping: async (chatId) => { await call("sendChatAction", { chat_id: chatId, action: "typing" }); },
    getMe: async () => (await call<{ username: string }>("getMe", {})).username,
  };
}
