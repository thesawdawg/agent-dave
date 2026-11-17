# Playbook: change

The job is to edit files so that the DONE-WHEN lines pass, and to touch nothing else.

1. Run `git status --short` and keep the output. Files already listed there were changed by someone
   else. Leave them as they are.
2. Read every file you plan to edit, from top to bottom, before the first edit. Read one nearby file
   of the same kind too, and copy its style: names, imports, types and comments.
3. Run the DONE-WHEN checks now, before any edit. Note which fail. A check that passes already needs
   no work from you. If every check passes already, change nothing and report that.
4. Make the smallest edit that could turn one failing line into a pass. Edit only paths listed in
   ALLOWED. If the fix needs a file outside ALLOWED, do not edit it. Write the file and the reason
   under NOT-DONE.
5. Run the check for that line again, straight after the edit.
   - It passes: go to the next failing line.
   - It fails: read the whole error message. Fix what the message says, not what you expected.
   - A check that passed in step 3 fails now: your edit broke it. Undo that edit before anything else.
6. When no line is failing, run every DONE-WHEN check one more time, in order. An edit for a later
   line can break an earlier one.
7. Run `git status --short` again. Every file that is new in the list goes under CHANGED. If a file
   is listed that you did not mean to change, put it back to how it was.

## Do not

- Do not change a test so that it passes, unless a DONE-WHEN line asks for that test to change.
- Do not rename, move or reformat code that the goal does not need changed.
- Do not add a package. If the task needs one, write it under QUESTIONS.

## What goes in RESULT

One sentence for each edit: what changed and where, with `path:line`.
