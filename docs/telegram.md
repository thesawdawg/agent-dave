# DAVE over Telegram

Talk to DAVE from your phone. A small service on a Linux server runs `pi --mode rpc` for you and relays text both ways.
Guard approvals arrive as buttons. The terminal does not need to stay open.

v1 is **text only, Linux server only (Ubuntu 24.04+)**. No voice, photos, files, group chats, WSL2, macOS, Windows or Termux.

## Set up (once, on the server)

1. Install DAVE and pi the usual way (`setup.sh --user`) and connect a model provider. The bridge uses whatever model pi has by default; it hard-codes none.
2. In Telegram, message **@BotFather**, send `/newbot`, and keep the token it gives you. Message **@userinfobot** to see your numeric user id.
3. On the server:

   ```bash
   bash scripts/telegram-setup.sh
   ```

   It checks node 22.19+, pi and a connected provider, asks for the token (hidden) and your user id, verifies the token with Telegram,
   writes `~/.dave/telegram.json` (mode 600) and installs `dave-telegram.service` as a `systemd --user` unit. `TELEGRAM_BOT_TOKEN` and
   `TELEGRAM_USER_ID` in the environment answer the two questions without a terminal.
4. Run the one command it prints, `sudo loginctl enable-linger $USER`, so the service survives logout and reboots.
5. Open your bot in Telegram and send `/start`.

Reruns keep the saved config. `--status` shows the config and the service; `--uninstall` removes the service and keeps `telegram.json`.

## Using it

Plain text goes to DAVE. When the guard needs approval, you get the same card as in the terminal (the full command, why it asked, the
options) with a button per option plus **Cancel (Esc)**, which blocks the call. A question that wants typed text (such as `RUN`) waits for
your next message.

| Send | What happens |
|---|---|
| `/stop` | Closes open questions (as cancel) and aborts the run |
| `/new` | Starts a fresh session |
| `/status` | Project, model, running or not, messages in the session |
| `/project`, `/project <name>` | List the folders you can reach, or switch. Each folder keeps its own session |
| `/dave …`, `/guard …` | Work as in the terminal; their cards arrive as plain messages |
| `/help` | The list above |

## What it can reach (least access by default)

A fresh install lists **one** project: an empty folder, `~/.dave/telegram/workspace`. Add folders on purpose, on the server:

```bash
bash scripts/telegram-setup.sh --add-project myrepo /home/you/code/myrepo
```

`/project` only switches among listed folders and never takes a path from the chat. Keep work projects (`sawyerb-ksu`) off the list unless you
accept that the conversation passes through Telegram's servers.

The guard is unchanged: the server's `guard.jsonc` and dial apply. An approval that cannot be sent is **cancelled, which blocks the call**, and
so is one still open when the bridge or pi stops. An open card has no timeout: if your phone is offline it waits for you.

## How it works

`scripts/dave-telegram.mjs run` long-polls Telegram and drives `pi --mode rpc` ([pi's RPC docs](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md)).
Under RPC, pi reports `ctx.mode = "rpc"` and `ctx.hasUI = true`, so DAVE's approval cards already take their plain `ctx.ui.select` path
(`.pi/lib/question-card.ts`); no DAVE extension changed. The code is in `.pi/lib/telegram/`:

| File | Job |
|---|---|
| `access.ts` | Allowlist: a private chat with an allowed user id; everyone else gets no reply |
| `config.ts` | `~/.dave/telegram.json`: validated, written mode 600, refused if others can read it |
| `api.ts` | Telegram Bot API over `fetch` (no dependency); the token never appears in an error |
| `ui-bridge.ts` | pi's `select`, `confirm`, `input`, `editor`, `notify` ↔ buttons and messages |
| `pi-rpc.ts`, `session.ts` | The pi child process: JSONL framing (LF only), one process per project, restarted on demand |
| `bridge.ts` | Routing, commands, typing indicator, polling with backoff |
| `lock.ts` | One bridge per bot token (a second poller would steal updates) |
| `text.ts` | Splits long text at 4000 characters and never cuts anything off |

Messages that arrived while the bridge was down are dropped on start, so an old message never runs as new work. On start the bot tells you
"DAVE is online".

## Limits and risks

- **A stolen Telegram account is a stolen DAVE.** The allowlist checks the sender's user id, not the token. Turn on Telegram two-step verification.
- **Telegram sees the conversation** (bot chats are not end-to-end encrypted).
- **Small screen, easy mistakes.** "Always allow (save a rule)" is one tap away from "Yes, once". Read the card.
- **Project trust.** pi decides whether to load a folder's own `.pi/` resources (extensions, settings) through project trust, and nobody is at the
  server to answer. Not tested without `--approve`. Use the user-level install, which loads DAVE from the package, and settle trust for any
  folder with its own `.pi/` once on the server in pi (it is saved in `~/.pi/agent/trust.json`) before listing it as a project.
- **The service runs with your account's permissions.** pi's own advice applies: for stronger isolation run it in a container or VM.
- Replies arrive when each model message finishes, not word by word. Plain text only (no formatting), so commands show exactly as they are.
