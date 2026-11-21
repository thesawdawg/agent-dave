# Relay review: replacing the Telegram bridge

> **Superseded 2026-11-21.** The pi-courier relay was removed from DAVE. Remote session control moves to manager-dave (`docs/specs/manager-dave/remote-control.md`). Kept as history.

Research date: 2026-11-17. Branch: `feat/improvements`.

Status: proposal for review. Nothing installed, nothing removed. Decision is Sawyer's.

The Telegram bridge ([telegram.md](../telegram.md), roadmap #36) works but sends every conversation —
including guard approval cards — through Telegram's servers, and bot chats are not end-to-end
encrypted. This review picks a self-hosted relay to replace it and scopes the removal.

## What the replacement must do

Taken from telegram.md and how the bridge is actually used:

| Need | Why |
|---|---|
| Always-on service on a Linux server | The terminal does not stay open; pi runs under `pi --mode rpc` |
| Guard approvals answerable from the phone | The whole point: a card arrives, you answer, the call runs or blocks |
| Slash commands (`/guard`, `/dave`, `/new`, `/stop`, `/status`) | The bridge today forwards them verbatim |
| Project folders under least access | Today: only listed folders, never a path from chat |
| One allowlisted person; everyone else ignored | Today's access.ts checks the sender's user id |
| Self-hosted, or content encrypted | The reason Telegram is being replaced |

## Candidates

### pi-courier 1.8.2 (Hi-Barry) — [repo](https://github.com/Hi-Barry/pi-courier)

Standalone service, same shape as the bridge DAVE already has:

```
Matrix bot ←→ pi-courier ←→ pi --mode rpc (system-installed)
```

- **Architecture: matches.** RPC-driven, so every slash command, skill and prompt template works —
  that is its stated reason for existing. `/guard`, `/dave` work unchanged.
- **Approvals: covered.** Extension questions (confirm/select/input/editor over RPC) post as chat
  messages; answer by replying, or by tapping a reaction — confirms get ✅/❌, selects get digit
  keycaps up to 10 options. Same interaction the Telegram bridge gives with buttons, slightly less
  fat-finger-proof (reactions sit in a row; see R3 below).
- **Access control: stronger than today.** `auth.trustedUsers` MXID list, plus a challenge-code
  pairing flow for new users and a `guestUsers` middle tier. `/trusted`, `/revoke` admin commands.
- **Projects: covered, differently.** Multi-project mode gives each project its own isolated room
  under a management room (`/pmctl`); single-project default. Project paths are created by trusted
  users only — comparable to today's `/project` over a listed set, not identical: rooms are created
  from chat by trusted users rather than pre-listed on the server.
- **Self-hosted: yes, with a Matrix homeserver.** Any homeserver works — self-host Synapse/Conduit
  for full control, or matrix.org with E2EE enabled (it ships the Matrix crypto native lib). The
  homeserver is the relay; a self-hosted homeserver sees only what a relay operator sees, and E2EE
  rooms hide content even there.
- **Ops: better than today.** systemd user unit, watchdog with Matrix alerting, self-update,
  session persistence and resume, queue-drop semantics mirroring Esc, tool-call aggregation edits.
- **Costs.** 83.6 MB install (the E2EE native binding, postinstall-downloaded and sha256-verified —
  a supply-chain surface to pin). Requires Node ≥ 22.19 and pi ≥ 0.83 global. Single small
  maintainer (8★, ~4.6k downloads/mo) but 800+ commits and very active. You also need a Matrix
  account for the bot — a homeserver you run, or a matrix.org account.
- **Version note:** pin it. Self-update exists; DAVE convention is reviewed pins.

### remote-pi 0.7.0 (jacobaraujo7) — [repo](https://github.com/jacobaraujo7/remote_pi)

A different product, not a bridge: a pi **extension** inside a running session, a Rust WebSocket
relay, and a Flutter mobile app that pairs by QR code.

```
Flutter app ──wss──► Relay (Rust) ◄──wss── pi extension (inside a live pi)
```

- **Architecture: does not match.** The extension lives inside a pi process somebody started. There
  is no headless service that owns `pi --mode rpc` — the app attaches to a session that is already
  running. For "DAVE always reachable on the server", you would have to keep a pi session alive
  yourself, which is exactly what the bridge process exists to do.
- **Approvals: not demonstrated.** The app exposes typed quick actions (compact, new session, model,
  thinking level) and chat — "it is not a generic slash-command picker; the SDK does not expose
  programmatic invocation for most builtins." Nothing documents forwarding extension questions
  (the guard's `ctx.ui.select`) to the phone. Until proven otherwise, guard cards over remote-pi
  would have nobody to answer them.
- **Commands: gaps.** `/guard`, `/dave`, skills are unreachable from the app — quick actions only.
- **Privacy: relay sees plaintext.** Documented honestly and repeatedly: TLS in transit, Ed25519
  pairing, but no E2E — "a relay operator can see routed plaintext protocol content and metadata."
  Self-hosting (Docker image or `cargo build`) puts that operator under your control, which is
  acceptable — but it is a weaker default than Matrix E2EE. The public relay
  (relay-rp1.jacobmoura.work) exists and must not be used for DAVE.
- **Client lock-in.** The phone client is the project's own app (Play Store / App Store / APK
  sideload). Standard-client freedom is zero; if the app stalls, the channel dies.
- **Extras we did not ask for.** Local agent mesh (pi↔pi over a UDS broker) — interesting for later
  multi-DAVE work, not part of this decision.
- **Known sharp edges (upstream docs):** pairing token data can briefly enter model context; local
  broker trusts same-OS-user processes; pre-1.0 wire-label churn between relay and extension
  versions.

### Also seen and rejected without deep review

- `@relaymessenger/pi` — another hosted relay service (Relay Messenger), not self-hosted.
- `pi-chaos-relay` — bridges to a CHAOS relay server and *back out to Telegram/Discord/email*;
  hosted-relay model, does not remove the third party.

## Recommendation

**pi-courier.** It is the only candidate that is the same thing the Telegram bridge is — an
always-on RPC bridge on the server — while replacing the third party with a homeserver you can run
yourself, keeping every command, and answering guard questions from chat. remote-pi is a good
remote-control app for a live session but cannot replace the bridge; it stays interesting for the
local agent mesh (pi↔pi), which is a separate roadmap conversation.

## Remaining questions for Sawyer

- **Q1. Homeserver**: run your own (Conduit is the light option, Synapse the standard one), or use
  matrix.org with E2EE on? This decides whether "self-hosted" is full-stack or trust-the-homeserver.
- **Q2. Version pin**: pi-courier releases fast. Pin `pi-courier@1.8.2` (reviewed here) or the
  newest reviewed release at install time?
- **Q3. Reaction safety** (carried from roadmap #36's open item): on a phone, the digit for "save
  approval" sits one tap from "yes once". pi-courier answers selects with digit reactions; do we
  want save-scope options to require a typed reply instead? That is upstream behaviour — if wanted,
  it is a feature request or a fork point, not config.
- **Q4. Android path**: `docs/android.md` / `dave-android.sh` exist for phone-side use. Does
  replacing Telegram also retire that, or does the Matrix client take over there too?

## What replacing fully removes

- `.pi/lib/telegram/` (10 files: access, api, bridge, config, lock, pi-rpc, session, text, types,
  ui-bridge)
- `scripts/dave-telegram.mjs`, `scripts/telegram-setup.sh`, `tests/telegram.test.mjs`
- `docs/telegram.md` → replaced by a new `docs/relay.md` for the chosen path
- README remote-mode row, roadmap #36 (mark superseded → new item), acceptance-checklist section Q
- guard-review todo line 86 (Telegram render check → becomes "approval card renders and answers
  over the chosen relay")

What survives: nothing in pi core changes — under RPC `ctx.mode = "rpc"`, `ctx.hasUI = true`, and
the guard already takes the `ctx.ui.select` fallback that pi-courier serves reactions for. The
telegram ui-bridge was the only DAVE-side glue and it is replaced wholesale by pi-courier's
question→message→reaction path.
