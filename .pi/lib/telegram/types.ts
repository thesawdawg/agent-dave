// Shapes shared by the Telegram bridge: the slice of the Telegram Bot API it uses, and the extension-UI
// records pi sends and expects in RPC mode (see pi's docs/rpc-extension-ui.md).

export interface TgUser { id: number }
export interface TgChat { id: number; type: string }
export interface TgMessage {
  message_id: number;
  from?: TgUser;
  chat: TgChat;
  text?: string;
}
export interface TgCallbackQuery {
  id: string;
  from: TgUser;
  data?: string;
  message?: { message_id: number; chat: TgChat };
}
export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  callback_query?: TgCallbackQuery;
}

export interface TgButton { text: string; callback_data: string }
/** Rows of inline buttons under a message. */
export type TgKeyboard = TgButton[][];

/** A request pi sends when an extension calls ctx.ui.*. Dialog methods wait for a response. */
export interface UiRequest {
  type: "extension_ui_request";
  id: string;
  method: string;
  title?: string;
  message?: string;
  options?: string[];
  placeholder?: string;
  prefill?: string;
  notifyType?: string;
  timeout?: number;
}

/** The answer to a dialog request: exactly one of value, confirmed or cancelled. */
export interface UiResponse {
  type: "extension_ui_response";
  id: string;
  value?: string;
  confirmed?: boolean;
  cancelled?: boolean;
}

/** One message to show in Telegram. `seq` ties a dialog's message back to its pending request. */
export interface Outgoing {
  text: string;
  keyboard?: TgKeyboard;
  seq?: number;
}
