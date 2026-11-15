import test from 'node:test';
import assert from 'node:assert/strict';
import {Bridge} from '../.pi/lib/telegram/bridge.ts';

const ALLOWED = 111;

/** Records what the bridge sends to Telegram and to DAVE, so a test can check both sides. */
function setup() {
  const sent = [];
  const prompts = [];
  const responses = [];
  let handlers;
  const api = {
    sendMessage: async (chatId, text, keyboard) => { sent.push({chatId, text, keyboard}); return sent.length; },
    clearKeyboard: async () => {},
    answerCallback: async () => {},
    sendTyping: async () => {},
    getUpdates: async () => [],
    getMe: async () => 'bot',
  };
  const link = {
    setHandlers: h => { handlers = h; },
    prompt: async text => { prompts.push(text); },
    respond: r => { responses.push(r); },
    abort: async () => {}, newSession: async () => {}, switchProject: async () => {}, shutdown() {},
    projects: () => ({names: ['workspace'], current: 'workspace'}),
    status: async () => 'ok',
  };
  const bridge = new Bridge({api, link, allowedUserIds: [ALLOWED], log: () => {}});
  const message = (from, text, chatType = 'private') => ({update_id: 1, message: {message_id: 1, from: {id: from}, chat: {id: from, type: chatType}, text}});
  return {bridge, sent, prompts, responses, ask: request => handlers.onUiRequest(request), message};
}

test('a stranger, or a group, gets no reply and nothing reaches DAVE', async () => {
  const t = setup();
  await t.bridge.handleUpdate(t.message(999, 'run rm -rf /'));
  await t.bridge.handleUpdate(t.message(ALLOWED, 'hello from a group', 'group'));
  await t.bridge.idle();
  assert.deepEqual(t.sent, []);
  assert.deepEqual(t.prompts, []);
});

test('an approval becomes buttons, and a tap answers it; a second tap does nothing', async () => {
  const t = setup();
  await t.bridge.handleUpdate(t.message(ALLOWED, 'git commit please'));
  await t.bridge.idle();
  assert.deepEqual(t.prompts, ['git commit please']);

  t.ask({type: 'extension_ui_request', id: 'q1', method: 'select', title: 'guard · approval needed\n\nrun: git commit -m x', options: ['Yes, once', 'No']});
  await t.bridge.idle();
  const card = t.sent.at(-1);
  assert.match(card.text, /git commit -m x/);
  assert.deepEqual(card.keyboard.map(row => row[0].text), ['Yes, once', 'No', '✖ Cancel (Esc)']);

  const tap = data => ({update_id: 2, callback_query: {id: 'c', from: {id: ALLOWED}, data, message: {message_id: 1, chat: {id: ALLOWED, type: 'private'}}}});
  await t.bridge.handleUpdate(tap(card.keyboard[1][0].callback_data));
  await t.bridge.handleUpdate(tap(card.keyboard[0][0].callback_data));
  assert.deepEqual(t.responses, [{type: 'extension_ui_response', id: 'q1', value: 'No'}]);
});
