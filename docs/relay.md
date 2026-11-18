# DAVE over a self-hosted relay (Matrix)

Talk to DAVE from your phone through a Matrix homeserver you control. A small service,
[pi-courier](https://github.com/Hi-Barry/pi-courier), runs `pi --mode rpc` on the server and
relays text both ways. Guard approvals arrive as chat questions you answer with a reply or a
reaction tap. The terminal does not need to stay open.

This replaces the Telegram bridge (removed; see [relay-review](relay-review/spec.md) for why).
Any Matrix client works — Element X, Element Web, FluffyChat — there is no custom app to install.

v1 is **text only, Linux server only (Ubuntu 24.04+)**, same as the bridge it replaces.

## Set up (once, on the server)

1. Install DAVE and pi the usual way (`setup.sh`) and connect a model provider. pi-courier needs
   Node ≥ 22.19 and pi ≥ 0.83 installed globally — check `pi --version`.
2. Pick a homeserver (the relay layer):
   - **matrix.org + E2EE** — no server to run. Create a second account for the bot, enable
     encryption in `pi-courier setup`, and matrix.org cannot read room content.
   - **Self-hosted Conduit** — single Rust binary, small footprint, full control.
   - **Self-hosted Synapse** — the standard; heavier but best documented. If you run Synapse,
     raise the bot's rate limit or its live "working" card will lag behind (`rc_message`, or a
     per-user `override_ratelimit`; pi-courier's README has the recipe).
3. Install the bridge, pinned to a reviewed version:

   ```bash
   npm install -g pi-courier@1.8.2
   ```

   On npm ≥ 11 with the install-scripts gate, install once with
   `--allow-scripts=pi-courier,@matrix-org/matrix-sdk-crypto-nodejs` — the gate silently skips the
   postinstall that fetches the (sha256-verified) E2EE native library. Do **not** use
   `pi install npm:pi-courier`: that only adds a usage-hint command inside pi, not the service.
4. Run `pi-courier setup`. It asks for the homeserver URL, the bot's credentials, whether to
   enable E2EE (say yes), and multi-project mode. You become a trusted user; anyone else gets a
   challenge-code pairing flow or no reply.
5. `pi-courier enable` installs a `systemd --user` service; run
   `sudo loginctl enable-linger $USER` so it survives logout and reboots. An optional watchdog
   (`deploy/watchdog/`) restarts a dead bridge and can alert a Matrix room.
6. Open the bot's DM in your Matrix client and send a message.

Config lives at `~/.config/pi-courier/pi-courier.json`. `pi-courier logs`, `restart`, `status`
and `update` manage the service — or from inside DAVE: `/dave relay status`, `/dave relay logs`,
`/dave relay doctor` (checks node, pi, pi-courier, config and the service) and
`/dave relay restart` (confirms first: restarting ends the channel you're talking on for a few
seconds).

**`/dave relay wizard` does the whole setup in place.** It installs the pinned pi-courier if
missing (with the npm ≥ 11 allow-scripts flag so E2EE's native library lands), asks the same
questions `pi-courier setup` does — homeserver (matrix.org or your URL), bot login or pasted
token, your trusted Matrix ID, E2EE, workdir, single- vs multi-project — then writes the config
atomically at 0600 and offers to `enable` (or `restart`, if already running) the service.
Existing configs are merged: rerunning pre-fills everything and offers to keep the saved token
when the homeserver is unchanged. It refuses to overwrite a config it can't parse. Run it on
the server terminal if you can — it works over the bridge too, but warns first that a password
or token you type becomes a chat message. `/dave relay setup` still lists the manual steps.

## Using it

Plain text goes to DAVE. Every slash command works because the bridge drives pi over RPC —
`/new`, `/compact`, `/model`, `/guard …`, `/dave …`, `/skill:name` all behave as in the terminal.

When the guard asks a question (confirm/select/input/editor over RPC), the bot posts it as a
chat message:

| Question | Answer |
|---|---|
| confirm | reply `y` / `n`, or tap ✅ / ❌ |
| select | reply the number, or tap the digit reaction (≤ 10 options) |
| input / editor | reply with the text |

A question nobody answers stays open and the call does not run — same semantics as the terminal.
`/stop` mirrors Esc: it clears the queue, aborts the run, and tells you what was dropped.
`/recap` posts a handoff card before `/new`.

With **multi-project mode** on, the bot keeps a management room plus one isolated room per
project (`/pmctl` administers them). Only trusted users can create or enter project rooms —
treat that as today's "listed folders" rule: your work folders join only when you make a room
for them.

## What it can reach (least access by default)

A trusted user is an admin of everything the bot touches — the allowlist is the boundary, same
as the Telegram bridge's user-id check was. Keep `auth.trustedUsers` to exactly you; use
`auth.guestUsers` (middle tier, no admin power) if you ever share the bot.

Keep work projects (`sawyerb-ksu`) off the project list unless you accept that the conversation
passes through the homeserver — your own if self-hosted, matrix.org's otherwise (E2EE limits
that to metadata).

The guard is unchanged: the server's `guard.jsonc` and dial apply, and the person-only floor
(env secrets, opaque commands, sends carrying local input) still requires you, typed. `RUN`
answers arrive as ordinary input questions — you type it in chat.

## How it works

`pi-courier run` drives `pi --mode rpc`, the same protocol the removed Telegram bridge used —
under RPC `ctx.mode = "rpc"` and `ctx.hasUI = true`, so the guard and DAVE cards already take
their `ctx.ui.select` fallback (`.pi/lib/question-card.ts`) and no DAVE extension changed.
Sessions persist to `~/.pi/agent/sessions` and resume across restarts.

## Limits and risks

- **A stolen Matrix account is a stolen DAVE.** The allowlist checks the sender's MXID. Turn on
  your homeserver's two-factor / secure-backup protection, and prefer E2EE rooms.
- **The homeserver is the trust boundary.** Self-hosted: only you. matrix.org: content is safe
  with E2EE on; metadata (who talks, when) is not.
- **Small screen, easy mistakes.** A digit reaction sits one tap from the wrong option — read
  the card before tapping. Persistent saves are protected: over RPC, "don't ask again" (project
  or everywhere) requires typing `SAVE`, the same deliberate-word gate as `RUN`; a mis-tap or a
  wrong word just returns you to the card. Session-only approvals stay one tap.
- **pi-courier is third-party code with a fast release cadence.** Pin the version, review before
  updating, and skip its self-update.
- **The service runs with your account's permissions.** For stronger isolation run it (and pi)
  in a container or VM — same advice pi itself gives.
- Replies arrive per finished turn, not word by word. Tool-loop progress edits a single "working"
  card in place where the client supports edits.
