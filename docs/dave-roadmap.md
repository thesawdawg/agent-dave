# DAVE roadmap

Source: harness review of 2026-11-14 (compared against Claude Code, Aider, Cline,
Codex CLI, opencode, and pi 1.5.2's own docs). Numbers match that review.
Work in the order of the tiers; inside a tier, in the order listed.

Legend: `[ ]` to do · `[~]` in progress · `[x]` done · `[-]` skipped or deferred.
Mark an item `[x]` only with evidence (a test run, a hand-test result, a commit).

Rule from `AGENTS.md`: keep tests minimal. Hand-test first, and add automated
tests only after Sawyer has tried the behavior and agrees.

## Docs

- [x] **Example project** with a complete `.pi/`, project `AGENTS.md`, `.dave/` notes and a `dave_task`
  walkthrough: [example-project/](example-project/README.md). Its guard rules and extension paths were
  checked against the real code; loading it in a live pi session is not yet checked (see its README).
- [x] Example revisited after #1 to #3: persistence, `dave_check`, fingerprints and the new refusal messages, replayed on a scratch git copy.

## Tier 1: close gaps between `AGENTS.md` and the code

Status of #1 to #3, 2026-11-14: **implemented, automated tests pass (90), not yet hand-tested in a live pi
session.** They stay `[~]` until Sawyer has run [acceptance-checklist.md](acceptance-checklist.md) section J.

- [~] **#4 Hand acceptance pass.** Checklist: [acceptance-checklist.md](acceptance-checklist.md).
  Sections B1 to B3 ticked by Sawyer. The rest is waiting on Sawyer's results; section J covers #1 to #3.
- [~] **#1 Persist the task board across sessions.** `.dave/task.json` (git-ignored); a brand-new session with no board
  entries loads it; tree navigation does not; a loaded task needs fresh evidence.
  - [x] Location and format: one file per project folder, `{version, savedAt, state}`, atomic write
  - [x] Write on every change, load on `session_start` (fallback only; session entries win)
  - [x] `.dave/task.json` in `.gitignore` (root and example)
  - [ ] Hand-test: start a task, quit pi, open a new session, `/dave status` (checklist J1 to J2)
- [~] **#2 Tie evidence to the actual diff.**
  - [x] Evidence record: `[ran|noted tree <fingerprint>] text`; board keeps `startTree`, `evidenceTree`, `checksFailing`
  - [x] `done` refused when files changed after the last evidence, or the last `dave_check` failed
  - [x] Fingerprint follows content (git tree hash in a temporary index), so committing does not stale evidence; `.dave/` excluded
  - [x] Specific refusal messages for every rejected transition (was one generic sentence)
  - [x] `/dave done force`, typed by the human only
  - [ ] Hand-test: record evidence, edit a file, try `done`; commit, try `done` (checklist J4 to J8)
- [~] **#3 Hooks using unused pi events** (`tool_result`, `agent_before_settle`).
  - [x] Project check profile `.pi/checks.json` (argv lists, no shell), guard-protected; `dave_check` tool and `/dave check`
  - [x] Check after edit: `afterEdit` commands run after `write`/`edit`/`multiedit`; failures appended to the tool result
  - [x] Stop gate: one reminder per prompt, then the model may stop
  - [ ] Hand-test in live pi: the two hooks fire (checklist J9 to J11). **Risk:** the mock pi in the tests does not
    prove pi delivers these events or honors `continue: true` from `agent_before_settle`

## Tier 2: borrowed from other harnesses

- [ ] **#5 Checkpoint and undo.** Snapshot the tree before each agent turn into `refs/dave/`
  (no branch change, no push); add `/dave undo`.
- [ ] **#6 Plan mode.** `/dave plan` restricts the model to read tools via `pi.setActiveTools` until Sawyer approves.
- [ ] **#7 Background workers.** Non-blocking `dave_review` and `dave_implement` with progress and
  completion notice; a pre-approved check profile for writers; `/dave worktrees` list and prune.
- [~] **#8 Audit log of Guard decisions.** Model and judge decisions and setting changes are now logged per user (see #30); allow/deny decisions by rules are not. Append-only `.dave/audit.jsonl`
  (call, rule, verdict, who decided); `/guard why`; feeds the v2 "last n events" review and budget tracking (C7).

## Tier 3: local-model fit

- [ ] **#9 Trim the skill list.** Move the AWS skills to an opt-in pack.
- [ ] **#10 Cap the board injection** in `before_agent_start` (latest N entries plus a count).
- [ ] **#11 Try pi `codemode`** for exploration and large outputs; check how Guard sees calls made inside it first.
- [ ] **#12 Per-role models** (reviewer, judge, explainer) in `dave.json`.

## Tier 4: structural

- [ ] **#13 OS-level isolation for workers** (Docker or Gondolin; see pi's `containerization.md`).
- [ ] **#14 Split `guard.ts`** (1,416 lines, against the "no god-files" rule).
- [ ] **#15 Recheck the old audit findings** in [app-design-output/recommendations.md](../app-design-output/recommendations.md)
  (A to I). The acceptance checklist section C gives a quick first read on A and B. Also pin `uvx mcp-server-fetch`.
- [ ] **#16 Headless read-only runs** (`pi --print` for scheduled reviews).
- [ ] **#17 Redmine draft-only tool** (preview of status update or time entry written to a file, no posting).

## Tier 5: from the first live session (analysis of pi-session 2026-11-14)

Measured in that session (238 s, one prompt): 55% waiting on approvals for read-only commands, 44% model generation,
0.6% tools; first call ingested 13.2k tokens (skills 73% of the system prompt); the stop gate fired with no edits;
the model misread `needsReview` and kept a stale board after `dave_check`.

- [~] **#18 Read-only commands in this folder run without asking.** Live (L1-L10 session): `git status`/`git log` ran silently; `2>/dev/null` made one command wait 107 s, fixed under #26. `readOnlyCommands` (default `allow`) in `guard.jsonc`:
  a short allowlist of programs and git subcommands that only look, naming no real file outside the project or the skill
  folders, with no flag that writes or runs a program. Rules still win; secrets stay blocked. The three batches that cost
  132 s in the session now run silently (checked through the real guard). Hand test: checklist L1 to L3.
- [x] **#19 Stop gate: judge this run only.** Live: a question-only prompt was not nagged; after a docs edit it spoke once and the reply was one line (about 11 s, was 18 s). Baseline taken at the start of each prompt; `.pi/guard.jsonc` is left out of the
  fingerprint (approvals rewrite it); nudge text asks for a one-line reply. Hand test: L4, L5.
- [~] **#20 A board the model reads correctly.**
  - [x] Plain-language summary in the prompt (evidence stale / failing / fresh, "not a code-review request", how long ago it was saved)
  - [x] `dave_check` result ends with the board's current state, so it is not stale within a run
  - [-] Rename `needsReview`: skipped; the summary line fixes the misreading without touching every doc and test
  - [x] Move the board from the system prompt to a message sent only when it changes (cache-friendly): done 2026-11-16 under #25(b), checked live
  - [ ] Hand test: L6, L7
- [x] **#21 Useful `dave_check` evidence.** Live: evidence reads `ℹ tests 90; ℹ pass 90; ℹ fail 0`. Optional `"summary"` regex per check in `.pi/checks.json`; both shipped profiles use it. Hand test: L8.
- [~] **#22 Fewer skills in the prompt.** Live: first call 10,409 tokens (was 13,204) in 27.0 s (was 36.7 s); 25 skills, 14,113 characters (was 39, 26,922).
  - [x] AWS skills (14, about a third of the prompt) moved to [skill-packs/aws/](../skill-packs/README.md), off by default; the README says how to turn them on
  - [ ] Sawyer's call, not done here: hide unused tools from user-level packages (web search/fetch tools, `egm_subagent`: ~6.3k characters of schema)
  - [ ] Hand test: L9, L10
- [~] **#23 `AGENTS.md` wording.** Approved and made 2026-11-14 (the three changes below). Recheck in live pi: see #28.
- [x] **#24 Housekeeping.** `pi-session-*.html` exports are git-ignored. The three "Always allow" rules in `.pi/guard.jsonc` are now redundant; left for Sawyer to keep or drop.

The `AGENTS.md` changes made for #23 (approved by Sawyer, 2026-11-14):
1. Resume-first: replace "read `dave_task` status" with "the task board is already in your context at the start of every
   turn; call `dave_task` `status` only to refresh after something may have changed it".
2. Add: "When asked what to work on or what is next, load the `dave` skill first."
3. Add: "Search with `git grep` (it skips `node_modules`) instead of `grep -r`."

## Tier 6: from the L1-L10 session (L1-L10.jsonl, 2026-11-14)

Five prompts, 513 s. Generation 233 s (1,890 output tokens), 107 s waiting on a person, tools under 2 s.

- [~] **#25 The prompt cache is missed on every new prompt.** Part (a) done 2026-11-14: ages are now whole days ("today", "yesterday"), so the
  board note is identical from prompt to prompt while the board is unchanged (checked on the real extension). Part (b) is optional and
  still open. Live measurements (2026-11-14, pi 1.5.2 run by Claude against the same model server): prompts with an unchanged board and unchanged
  settings hit the cache fully (15,511 of 15,533 tokens cached, 8 s); switching the thinking level between prompts misses it fully; and the prompt
  after one that changed the board (a `dave_check`) re-read all 16,798 tokens in 43.6 s. That last cost is what part (b) would remove. Original finding: All 4 prompt starts had `cacheRead` 0 (27 to 38 s each); inside a prompt the
  cache works (e.g. 10,567 cached tokens on the second call). The 3 misses after the first cost 98 s, about 60 s of it prefill a hit
  would have avoided. Cause: the system prompt differs between prompts: the board note's "last saved N min ago" (added under #20) and the
  raw board, which changes whenever evidence is recorded. Options were:
  - [x] (a) day-granular age ("saved today / 2 days ago") so the text is stable all day: fixes the age part only, low risk
  - [x] (b) done 2026-11-16, as a persistent message instead of the `context` event: the system prompt is now constant, and the board is sent
    as a message in the conversation only when its text changed since the model last saw it (always after a resume or `/tree`), saying it
    replaces any earlier one. Live A/B (pi 1.5.2, the 27B model, 6 prompts in one session): unchanged board, 10,116 of 10,251 tokens cached;
    first prompt after a `/dave start`, 239 new tokens and 10,268 cached (was a full re-read of 16,798 tokens, 43.6 s); after a `/dave queue`
    the model still named the right task and queue. Hand test: L11 now expects a cache hit after a board change too.
- [x] **#26 `2>/dev/null` made read-only commands ask.** `namesOnlyHere` counted `/dev/null` as a real file outside the project; it now uses the
  guard's existing list of non-file targets (`/dev/null`, `/dev/stdout`, `/dev/stderr`, `/dev/tty`). `> out.txt` still asks.
- [x] **#29 A task loaded from an old file read "today" in later sessions.** The age came from the session entry's own timestamp (when it was
  copied in), so the prompt text flipped from "3 days ago" to "today" after the first resume and cost one cache miss. The board entry now
  carries its real `savedAt`. Found and fixed from live runs in pi; second prompt went from 709 new tokens to 31.
- [ ] **#27 Identical evidence piles up.** The same `ran tree 3a071cd18d84 … tests 90` line was recorded 3 times (two `dave_check`, one
  `/dave check`), and the board is in the prompt. Replace a repeat for the same tree and command instead of appending.
- [x] **#28 Recheck after the `AGENTS.md` change.** Live (pi 1.5.2, non-interactive): for "What should we work on?" the model quoted the new `AGENTS.md` rule, loaded the `dave` skill first, ran `dave.sh brief`, and did not call `dave_task status`. Original finding: In this session (before it) the model called `dave_task status` although the prompt said
  the board was already there, and did not load the `dave` skill for "what should we work on?". L12.
- Observation, no change proposed: the stop gate fired for a docs-only edit while the active task was an old "testing" placeholder, and the
  model attached a test run to it. It followed the nudge sensibly; the cost was one 0.7 s check.

## Tier 7: model-to-model and model-to-judge settings in the guard (2026-11-14, requested by Sawyer)

Decisions: a model may never review its own session (same model, same address); a single model address means no reviewer by
default and the user is asked; both checkers must allow and the stricter answer wins; settings are per user, not per project;
risk warnings climb and the top level needs `RUN`; every decision is audited per user. Package focus: a plugin installed in `~/.pi/`.

- [~] **#30 Per-user reviewer, judge and audit settings.**
  - [x] Library: settings file, endpoint and independence rules, risk levels, combine rule, audit writer (`guard-models.ts`, `guard-audit.ts`)
  - [x] Wired into the guard: reviewer off by default, never the session's own model, both must allow, first-refusal ends it
  - [x] `/guard models`, `/guard audit`, risk-based `yes` / `RUN` on `/guard dial` and the Turn the dial card
  - [x] Project `explainer` and `judge.url` removed (reported as ignored); schema, README and example updated
  - [ ] Hand test: checklist M1 to M10
  - [ ] Open: a project `guard.jsonc` can still set `judge.allowAt` and `judge.maxVerdict`, which loosen the judge a little

## Tier 8: install as a user-level pi package (2026-11-14, requested by Sawyer)

- [~] **#31 One-command, user-level install.**
  - [x] `package.json` pi manifest: DAVE's extensions and the `dave`, `coding-task`, `memory` skills (tested loading from an empty folder)
  - [x] The `dave` skill vendored into `skills/dave` with its NOTICE (MIT, from NousResearch/hermes-agent); scanned for personal data first. Upstream copy: thesawdawg/agent-skills (not compared)
  - [x] Guard falls back to `~/.pi/agent/guard.jsonc` when a folder has no `.pi/guard.jsonc`; a project file replaces it entirely
  - [x] `install.sh` (the copy-and-paste bootstrap) and `setup.sh | --update | --uninstall` (`--user` was folded into plain `setup.sh` on 2026-11-16, #43); `templates/guard.jsonc`; default model set in `~/.pi/agent/settings.json`
  - [x] Tested in a throwaway home folder: fresh install, second run changes nothing, the prompt pi builds lists the package skills and `~/.pi/agent/AGENTS.md`
  - [ ] Hand test on a clean machine: checklist N1 to N9. Not yet run with a live model (the LAN server was unreachable); the guard and skills were checked without one
  - [ ] Tag a release (`v0.1.0`) after the clean-machine test; make `install.sh` default to it and put the tagged URL in the README
  - [ ] `AGENTS.md` is Sawyer's personal baseline (names, GitHub accounts, Redmine); a public install gets it as is. Decide whether to ship a generic one
  - [x] Checked: pi inside a folder with its own `.pi/extensions` while the package comes from another copy refuses the package copy (`Tool "dave_task" conflicts with …`); documented in TROUBLESHOOTING. A cleaner answer (the extensions noticing each other) is open
  - [ ] Windows: `install.ps1` / `setup.ps1 -User`

## Tier 9: readable command output (2026-11-15, requested by Sawyer)

- [~] **#32 `/guard` and `/dave` as colour-coded cards.** `/guard` status, dial, test, models, judge, audit, on/off and `/dave` status,
  every board action, `check` and refusals now draw framed cards with headed sections and badged rows (word plus glyph, so colour is never the
  only signal); hosts without the terminal UI get the same text. Cards are session entries: they stay in the transcript and never reach the model.
  - [x] Section rows in the card renderer; builders in `guard-cards.ts` and `board-card.ts`; tests updated
  - [ ] Hand test: checklist O1 to O10
  - [ ] Not converted: the one-line warnings and prompts inside `/guard judge setup`, `/guard explain`'s answer (already a card), and the approval cards themselves

## Tier 10: versions and updates (2026-11-15, requested by Sawyer)

- [~] **#33 Setup keeps a saved model connection.** Any provider in `models.json` that lists models counts; our `endpoint` provider is refreshed quietly when it answers and kept untouched when it doesn't. `--reconfigure` asks again.
  - [x] Done, tested with a fake endpoint, and re-run end to end in a scratch home
  - [ ] Hand test: checklist P1, P2
- [~] **#34 Semver and Conventional Commits.** `scripts/release.mjs` (version from the commits since the last tag, `CHANGELOG.md` with a written summary, commit, tag), a `commit-msg` hook that enforces the format, tags for every version, `v0.1.0` baseline. See [versioning.md](versioning.md).
  - [x] Release script, hook and rules tested; first release cut as part of the push that added them
  - [ ] Hand test: checklist P9
  - [ ] Version 1.0.0 criteria are written down in versioning.md; Sawyer's personal task list is still to be added there
- [~] **#35 `/dave version` and `/dave upgrade`.** Compares the installed version with the newest `vX.Y.Z` tag (read with `git ls-remote`, no token), lists what is new, runs only when typed, stops with a reason if GitHub can't be read; `upgrade` asks, then runs `setup.sh --update`. `install.sh` and `--update` follow the newest tag.
  - [x] Tested with a fake git, and end to end against a scratch origin: install the newest tag, cut a release, detect it, upgrade, re-run
  - [ ] Hand test: checklist P3 to P8 (needs two published releases)
  - [ ] Not done: the old `/dave-update` prompt (a model-led dependency review that ends in a source PR) is unchanged and still unimplemented as an automatic flow

## Tier 11: remote use (2026-11-15, requested by Sawyer)

- [x] **#36 DAVE over Telegram → superseded 2026-11-17 by #50 (self-hosted relay).** Built and live-checked against a fake Telegram; never deployed with a real bot. Removed because bot chats are not E2E and every conversation — including guard cards — passed through Telegram's servers. See [relay-review/spec.md](relay-review/spec.md).
- [x] **#50 DAVE over a self-hosted relay (pi-courier → Matrix) → superseded 2026-11-21 by manager-dave remote control.** The relay code, wizard, tests and `relay.md` were removed; phone control of every agent session (DAVE included) is planned in manager-dave (`docs/specs/manager-dave/remote-control.md`). The `SAVE` gate over RPC stays. History below. Replaces #36. A standalone bridge (`pi-courier`) drives `pi --mode rpc`; the homeserver is the relay — self-hosted Conduit/Synapse or matrix.org with E2EE. All slash commands work; guard questions are answered by reply or reaction tap. See [relay-review/todo.md](relay-review/todo.md).
  - [x] Review of candidates (pi-courier vs remote-pi): spec.md; pick = pi-courier (2026-11-17)
  - [x] Telegram bridge code, tests and docs removed
  - [-] Hand test on the server: checklist Q1 to Q8 — dropped with the removal (never run)
  - [x] Fat-finger on save-scope answers (carried from #36): closed 2026-11-17 — over RPC a persistent save requires typing `SAVE`; session approvals stay one tap
  - [x] Android path stays (Q4 in spec.md, decided 2026-11-17) — out of scope for the relay work

## Tier 12: model connections (2026-11-15, requested by Sawyer)

- [~] **#37 Check, tag and keep model connections accurate.** Setup step 7 asks permission to edit `settings.json` and `models.json`; `scripts/connections.mjs` and `/dave models` verify that models exist, read capabilities, tag names by purpose (`[agent]`, `[chat]`, `[vision]`, `[reasoning]`, `[decision]`, `[decision-s1]`) and repair a missing or decision-model default. See [connections.md](connections.md).
  - [x] Fixes the bug where a decision model (clef) could become the default: setup tags it and never defaults to one
  - [x] Pure planning module, two tests, strict type check; live-checked against the real servers on a copy of the config
  - [ ] Hand test: checklist R1 to R10
  - [ ] Deferred (2026-11-15, Linux focus first): `scripts/android-setup.sh` doesn't call the new step; tools probe (`[agent]` relies on the server reporting tools); `--probe` for `[agent]`


## Tier 13: prompt and context budget (2026-11-16, from a review of how DAVE loads into pi)

Measured with pi 1.5.2 on a dead endpoint: the system prompt is about 24 KB (skills listing 14.5 KB, `AGENTS.md` 6.4 KB, pi's own base 2.4 KB); DAVE's six tools are about 2.3 KB of declarations.

- [x] **#38 The board is a change-only message, not part of the system prompt.** Same change as #25(b); the first prompt after a board change read 239 new tokens instead of re-reading 16.8k.
- [x] **#39 Tools that cannot work are not declared.** `dave_publish_update` is hidden unless a GitHub repository and `DAVE_GITHUB_TOKEN` are set; `dave_review` and `dave_implement` are hidden when workers are set to 0 in `dave.json`. About 130 to 380 tokens. Checked in real pi.
- [x] **#40 Skills listing (14.5 KB, 25 skills, 20 of them from `~/.agents/skills`).** `/dave skills [hide|show NAME]` keeps a hide list in `dave.json`; hidden skills are removed from pi's list in `before_agent_start` (no skill file is edited, so updates and other agents are unaffected). Checked in real pi: hiding 7 skills took the request from 25 skills to 18 and cut about 5.4 KB. Sawyer's list: web-pentest, cloudflare-temporary-deploy, flask-tests, datasecurer, constructor, archify (codex-delegate was deleted instead of hidden). DAVE's static prompt text moved to a prompt section (shared `addSection` with android) because returning a whole `systemPrompt` would have kept the full list.
- [~] **#41 Skills from `thesawdawg/agent-skills`, one copy.** Decided 2026-11-16: the 8 vendored copies in `.pi/skills` are removed (no drift) and `skills.json` + `scripts/skills.mjs` + setup step 8 install them from agent-skills after asking (a shallow git clone and a copy of plain folders into the shared `~/.agents/skills`, decided 2026-11-16: DAVE filters what loads with `/dave skills hide`, so nothing needs to move; no symlinks, no `npx`; a precheck of both folders finds duplicates and clashes with bundled skills, and removing extra copies is a separate default-No question). Found while testing: a copy of a bundled skill in `~/.agents/skills` beats the bundled one silently, so DAVE now repoints such an entry to the bundled folder in `before_agent_start` (`preferBundled`): recommended (the 8 minus cloudflare, plus `system-one`, `pr-grill-me`), extras (`commit-documentor`, `cloudflare-temporary-deploy`), planning (ideator, constructor, datasecurer, app-design). Not shipped: `workflow-rules` (says never to push; conflicts with the guard's approved push), `flask-tests`, `web-pentest`, `codex-delegate`. Tested against a local git repo standing in for agent-skills; the first run against GitHub is by hand (checklist S2). `skills/dave` stays bundled on purpose (decided 2026-11-16): every DAVE skill is bundled as real files, no symlinks, so the repo is portable as cloned; its source of truth is this repo. `codex-delegate` is not part of DAVE.
- [-] **#42 A global `SYSTEM.md`.** Not done: it replaces pi's whole base prompt (tool list and usage rules). `AGENTS.md` stacks across folders; a project's own `APPEND_SYSTEM.md` would replace a user-level one.

- [x] **#43 One entry script.** `setup.sh` is the only installer: plain `./setup.sh` is the account-wide install (it was `--user`; `--user` is removed), `--dev` adds commit checks and the VS Code profile, and step 10 (integrations) is now part of the main flow. Steps are numbered 1 to 11 in one sequence. `install.sh` only downloads DAVE and runs `setup.sh`. Checked end to end in a throwaway home with stand-in `pi` and `uv`. The Redmine connector's packages are downloaded only after Redmine is enabled (step 9 or `--integrations`), and setup opens with the banner and a greeting, shows a progress bar and a reason for each step, spins while slow installs run, shares one look between the shell and Node parts (`scripts/style.mjs`, `scripts/banner.txt`; colour only on a terminal), and ends with a report (`scripts/setup-report.mjs`). Still open: `setup.ps1` (Windows) has no account-wide mode, connections step or skills step.
- [x] **#44 GitHub is two separate questions, both defaulting to no.** (1) Read GitHub for you (the read-only GitHub service, across every repository your token can see; the token decides which). (2) Your own copy of DAVE as `owner/repository`, used only by `dave_publish_update` for draft update pull requests; most people leave it blank. Before, the repository answer also switched the read-only service on, so reading GitHub across projects needed an unrelated repository name. Setup's closing report shows both.
- [x] **#45 Saving a guard pattern failed with ENOENT in a folder with no project policy.** The "This project" save always opened `<folder>/.pi/guard.jsonc`, but a folder without one uses the user's `~/.pi/agent/guard.jsonc` (a project file replaces it; they are never merged). Now the scope card offers only what exists: This session, This project (when the folder has its own file), **Everywhere** (the user policy), with a note when a global rule would not apply here. "Always allow" saves to the file in effect and asks where when both exist; the dial's "save" and the judge's routing use the same file instead of silently dropping to this session. Saving never creates a project policy, which would replace the user policy. Checklist U1 to U4.
- [x] **#46 Pattern creation in plain words, with an AI suggestion.** The old flow asked people to edit a wildcard in a text editor, and only suggested anything for a few reading commands. Now: (1) plain choices, narrowest first, labelled with what they cover (`guard-pattern-help.ts`), recommending the exact call for commands that change files; (2) *Suggest one for me (AI)*, a clean-session model that sees only the call and its folder (`pattern-guide.ts`, same model as the explainer), whose proposal is checked by the guard (valid pattern, really matches this call) and described by code, not by the model; (3) *Type my own* with examples; (4) one review card with the pattern in words, the real files it would cover and a heads-up when broad, replacing the separate scope and confirm cards. A bad pattern now returns to the choices, not the approval card. Checklist V1 to V7.
- [x] **#47 Nothing on a guard card is cut off.** The renderer used to drop the middle of any block over 12 lines ("… 14 lines …") and show only the first line of a long title, block label or section heading; a wide label or narrow terminal could push a row past the frame. Now every value wraps in full (checked at widths 100 to 20 with pi-tui's own measuring, wide characters included). A card taller than the terminal is a window onto its body: options and key hints are pinned, ▲/▼ lines count what is above and below, PgUp/PgDn page by a stride that shows every line, and it opens on the highlighted line. Checklist W1 to W4.
- [x] **#48 Patterns climb the path, and compound commands are reviewed one step at a time.** (1) The pattern choices for a path argument now climb the folders one rung at a time (`dir/*` for anything directly in the folder, then `folder/**` for everything under each folder above, up to a ceiling: the project folder when the path is inside it, otherwise below `/home` and your own home folder), so `ls -la /home/x/project/project-1/` offers the exact call, `/home/x/project/*` and `/home/x/**`, each checked to still cover the call; programs and tools that change files stop at the first folder, and a path outside the project gets a heads-up. (2) New guard setting `compoundCommands` (now default `whole`): a line with several steps that need an answer gets one card for the line listing each pending step, with per-step answers under More; `each-step` keeps one card per step (once, session, pattern, rule, block) and the line runs only if all are approved. Checklist X1 to X6. Open: a Back to the previous step.
- [~] **#49 DAVE World.** `/dave-world` opens a dark workshop with the current project's task save point, evidence receipts, and a session journal. Guard decisions replay at the Gatehouse. The first version serves one project on localhost or a private IPv4 LAN. A town of project workbenches can follow once the save point proves useful for resuming work.
