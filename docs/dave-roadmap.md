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

Status of #1 to #3, 2026-11-14: **implemented, automated tests pass (87), not yet hand-tested in a live pi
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

## Tier 4: structural

- [ ] **#13 OS-level isolation for workers** (Docker or Gondolin; see pi's `containerization.md`).
- [ ] **#14 Split `guard.ts`** (1,416 lines, against the "no god-files" rule).
- [ ] **#15 Recheck the old audit findings** in [app-design-output/recommendations.md](../app-design-output/recommendations.md)
  (A to I). The acceptance checklist section C gives a quick first read on A and B. Also pin `uvx mcp-server-fetch`.
- [ ] **#16 Headless read-only runs** (`pi --print` for scheduled reviews).
- [ ] **#17 Redmine draft-only tool** (preview of status update or time entry written to a file, no posting).
