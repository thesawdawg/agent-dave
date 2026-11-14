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
- [ ] Revisit the example after #1 and #2 land: the board will persist, and evidence will carry a diff hash.

## Tier 1: close gaps between `AGENTS.md` and the code

- [~] **#4 Hand acceptance pass.** Checklist: [acceptance-checklist.md](acceptance-checklist.md).
  Checklist written; waiting on Sawyer's results before anything is built on top.
- [ ] **#1 Persist the task board across sessions.** Mirror the board to a git-ignored
  `.dave/task.json`; load it when a new session has no `dave-board` entries.
  Gap: `dave.ts` restores only from the current session's entries, so a fresh session is empty.
  - [ ] Decide location and format (single file vs one per project)
  - [ ] Write on every change, load on `session_start`
  - [ ] Add `.dave/task.json` to `.gitignore`
  - [ ] Hand-test: start a task, quit pi, open a new session, `/dave status`
- [ ] **#2 Tie evidence to the actual diff.** Structured evidence (command, exit code,
  hash of `git diff HEAD` plus untracked files). `done` fails if the tree changed after the last check.
  Today `done` only needs one free-text string (`board.ts:44`).
  - [ ] Decide the evidence record shape
  - [ ] `evidence` captures the diff hash; `done` compares against the current tree
  - [ ] Keep `/dave evidence TEXT` working as a note, flagged "not tied to a diff"
  - [ ] Hand-test: record evidence, edit a file, try `done`
- [ ] **#3 Hooks using unused pi events** (`tool_result`, `agent_end`).
  - [ ] Check after edit: run the project's cheap lint/typecheck after `write`/`edit` and feed the result back
  - [ ] Stop gate: task active, files changed, no fresh evidence at `agent_end` means nudge the model
  - [ ] Needs a project check profile first (candidate C1 in [master-dave-candidates.md](master-dave-candidates.md))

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

## Tier 4: structural

- [ ] **#13 OS-level isolation for workers** (Docker or Gondolin; see pi's `containerization.md`).
- [ ] **#14 Split `guard.ts`** (1,416 lines, against the "no god-files" rule).
- [ ] **#15 Recheck the old audit findings** in [app-design-output/recommendations.md](../app-design-output/recommendations.md)
  (A to I). The acceptance checklist section C gives a quick first read on A and B. Also pin `uvx mcp-server-fetch`.
- [ ] **#16 Headless read-only runs** (`pi --print` for scheduled reviews).
- [ ] **#17 Redmine draft-only tool** (preview of status update or time entry written to a file, no posting).
