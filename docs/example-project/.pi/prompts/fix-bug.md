---
description: Fix a bug the DAVE way (reproduce, minimal test, fix, evidence)
argument-hint: "<what is wrong>"
---
Fix this bug: $ARGUMENTS

Follow the `ledger-checks` skill. In order:
1. `dave_task` `start` with the goal. Ask me one question if the expected behavior is unclear.
2. Reproduce it first with `dave_check`, which records the failing result as evidence.
3. `plan` the smallest fix. Write one minimal test that fails before the fix.
4. Make the fix. Preserve unrelated changes.
5. Run `dave_check` again. Do not describe the result yourself; it is recorded for you.
6. Queue anything unrelated you noticed; do not fix it now.
7. Tell me what you changed and what you did not check. Do not call `done` until I say so.
