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
- [ ] **#8 Audit log of Guard decisions.** Append-only `.dave/audit.jsonl`
  (call, rule, verdict, who decided); `/guard why`; feeds the v2 "last n events" review and budget tracking (C7).

## Tier 3: local-model fit

- [ ] **#9 Trim the skill list.** Move the AWS skills to an opt-in pack.
- [ ] **#10 Cap the board injection** in `before_agent_start` (latest N entries plus a count).
- [ ] **#11 Try pi `codemode`** for exploration and large outputs; check how Guard sees calls made inside it first.
- [ ] **#12 Per-role models** (reviewer, judge, explainer) in `dave.json`.

## Tier 5: from the first live session (analysis of pi-session 2026-11-14)

Measured in that session (238 s, one prompt): 55% waiting on approvals for read-only commands, 44% model generation,
0.6% tools; first call ingested 13.2k tokens (skills 73% of the system prompt); the stop gate fired with no edits;
the model misread `needsReview` and kept a stale board after `dave_check`.

- [~] **#18 Read-only commands in this folder run without asking.** `readOnlyCommands` (default `allow`) in `guard.jsonc`:
  a short allowlist of programs and git subcommands that only look, naming no real file outside the project or the skill
  folders, with no flag that writes or runs a program. Rules still win; secrets stay blocked. The three batches that cost
  132 s in the session now run silently (checked through the real guard). Hand test: checklist L1 to L3.
- [~] **#19 Stop gate: judge this run only.** Baseline taken at the start of each prompt; `.pi/guard.jsonc` is left out of the
  fingerprint (approvals rewrite it); nudge text asks for a one-line reply. Hand test: L4, L5.
- [~] **#20 A board the model reads correctly.**
  - [x] Plain-language summary in the prompt (evidence stale / failing / fresh, "not a code-review request", how long ago it was saved)
  - [x] `dave_check` result ends with the board's current state, so it is not stale within a run
  - [-] Rename `needsReview`: skipped; the summary line fixes the misreading without touching every doc and test
  - [-] Move the board from the system prompt to a `context` message (cache-friendly): deferred until it can be tested live with the local model
  - [ ] Hand test: L6, L7
- [~] **#21 Useful `dave_check` evidence.** Optional `"summary"` regex per check in `.pi/checks.json`; both shipped profiles use it. Hand test: L8.
- [~] **#22 Fewer skills in the prompt.**
  - [x] AWS skills (14, about a third of the prompt) moved to [skill-packs/aws/](../skill-packs/README.md), off by default; the README says how to turn them on
  - [ ] Sawyer's call, not done here: hide unused tools from user-level packages (web search/fetch tools, `egm_subagent`: ~6.3k characters of schema)
  - [ ] Hand test: L9, L10
- [ ] **#23 `AGENTS.md` wording (needs Sawyer's approval; not edited).** Proposed text is below.
- [x] **#24 Housekeeping.** `pi-session-*.html` exports are git-ignored. The three "Always allow" rules in `.pi/guard.jsonc` are now redundant; left for Sawyer to keep or drop.

Proposed `AGENTS.md` changes for #23, for Sawyer to approve:
1. Resume-first: replace "read `dave_task` status" with "the task board is already in your context at the start of every
   turn; call `dave_task` `status` only to refresh after something may have changed it".
2. Add: "When asked what to work on or what is next, load the `dave` skill first."
3. Add: "Search with `git grep` (it skips `node_modules`) instead of `grep -r`."

## Tier 4: structural

- [ ] **#13 OS-level isolation for workers** (Docker or Gondolin; see pi's `containerization.md`).
- [ ] **#14 Split `guard.ts`** (1,416 lines, against the "no god-files" rule).
- [ ] **#15 Recheck the old audit findings** in [app-design-output/recommendations.md](../app-design-output/recommendations.md)
  (A to I). The acceptance checklist section C gives a quick first read on A and B. Also pin `uvx mcp-server-fetch`.
- [ ] **#16 Headless read-only runs** (`pi --print` for scheduled reviews).
- [ ] **#17 Redmine draft-only tool** (preview of status update or time entry written to a file, no posting).
