# Relay review: work list

> **Superseded 2026-11-21.** The pi-courier relay was removed from DAVE. Remote session control moves to manager-dave (`docs/specs/manager-dave/remote-control.md`). Kept as history.

Plan for the changes in [spec.md](spec.md). Recommendation: pi-courier. The pick and the open
questions (Q1–Q4 in spec.md) are Sawyer's to answer before removal starts.

Same testing rule as the guard review: one small test for the path that does damage, then a hand
check on a real phone. There is little to unit-test here — most of the work is deletion plus docs —
so the hand check carries the weight.

## Phase 1: decide — done 2026-11-17

- [x] Sawyer picks the relay (spec recommendation: pi-courier). **Picked: pi-courier.**
- [x] Q1: homeserver — deferred to setup time; `relay.md` documents matrix.org + E2EE, self-hosted
  Conduit and self-hosted Synapse.
- [x] Q2: version pin — docs pin `pi-courier@1.8.2` (the version reviewed in spec.md); review again
  before updating.
- [x] Q3: digit-reaction fat-finger on save-scope — closed 2026-11-17 with a DAVE-side gate:
  over RPC (`ctx.mode === "rpc"`), a persistent save (project/everywhere) requires typing `SAVE`
  via `ctx.ui.input`, same mechanism as the RUN gate; anything else returns to the card unsaved.
  Session-only approvals stay one tap. In `remember()` in `guard.ts`, tested in `guard.test.mjs`.
- [x] Q4: keep the Android path (`dave-android.sh`, docs/android.md) — decided 2026-11-17, out of
  scope for the relay work.

## Phase 2: remove Telegram — done 2026-11-17

- [x] Deleted `.pi/lib/telegram/` (all 10 files), `scripts/dave-telegram.mjs`,
  `scripts/telegram-setup.sh`, `tests/telegram.test.mjs`.
- [x] Deleted `docs/telegram.md`; wrote `docs/relay.md` for pi-courier.
- [x] README: remote-mode row now points at `docs/relay.md`.
- [x] Roadmap: #36 marked superseded; new item #50 under tier 11.
- [x] acceptance-checklist: section Q rewritten for pi-courier hand checks.
- [x] guard-review todo line 86: reworded to the relay bridge.
- [x] `git grep -ni telegram` returns only historical/explanatory references.
- [x] Full test suite passes minus `tests/telegram.test.mjs` (172 pass; the release.mjs failure is
  the pre-existing missing-git-identity environment issue).

## Phase 3: adopt the relay — docs done 2026-11-17

`docs/relay.md` covers, mirroring telegram.md's structure:

- [x] Install: `npm install -g pi-courier@1.8.2` (with `--allow-scripts` note for gated npm 11).
- [x] Homeserver options (Q1 deferred): matrix.org + E2EE, Conduit, Synapse (incl. rate-limit note).
- [x] `pi-courier setup`: trusted users, guest tier, multi-project rooms mapped to the old
  "listed folders" rule (`/pmctl` in the management room).
- [x] systemd `--user` service + `loginctl enable-linger`; watchdog optional.
- [x] Guard section: questions arrive as messages; answer by reply or reaction; an unanswered
  question blocks; the person-only floor and `RUN` typing still apply.
- [x] Risk section carried over and updated (stolen Matrix account, homeserver trust boundary,
  small-screen taps, third-party pin).
- [x] Keep-work-projects-off guidance.

## Phase 4: hand check on the real phone

- [ ] `/status`-equivalent, a `/guard status` card, and a plain prompt round-trip.
- [ ] Trigger a guard card; answer with a digit reaction: the call runs. Deny: blocked, nothing ran.
- [ ] A person-only floor call (e.g. `env`) arrives as a question and cannot be pre-approved.
- [ ] Service restart mid-card: the old question is dead; the call was blocked, not run.
- [ ] From a second Matrix account: no reply at all.
- [ ] Note anything that asked and should not have, and vice versa — same feedback loop as the guard.

## Out of scope

- remote-pi's local agent mesh (pi↔pi over UDS) — separate roadmap item if wanted.
- Building a DAVE-owned relay from scratch — rejected while pi-courier covers the need.
- Rich card UI (real buttons) in Matrix — upstream feature; typed/reaction answers suffice for v1.
