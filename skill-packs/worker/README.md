# Worker pack: DAVE as a sub-agent on a small model

DAVE's `dave` skill makes him the one who hands work out. This pack is the other side: DAVE is the
worker, a stronger agent (the caller) sends him one task, and he runs on a small local model
(Qwen 27b, Nemotron and similar) with nobody at the keyboard.

Small models lose the goal, call a task done without checking, repeat a failing step, and report
files they never opened. The pack answers each of those with something mechanical:

| Weak spot | What the pack does |
|---|---|
| Loses the goal part-way | The goal and every DONE-WHEN line go on the task board, which DAVE shows the model on every turn |
| Says "done" without checking | The report has one line for each DONE-WHEN line, each needing a command and what it showed. `NOT-CHECKED` is an allowed answer |
| Repeats a failing step | Two tries, one other approach, then stop with `BLOCKED` |
| Makes up paths and names | Nothing goes in the report unless it came from tool output in this run |
| Asks a question nobody can answer | The brief says `assume` or `stop`; questions go in the report |
| Wanders into other fixes | One line under SIDE-NOTES, no fix |
| Long reply that is hard to grade | A fixed REPORT block, last thing in the reply |

It is one skill, `worker-task`, so it adds one entry to the prompt's skill list. The four task types
are playbook files inside it, and the model opens only the one the brief names.

```
worker/
  worker-task/
    SKILL.md              the six steps and the report format
    playbooks/find.md     answer a question about the code (read-only)
    playbooks/change.md   edit files until the checks pass
    playbooks/diagnose.md find the cause of a failure (no fix)
    playbooks/review.md   judge a change (read-only)
```

## For the caller: write the brief

The worker does what the brief makes checkable and little more, so the brief is where your effort
goes. Copy this and fill it in.

```
BRIEF
Load the worker-task skill and follow it.
ID: csv-empty-rows
TYPE: find | change | diagnose | review
GOAL: one sentence, with the outcome you want
CONTEXT: what the worker cannot find in the files (why this matters, what was tried, what to leave alone)
START-AT: the file, function or command to begin with
DONE-WHEN:
1. <command> exits 0
2. <path> contains <thing>
ALLOWED: paths the worker may change (TYPE change only)
IF-UNSURE: assume | stop
```

Keep `TYPE:` to one word when you send it.

- **One task for each brief.** If you would write "and then", send two briefs.
- **Each DONE-WHEN line is a command or a file to read.** "Works correctly" cannot be checked, and
  the worker is told to return `NEEDS-INFO` for it. Three to five lines is plenty.
- **Give START-AT whenever you know it.** Finding the right file is where a small model spends most
  of its context.
- **Split find from change.** A `find` brief first, then a `change` brief built from its report,
  beats one brief that asks for both.
- **Use `IF-UNSURE: stop`** when a wrong guess is expensive, and `assume` when you would rather get
  a result to correct.

## For the caller: run it

```sh
timeout 900 pi --print --mode json --approve \
  --skill /full/path/to/skill-packs/worker \
  --session-dir <dir> -- "$(cat brief.txt)" < /dev/null
```

- `< /dev/null` matters: without it pi waits on standard input.
- With nobody to answer, every guard "ask" is a block. Run the worker in a worktree or scratch clone
  where the guard already allows what the task needs.
- The board holds one task. If the folder has an active task the worker leaves it alone and works
  without the board, which loses the best anchor. A fresh worktree avoids that.
- `timeout` is the budget. The worker is not asked to count its own tool calls.
- To switch the pack on for interactive use instead, add `{ "skills": ["../skill-packs/worker"] }`
  to `.pi/settings.json` as described in [../README.md](../README.md).

## For the caller: grade the report

Find the last `REPORT` line in the output and read down from there.

| STATUS | What to do |
|---|---|
| `DONE` | Re-run the DONE-WHEN commands yourself and read `git diff`. The report is a claim, not proof |
| `PARTIAL` | Send a new brief for the NOT-DONE lines, with the report's findings as CONTEXT |
| `BLOCKED` | Read what was tried. Fix the brief or the environment; a retry with the same brief fails the same way |
| `NEEDS-INFO` | Answer QUESTIONS in a corrected brief |
| No REPORT block | The run was cut off or the model lost the format. Check `git status` for half-done edits before sending anything again |

The worker never commits and never calls `dave_task done`. Changes stay in the working tree for you
to review.
