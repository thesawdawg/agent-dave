---
name: ledger-checks
description: How to verify and finish a change in the pocket-ledger project, and which dave_task call to make at each step. Use when fixing a bug, adding a feature, or reporting a task done in this repository.
---

# pocket-ledger checks

This is a project-level skill. It adds project facts to the general `coding-task` skill; it does
not replace it. Read `AGENTS.md` first.

## Commands

| What | Command | Notes |
|---|---|---|
| All checks | `dave_check` (or `/dave task check`) | Runs the `verify` list in `.pi/checks.json` and records the results as evidence |
| Unit tests | `python3 -m unittest discover -s tests` | Standard library only; no install step. Part of `dave_check` |
| Run the CLI | `python3 -m pocket_ledger data/sample.csv` | Prints one line per category. Part of `dave_check` |

There is no linter or type checker configured. Do not install one without asking; if you want
type checking, ask Sawyer first and record the decision with `dave_task` (`decision`).
You cannot change `.pi/checks.json`; changes to it need Sawyer to type `RUN`.

## Task flow

Use `dave_task` for any change bigger than a one-line fix. Records are data, not permission.

| Step | Call | What to put in `value` |
|---|---|---|
| Begin | `start` | One sentence: the goal and the observable result wanted |
| Before editing | `plan` | One step per call, each ending in how you will check it |
| Something is unclear | `question` | The exact question; then ask Sawyer, do not guess |
| Sawyer answers, or you choose between options | `decision` | The choice and the reason |
| You notice an unrelated problem | `queue` | One line; also add it to `.dave/intake.md` |
| Reproduce, and after every change | `dave_check` (a separate tool) | Nothing. It records the evidence itself |
| Everything is checked, handoff written | `done` | (no value) |

Use `dave_check`, not `dave_task evidence`, for anything the profile covers: it records the command, exit
status and a fingerprint of the files, and you cannot misreport it. Use `evidence` only for a check the
profile does not cover (for example a manual look at output), and say what you did.

`done` is refused until the evidence is fresh and passing:

- no evidence, or the session was resumed since the last evidence: run `dave_check`
- the last `dave_check` had a failure: fix it, run `dave_check`
- files changed after the last evidence (even a docstring): run `dave_check` again

Committing the same files does not make evidence stale. `/dave task done force` skips the last two gates, but only
Sawyer can type it; never ask for it to hide a failing check.

Things the board does that are easy to miss (see `dave-task-walkthrough.md`):

- `done` clears the plan, evidence, decisions and questions and keeps only the queue. Write the
  handoff note (`/handoff`) before you call it.
- `question` entries are never removed. Record the answer with `decision` so the pair reads clearly.
- After an edit, `.pi/checks.json` `afterEdit` checks run for you; a failure is appended to the edit's result.
  Fix it before moving on.
- If you stop with changed files and no fresh evidence, DAVE reminds you once and you get one more turn.

## Definition of done here

1. A failing case existed before the fix (a test, or a CLI run that errored) and passes after.
2. `dave_check` passes: both the unit tests and the CLI run on `data/sample.csv`.
3. No file changed after that run.
4. Money stays `Decimal`.
5. You told Sawyer what you did not check. Sawyer signs off; `done` on the board is not sign-off.

## Do not

- Commit, push or install without approval.
- Add tests beyond the smallest set that covers the change.
- Edit `.pi/`, `AGENTS.md` or `data/` samples unless the task is about them.
