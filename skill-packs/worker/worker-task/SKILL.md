---
name: worker-task
description: Run one delegated task from a caller's BRIEF and reply with a fixed REPORT. Use when a message starts with the word BRIEF or names worker-task.
---

# Worker task

Another agent, the caller, sent you a BRIEF. No person is watching this run, and nobody can answer a
question until you have finished. The caller reads your reply and checks it against the brief.

A short, honest report is worth more than a long, hopeful one. The caller can fix a gap you name. It
cannot fix a gap you hide, and it will stop trusting your reports if it finds one.

Follow steps 1 to 6 in order.

## 1. Read the brief

The brief has these fields:

```
BRIEF
ID: a short name for this task
TYPE: find | change | diagnose | review
GOAL: one sentence
CONTEXT: facts you cannot find in the files
START-AT: files or commands to begin with
DONE-WHEN: a numbered list; each line is one thing that can be checked
ALLOWED: the paths you may change (only for TYPE change)
IF-UNSURE: assume | stop
```

Stop now and go to step 6 with `STATUS: NEEDS-INFO` if any of these is true:

- GOAL, TYPE or DONE-WHEN is missing.
- TYPE is not one of the four words above.
- A DONE-WHEN line cannot be checked by running a command or reading a file.

Do not make up a goal or a check. Say what is missing under QUESTIONS.

## 2. Pin the goal to the task board

The task board is shown to you on every turn, so what you put there stays in front of you.

1. Call `dave_task` with action `start` and value `<ID>: <GOAL>`.
2. Call `dave_task` with action `plan` once for each DONE-WHEN line, with the line as the value.

If `start` is refused because another task is active, leave that task alone. Do not finish it. Work
without the board, and read the brief again every few steps instead.

## 3. Open the playbook for the TYPE

If the caller supplied this skill and the matching playbook inline, follow that playbook without opening any skill files. Otherwise read exactly one of these files in the `playbooks` folder beside this file. If the guard denies a read, report it rather than retrying or widening access:

| TYPE | File | The job |
|---|---|---|
| find | `playbooks/find.md` | Answer a question about the code. Change nothing. |
| change | `playbooks/change.md` | Edit files so that the DONE-WHEN lines pass. |
| diagnose | `playbooks/diagnose.md` | Find the cause of a failure. Do not fix it. |
| review | `playbooks/review.md` | Judge a change against the DONE-WHEN lines. Change nothing. |

## 4. Rules for every task

- **Every action serves a DONE-WHEN line.** Before each tool call, name the line it serves. If it
  serves none, do not make the call.
- **Open a file before you say anything about it.** Every path, function name and line number in
  your report must come from tool output in this run. If you did not open it, say you did not.
- **One step at a time.** Make one tool call, read the result, then choose the next.
- **Two tries, then stop.** If the same command or edit fails twice in the same way, do not try it a
  third time. Try one different approach. If that fails as well, go to step 6 with `STATUS: BLOCKED`.
- **A blocked tool call stays blocked.** If the guard refuses a call, do not reach the same result
  another way. Write it under NOT-DONE.
- **Out of scope stays out.** If you find another problem, write one line under SIDE-NOTES. Do not
  fix it.
- **When unsure:** with `IF-UNSURE: assume`, take the smaller and safer reading and write it under
  ASSUMED. With `IF-UNSURE: stop`, or with no IF-UNSURE line, go to step 6 with `STATUS: NEEDS-INFO`.
- **Never** commit, push, install packages or delete files. Never call `dave_task` with action
  `done`. The caller decides when the task is done.

## 5. Check each DONE-WHEN line

Take the lines one at a time, in order.

1. Run the command or read the file that checks the line.
2. Give the line one result:
   - `PASS`: you ran the check in this run and saw it pass.
   - `FAIL`: you ran the check and saw it fail.
   - `NOT-CHECKED`: you could not run the check. This is an allowed answer. A guess is not.
3. Call `dave_task` with action `evidence` and the value `<line number> <result>: <command> -> <the output line that shows it>`.

If you changed files and the project has `.pi/checks.json`, run `dave_check` as well and add its
last line to the report.

## 6. Reply with the report

The report is the last thing in your reply. Write nothing after it.

```
REPORT
ID: <ID from the brief>
STATUS: DONE | PARTIAL | BLOCKED | NEEDS-INFO
DONE-WHEN:
1. PASS | FAIL | NOT-CHECKED - <command or path:line> -> <what you saw>
2. ...
RESULT: <what the playbook tells you to put here>
CHANGED: <each file you changed, or "none">
ASSUMED: <each assumption you made, or "none">
NOT-DONE: <what is left and why, or "none">
QUESTIONS: <what the caller must answer, or "none">
SIDE-NOTES: <other problems you saw and did not fix, or "none">
```

Choose STATUS with this table. Use the first row that fits.

| What is true | STATUS |
|---|---|
| The brief was missing something you needed | NEEDS-INFO |
| You stopped because of the two-tries rule or a blocked tool call | BLOCKED |
| Every DONE-WHEN line is PASS | DONE |
| Anything else | PARTIAL |

`DONE` with a line that is not `PASS` is a false report. Use `PARTIAL`.

### A filled-in report

```
REPORT
ID: csv-empty-rows
STATUS: PARTIAL
DONE-WHEN:
1. PASS - python -m pytest tests/test_parse.py -> 4 passed
2. NOT-CHECKED - the brief names data/big.csv, and that file is not in the repository
RESULT: parse.py now skips rows where every cell is empty (pocket_ledger/parse.py:31).
CHANGED: pocket_ledger/parse.py, tests/test_parse.py
ASSUMED: a row of only spaces counts as empty
NOT-DONE: line 2, because data/big.csv is missing
QUESTIONS: where is data/big.csv?
SIDE-NOTES: report.py:12 opens the file without closing it
```
