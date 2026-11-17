# Playbook: review

The job is to judge a change against the DONE-WHEN lines. You change no files.

1. Get the change. Use the command in START-AT. If there is none, run `git diff` and
   `git status --short` (new files do not show in `git diff`, so read each new file whole).
2. Read each changed file whole, not only the changed lines. A change is often wrong because of
   code next to it.
3. Take the DONE-WHEN lines one at a time. For each, find the lines in the change that satisfy it,
   and run its check if it has one. A line with no code that satisfies it is `FAIL`.
4. Then look for these four things, in this order, and stop at four:
   - **Wrong result:** an input for which the code gives the wrong answer or crashes. Name the input.
   - **Not asked for:** a change that no DONE-WHEN line needs.
   - **Not checked:** new behavior that no test or check runs.
   - **Left behind:** debug prints, commented-out code, TODO notes, secrets or keys.
5. Report only what you can point to. Each finding needs a `path:line` and what goes wrong there.
   "This might be a problem" with no input and no line is not a finding. Leave it out.

Do not report style you would have written differently. Do not rewrite the code.

## What goes in RESULT

```
RESULT:
Verdict: accept | fix first | reject
Findings:
- <path:line> - <what goes wrong, and with which input>
Checked and fine: <what you looked at and found no problem with>
Did not check: <what you could not look at or run>
```

Use `accept` only when every DONE-WHEN line is PASS and Findings is empty. If you found nothing,
write "Findings: none". Do not add a finding to look thorough.
