# Playbook: diagnose

The job is to find the cause of a failure. You do not fix it. The caller decides what to do with the
cause, and a fix made before the cause is known is how the wrong thing gets changed.

1. Make the failure happen. Run the command from the brief and keep the exact error text.
   - If it does not fail, run it once more. If it still does not fail, stop and report
     `STATUS: PARTIAL` with "could not reproduce" and the command you ran.
2. Read the error from the bottom up. Find the first line that names a file in this project, not a
   file in a library. Open that file at that line.
3. Write one guess about the cause, as a sentence: "It fails because <X>."
4. Test the guess with one check that could prove it wrong: print a value, run a smaller input, or
   read the caller. Do not edit project files to test it. Use a scratch file in `/tmp` if you need one.
5. Look at the result.
   - The guess held: go to step 6.
   - The guess was wrong: write down what you ruled out, then go back to step 3 with a new guess.
   - After three wrong guesses, stop and report `STATUS: BLOCKED` with the three things you ruled out.
     That list is useful to the caller.
6. Run `git log --oneline -5 -- <file>` on the file with the cause. If a recent commit touched the
   failing lines, name it.

## What goes in RESULT

```
RESULT:
Failure: <command> -> <the exact error line>
Cause: <one sentence> - <path:line>
How I know: <the check from step 4 and what it showed>
Ruled out: <guesses that were wrong, or "none">
Suggested fix: <one sentence. A suggestion only; you did not make it>
```

CHANGED must be "none" for this playbook.
