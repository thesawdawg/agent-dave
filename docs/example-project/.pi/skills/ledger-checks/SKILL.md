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
| Unit tests | `python3 -m unittest discover -s tests` | Standard library only; no install step |
| Run the CLI | `python3 -m pocket_ledger data/sample.csv` | Prints one line per category |

There is no linter or type checker configured. Do not install one without asking; if you want
type checking, ask Sawyer first and record the decision with `dave_task` (`decision`).

## Task flow

Use `dave_task` for any change bigger than a one-line fix. Records are data, not permission.

| Step | Call | What to put in `value` |
|---|---|---|
| Begin | `start` | One sentence: the goal and the observable result wanted |
| Before editing | `plan` | One step per call, each ending in how you will check it |
| Something is unclear | `question` | The exact question; then ask Sawyer, do not guess |
| Sawyer answers, or you choose between options | `decision` | The choice and the reason |
| You notice an unrelated problem | `queue` | One line; also add it to `.dave/intake.md` |
| After each check you run | `evidence` | The command, the exit status, and the one line of output that matters |
| Everything is checked, handoff written | `done` | (no value). Fails unless evidence was recorded after the last resume |

After a restart, `needsReview` is true until you record new `evidence`. Re-run the checks;
old evidence is not proof the files are still correct.

Things the board does that are easy to miss (see `dave-task-walkthrough.md`):

- `done` clears the plan, evidence, decisions and questions and keeps only the queue. Write the
  handoff note (`/handoff`) before you call it.
- Every refused call returns the same message, "Invalid transition: one active task; record fresh
  evidence before completion." Work out which rule you hit: no active task, a second `start`,
  an empty value, or `done` without fresh evidence.
- `question` entries are never removed. Record the answer with `decision` so the pair reads clearly.

## Definition of done here

1. A failing case existed before the fix (a test, or a CLI run that errored) and passes after.
2. `python3 -m unittest discover -s tests` passes. Record its output as `evidence`.
3. The CLI still runs on `data/sample.csv` if the change touches parsing or reporting.
4. Money stays `Decimal`.
5. You told Sawyer what you did not check. Sawyer signs off; `done` on the board is not sign-off.

## Do not

- Commit, push or install without approval.
- Add tests beyond the smallest set that covers the change.
- Edit `.pi/`, `AGENTS.md` or `data/` samples unless the task is about them.
