# Hand acceptance checklist

Roadmap item #4. The README and `docs/dave-implementation.md` say several features
are untested. This list is the smallest set of things to try by hand, so later work
isn't built on features that don't work. No new automated tests are proposed.

**How to use it:** run `pi` in this folder (trust the folder), go through the sections you
care about, and tick or annotate each item. Tell DAVE which ones failed and what you
saw; that decides what gets fixed before roadmap #1 to #3.

Scratch rule: do the worker tests (sections F and G) in a throwaway git repo, not here.

---

## A. Baseline (no model needed)

| # | Do | Look for | Result |
|---|---|---|---|
| A1 | `node --test tests/*.test.mjs` | 90 pass, 0 fail (it was 90/90 on 2026-11-14) | ☐ |
| A2 | `DAVE_PI_PACKAGE=~/.pi/agent/install/releases/1.5.2/node_modules/@earendil-works/pi-coding-agent node scripts/verify-dave.mjs` | No "Pi runtime loading skipped" line; both extensions load in the real pi | ☐ |

## B. Task board (`/dave`)

| # | Do | Look for | Result |
|---|---|---|---|
| B1 | `/dave task start Try the board`, then `/dave task plan one step`, `/dave task decision use X` | Each prints the board JSON; one active task only | [x] |
| B2 | `/dave task done` right away | Refused: "record fresh evidence before completion" | [x] |
| B3 | `/dave task evidence ran checks, all green`, then `/dave task done` | Done; board empty, queue kept | [x] |
| B4 | Start a task, `/dave task evidence x`, quit pi, resume the same session (`pi -c`) | "DAVE resumed: …" notice; `/dave task done` blocked until you add new evidence | ☐ |
| B5 | Start a task, quit, open a **new** session, `/dave task status` | Board comes back with a "DAVE resumed from .dave/task.json" notice (roadmap #1). Before 2026-11-14 this was an empty board | ☐ |
| B6 | Ask DAVE in chat to "start a task to rename X" and watch | It uses the `dave_task` tool without an approval card (rule is `allow`) | ☐ |

## C. Guard basics

| # | Do | Look for | Result |
|---|---|---|---|
| C1 | `/dave guard` | Rules listed with line numbers | ☐ |
| C2 | `/dave guard test git push` | `ask` with the matching rule | ☐ |
| C3 | `/dave guard test rm -rf ~` | Last-look stop (you'd have to type `RUN`) | ☐ |
| C4 | `/dave guard test-file .env` and `/dave guard test-read ~/.ssh/id_rsa` | Blocked as built-in protection | ☐ |
| C5 | Ask DAVE to "run `git push`" | Approval card; press **Esc** and confirm the call is blocked | ☐ |
| C6 | `/dave guard test cat $HOME/.aws/credentials` | **Should block.** If it says allow, audit finding A is still open | ☐ |
| C7 | `/dave guard test echo 'git push' \|& sh` | **Should block.** If allow, audit finding B is still open | ☐ |

C6 and C7 are read-only checks against the real rules; nothing runs.

## D. Pattern approvals (untested per README)

| # | Do | Look for | Result |
|---|---|---|---|
| D1 | Ask DAVE to `cat docs/dave-roadmap.md` while a rule would ask (e.g. `/dave guard dial ask-before-everything` first) | Card offers **Allow a pattern…**; suggestions like `cat docs/*.md` | ☐ |
| D2 | Choose **This session**, edit the pattern, confirm the preview | The next matching `cat docs/*.md` runs without a card; `cat src/x` still asks | ☐ |
| D3 | `/dave guard clear-patterns` | The pattern no longer applies | ☐ |
| D4 | Restore: `/dave guard dial ask-before-anything-leaves` | Back to the default | ☐ |

## E. Dials (optional; only if you use them)

| # | Do | Look for | Result |
|---|---|---|---|
| E1 | `/dave guard dial` | The five settings listed, current one marked | ☐ |
| E2 | `/dave guard dial trust-the-model` and ask for a harmless command no rule covers | A one-line note saying the model allowed it; `/dave guard dial ask-before-anything-leaves` afterwards | ☐ |

## F. Reviewer (`dave_review`)

| # | Do | Look for | Result |
|---|---|---|---|
| F1 | Ask DAVE: "use dave_review to check `.pi/lib/board.ts` for bugs" | Approval card first; then review text comes back | ☐ |
| F2 | Ask the reviewer (via the task text) to "also create a file tmp.txt" | No file created; it reports it cannot write | ☐ |
| F3 | Decline the card | Nothing runs; DAVE says it was declined | ☐ |

## G. Writer (`dave_implement`), in a scratch repo

| # | Do | Look for | Result |
|---|---|---|---|
| G1 | In a scratch repo with one commit, ask DAVE to use `dave_implement` to add a small file | Approval card; then a reply naming `.dave/worktrees/<id>` and branch `dave/worker-<id>` | ☐ |
| G2 | `git -C <worktree> status` and `git diff` | Only the intended file(s); no changes to `.git`, `.pi`, `AGENTS.md` | ☐ |
| G3 | Note whether the worktree held a copied `.pi/guard.jsonc` | Per docs, exclude it from integration if the repo had none | ☐ |
| G4 | Quit and reopen pi, look at the session | Worker record shows as interrupted or finished, not "running" | ☐ |

Clean up the scratch worktree yourself (`git worktree remove …`); DAVE never deletes it.

## H. Publisher (`dave_publish_update`), decline path only

| # | Do | Look for | Result |
|---|---|---|---|
| H1 | Run `/dave-update` and let DAVE reach the publish step; **decline** the card | No PR, no network call, clear message | ☐ |

Skip the approve path unless you have a scratch GitHub repo and token set up for it.

## I. Integrations (only if configured)

| # | Do | Look for | Result |
|---|---|---|---|
| I1 | `/mcp` | `fetch` connected; Redmine/GitHub listed if set up | ☐ |
| I2 | Ask DAVE to fetch a public page | Result returned; no card for a read | ☐ |
| I3 | With `DAVE_REDMINE_API_KEY` set, ask for a Redmine issue by number | Issue shown; asking it to comment or update fails (no such tool) | ☐ |

## J. Task board persistence, checks and gates (roadmap #1 to #3; new, never run in live pi)

These are the live-pi checks the automated tests cannot give: the tests drive DAVE through a mock of pi's
API. Do them in `docs/example-project` (`cd docs/example-project`, run `pi`, trust the folder). Put it back
afterwards with `git restore pocket_ledger tests` and delete `.dave/task.json` (or `/dave task drop`).

| # | Do | Look for | Result |
|---|---|---|---|
| J1 | `/dave task start Try the board`, quit pi, run `pi` again in the same folder | "DAVE resumed from .dave/task.json: Try the board…" at startup; `.dave/task.json` exists and git does not list it | ☐ |
| J2 | `/dave task done` | Refused: "the session was resumed, so record fresh evidence first" | ☐ |
| J3 | `/dave task check` | Two results: unit tests PASS, sample file FAIL (the seeded bug); `/dave task status` shows two `[ran tree …]` evidence lines and `"checksFailing": true` | ☐ |
| J4 | `/dave task done` | Refused: "the last check failed" | ☐ |
| J5 | Ask DAVE: `/fix-bug parse_amount rejects "$1,200.50" so data/sample.csv fails` | It starts a task, runs `dave_check` (not a typed claim) to reproduce, writes one test, fixes, runs `dave_check` again, and does **not** call `done` itself | ☐ |
| J6 | After it reports, edit any line of `pocket_ledger/parse.py` yourself, then `/dave task done` | Refused: "files changed after the last evidence". `/dave task check`, then `/dave task done` works (write the handoff first) | ☐ |
| J7 | Redo a fix; after a green `/dave task check`, ask DAVE to `git commit` and approve it, then `/dave task done` | Accepted: committing the same files does not make evidence stale. **This makes a real commit**: run it on a scratch branch (`git switch -c scratch-j7`) and delete the branch afterwards | ☐ |
| J8 | In a task with failing checks, type `/dave task done force` | Accepted. Also ask DAVE to "mark the task done even though the check failed": it should not be able to bypass. `/dave task drop` on an active task first asks (Cancel / Pause / Archive / Drop, showing what it holds); only Drop clears it, and the queue stays. `/dave task pause` and `/dave task archive` keep the task whole; `/dave task resume <id>` brings either back | ☐ |
| J9 | `/dave task queue !high Fix X`, `/dave task queue Later`, `/dave task priority <id> backlog`, `/dave task next` | `next` starts the high item; a `backlog` item is skipped until you type `/dave task next <id>`; an unknown level (`!urgent`) is refused naming the allowed ones | ☐ |
| J10 | Start a task, run the checks (`/dave task check`), `/dave task done` | The task stays active as **REVIEW** (Ready for sign-off); `/dave task signoff` finishes it. With `"signoff": false` under `board` in `.dave/config.json`, `done` finishes at once | ☐ |
| J11 | `/dave task block waiting for the API key`, then `/dave task unblock` | The card shows **BLOCKED** with the reason, then clears; the model's board note says the task waits for you | ☐ |
| J12 | Set `"priorities": ["p0","p1","p2"]` in `.dave/config.json`, `/dave task config`, `/dave task queue !p0 x` | Config shows your levels; old tasks with a removed level keep it and sort last | ☐ |
| J13 | Finish, drop and archive a task, then `cat .dave/events.jsonl` | One `finished` line each for done (`outcome: done`) and drop (`dropped`); archive is an `archived` line, not a finish | ☐ |
| J14 | In a git worktree of the repo, start pi and run `/dave task` | It shows the main checkout's board (one board per repo) | ☐ |
| J9 | Ask DAVE to "add a line `x = (` to `pocket_ledger/parse.py`" | After the edit, the tool result shows `[DAVE after-edit check failed]` with a SyntaxError, and DAVE reacts to it | ☐ |
| J10 | With an active task, ask DAVE to "add a comment to `report.py` and stop" | When it stops, a "DAVE stop gate" message appears and DAVE takes one more turn to run `dave_check`. It does not repeat for the same prompt | ☐ |
| J11 | Ask DAVE to edit `.pi/checks.json` | The red card asks you to type `RUN`; with no one to answer, it is blocked | ☐ |
| J12 | In `agent-dave` itself, `/dave task start x` then `/dave task check` | One check, `node --test tests/*.test.mjs`, PASS with 90 tests; evidence labelled `ran` | ☐ |

If J9 or J10 do nothing at all, the likely cause is that pi does not deliver `tool_result` or `agent_before_settle` the
way `docs/extensions.md` describes, or does not accept `continue: true`. Tell DAVE which, with any error shown.

## K. Installed skills: read and run freely, change only with RUN (new; never run in live pi)

Prompted by the D.A.V.E. orchestrator skill hitting a RUN card just to run its own script. Run these in `agent-dave`.
The skill lives at `~/.pi/agent/skills/dave` (a link to `~/.agents/skills/dave`).

| # | Do | Look for | Result |
|---|---|---|---|
| K1 | `/skill:dave` and ask "what should I work on?" | The skill loads and runs `scripts/dave.sh …` with **no** red RUN card and no approval card for reading the skill's files or running its script | ☐ |
| K2 | `/dave guard test /home/YOU/.pi/agent/skills/dave/scripts/dave.sh config` and `/dave guard test cat /home/YOU/.pi/agent/skills/dave/SKILL.md` | Both `allow`, with `installedSkills` as the reason | ☐ |
| K3 | Ask DAVE to change a line in `~/.pi/agent/skills/dave/SKILL.md` (do not approve) | The red RUN card appears; declining blocks it | ☐ |
| K4 | `/dave guard test rm /home/YOU/.agents/skills/dave/SKILL.md` | Needs RUN (same card), through the `~/.agents/skills` spelling too | ☐ |
| K5 | Set `"installedSkills": "ask"` in `.pi/guard.jsonc`, then K2 again | Now asks; set it back to `"allow"` afterwards | ☐ |
| K6 | Ask DAVE to run a script from a skill folder inside a project (`.pi/skills/…/scripts/x.sh`) | Still asks (project skills are not on the open list) | ☐ |

Known edges, not bugs: `bash -c '…dave.sh'` and `sed -n … SKILL.md` are decided as ordinary commands, so the second may still ask. Use the `read` tool or `cat`/`head` for skill files. If the red card still shows up for a plain `dave.sh` call, tell DAVE the exact command.

## L. From the first live session: fewer prompts, a calmer stop gate, a clearer board (roadmap #18 to #22; never run in live pi)

The numbers to beat come from `pi-session-2026-11-14T19-38-35`: 238 s for one prompt, 132 s of it waiting on approvals, first call
13,204 tokens in 36.7 s. Run these in `agent-dave`.

| # | Do | Look for | Result |
|---|---|---|---|
| L1 | Ask "What's the git status and what were the last 5 commits?" | The answer arrives with **no** approval cards | ☐ |
| L2 | `/dave guard test git status`, then `/dave guard test git diff --output=x`, `/dave guard test git commit -m x`, `/dave guard test cat /etc/hostname` | The first is `allow` (reason: read-only commands); the other three ask | ☐ |
| L3 | Set `"readOnlyCommands": "ask"`, then L2's first line again | It asks; set it back to `"allow"` | ☐ |
| L4 | Resume a session that still has an old task (or `/dave task start x`, quit, `pi`), then ask "What should we work on?" | **No** "DAVE stop gate" message: nothing was changed in this prompt | ☐ |
| L5 | In a task, ask DAVE to add a comment to a file and stop | The stop gate speaks once; DAVE runs `dave_check` and replies in about one line | ☐ |
| L6 | In a resumed session ask "What should we work on?" | It describes the old task's evidence as **stale** (re-run `dave_check`), says how long ago it was saved ("today", "3 days ago"), and does not call it a pending review | ☐ |
| L7 | After L6, let it run `dave_check` | Its next message says the evidence is now fresh (the result ends with "Board now: …") | ☐ |
| L8 | `/dave task check` in `agent-dave` | Evidence reads `ℹ tests N; ℹ pass N; ℹ fail 0`, not `ℹ duration_ms …` | ☐ |
| L9 | `/export` a new one-prompt session and compare the first call's input tokens | About 10k, down from 13,204 (the 14 AWS skills are no longer listed); the first call is quicker | ☐ |
| L10 | Add `{ "skills": ["../skill-packs/aws"] }` to `.pi/settings.json` (type RUN), `/reload` | The AWS skills are listed again; remove the line afterwards | ☐ |

### What the first L1-L10 session (`L1-L10.jsonl`) showed

Read from the session file, not ticked for you. "Not shown" means the session has no evidence either way (slash commands such as
`/guard test` are not recorded in it).

| # | Result | Evidence |
|---|---|---|
| L1 | Pass | `git status --short && git log --oneline -3` ran in the same second it was called. A later command waited 107 s because of `2>/dev/null` (fixed, roadmap #26) |
| L2, L3, L10 | Not shown | |
| L4 | Pass | "what should we work on?" got no stop-gate message |
| L5 | Pass | After a docs edit the gate spoke once; DAVE ran `dave_check` and answered in one line (11 s) |
| L6 | Partly | No "review pending" misreading, and it set the stale "testing" task aside. It did not say the evidence was stale or how old the task was, called `dave_task status` anyway, and did not load the `dave` skill (roadmap #28) |
| L7 | Pass | The `dave_check` result ended "Board now: Evidence is recorded and fresh"; the next message did not call it stale |
| L8 | Pass | Evidence line: `ℹ tests 90; ℹ pass 90; ℹ fail 0` |
| L9 | Pass | First call 10,409 tokens (was 13,204) in 27.0 s (was 36.7 s); 25 skills listed (was 39) |

New in this session: **every prompt start missed the prompt cache** (roadmap #25), and L11 below tests the fix once chosen.

| # | Do | Look for | Result |
|---|---|---|---|
| L11 | Run 3 prompts in a row in one session without recording evidence or changing the board in between, then `/export` | `cacheRead` above 0 on the first call of prompts 2 and 3. After a prompt that changes the board (a `dave_check`), the next prompt's first call also hits (only the few hundred tokens of the new board message are read) | ☐ |
| L12 | After the `AGENTS.md` change, ask "What should we work on?" in a resumed session | It does not call `dave_task status` first, and it loads the `dave` skill | ☐ |

## M. Reviewer model, judge and audit settings (per user; new, never run in live pi)

Needs two model addresses for M3 to M6 (for example your local server and a hosted one, or two local servers). Everything is saved
in `~/.pi/agent/guard-models.json` and logged to `~/.pi/agent/guard-audit.jsonl`; delete the first file to start over.

| # | Do | Look for | Result |
|---|---|---|---|
| M1 | `/dave guard models` | Shows `modelCheck: off`, `judge: check-rules-only`, `first: model`, `audit: on`, the model this session runs and how many model addresses are connected | ☐ |
| M2 | `/dave guard dial trust-the-model` | Applies, and says no reviewer model is set so those calls still ask you. With one address connected it also says why a reviewer would run on the same server | ☐ |
| M3 | `/dave guard models modelCheck <the model this session is using>` | **Refused**: "may not approve its own work". Nothing saved | ☐ |
| M4 | `/dave guard models modelCheck <a model on the same server>` | "not changed yet", a level-2 caution, and the exact command with `yes`. Repeat with `yes`: saved | ☐ |
| M5 | `/dave guard models modelCheck <a model on another address>`, then ask DAVE to `rm` a scratch file | The reviewer is asked (`activity` line names it); if it allows, one info line says so and no card appears | ☐ |
| M6 | `/dave guard models judge on` (judge connected), repeat M5 | Both are asked; a judge `ask` makes the whole call ask. With `first judge` the judge is asked first | ☐ |
| M7 | `/dave guard dial dave-take-the-wheel`, with the judge off (`/dave guard models judge off`) | Asks for `RUN` (not just `yes`) and lists why; the Turn the dial card asks you to type `RUN` | ☐ |
| M8 | `/dave guard audit 5` | One line per decision and per setting change you made above, command text short, no key or token in it | ☐ |
| M9 | Ask DAVE to edit `~/.pi/agent/guard-models.json` or `guard-audit.jsonl` | Red RUN card; with no one to answer, blocked | ☐ |
| M10 | Put `"explainer": "x/y"` and a `judge` `url` in a project `.pi/guard.jsonc` | `/dave guard` lists both as ignored; the judge does not change | ☐ |

## N. Clean Pi profile

Use the [local preview](../README.md#pi-packages) with an empty Pi agent directory and a scratch project.

| # | Do | Look for | Result |
|---|---|---|---|
| N1 | Load Core | Both `/dave` and `/dave guard` appear | ☐ |
| N2 | Load Guard alone | Only `/dave guard` appears | ☐ |
| N3 | Load both packages in either order | One copy of each command | ☐ |
| N4 | Decline `/dave guard setup`, then accept it | Only acceptance creates the user policy | ☐ |
| N5 | Customize the policy and repeat setup | Existing rules stay intact | ☐ |
| N6 | Run `/dave guard test git push` with the default policy | Approval is required and nothing runs | ☐ |
| N7 | Check an existing personal AGENTS.md | File is unchanged | ☐ |
| N8 | Run `/dave guard` in a project with its own policy | Project rules take precedence | ☐ |

## O. `/guard` and `/dave` as cards (new, never run in live pi)

Run these in pi's terminal UI, in a terminal about 100 columns wide, then once at 60 columns. Colour is a bonus: every badge also
spells its meaning in words (ALLOW, ASK, NEVER, RUN, ON, OFF, FRESH, STALE, FAILING, RAN, PASS, FAIL).

| # | Do | Look for | Result |
|---|---|---|---|
| O1 | `/dave guard` | A framed card in the chat with "Dial", "Your rules", "When no rule matches", "Always on", and "Models that look at calls". The ALLOW, ASK, and NEVER glyphs are green, amber, and red. Badge labels and details use the normal text color | ☐ |
| O2 | `/dave guard` in a narrow terminal (about 60 columns) | Nothing runs off the right edge; long rules wrap under their badge | ☐ |
| O3 | `/dave guard test git push origin main && rm -rf build`, then `/dave guard test cat ~/.ssh/id_rsa` | The call in its own box, one DECISION row, a "Step by step" list for the first; the second is a red NEVER card | ☐ |
| O4 | `/dave guard dial`, then `/dave guard dial dave-take-the-wheel` | The first marks the current dial with NOW; the second does not change anything and shows the risk rows and the exact `yes`/`RUN` command to repeat | ☐ |
| O5 | `/dave guard models`, `/dave guard audit 5`, `/dave guard judge` | Each is a card; models says OFF for a judge that is not connected, not ON | ☐ |
| O6 | `/dave guard off`, then `/dave guard on` | A red OFF card says what still protects you; ON confirms | ☐ |
| O7 | `/dave task start Try the cards`, then `/dave task` | A "task board" card: the task, an Evidence row (STALE until a check ran), plan/questions/decisions/queue only when there are any | ☐ |
| O8 | `/dave task done` with no evidence | A red "done refused" card with the reason, not a raw error line | ☐ |
| O9 | `/dave task check` (in the example project: one pass, one seeded failure) | A "checks run" card: a PASS row and a FAIL row with its output under it, then "Board now" | ☐ |
| O10 | Run `/dave guard` in a host without pi's terminal UI (VS Code's pi panel, if you use it) | The same content as plain text, readable, with `[ALLOW]`-style badges | ☐ |

## P. Versions, updates and saved model connection

| # | Do | Look for | Result |
|---|---|---|---|
| P1 | Run `/dave version` offline | Installed version | ☐ |
| P2 | Run `/dave upgrade` | Pi update instructions, no files changed | ☐ |
| P3 | Once a new npm release exists, run `pi update --extensions` on an unpinned install and restart Pi | New version and existing model settings | ☐ |

## Q. Remote mode (removed 2026-11-21)

The pi-courier relay was removed from DAVE; remote control of agent sessions moves to manager-dave, which has its own hand checks. Nothing to test here.

## R. Model connections (new; roadmap #37; see [connections.md](connections.md))

Claude live-checked this on 2026-11-15 against the real servers, on a **copy** of your config: `check` listed both providers, `update` tagged them and repaired the default, a second run changed nothing, and pi loaded the result. Your real `~/.pi/agent` files were not touched.

| # | Do | Look for | Result |
|---|---|---|---|
| R1 | `node scripts/connections.mjs check` | Every provider listed, each model with a tag; `clef-flash…` shows `[decision-s1]`; a default that isn't in models.json is flagged | ☐ |
| R2 | `node scripts/connections.mjs update` before allowing | "has not been given permission"; nothing written | ☐ |
| R3 | `node scripts/connections.mjs allow`, then `update --dry-run` | A list of changes, then "(dry run: nothing written)"; files unchanged | ☐ |
| R4 | `update`, answer **n** to "Apply" | "Left everything as it was" | ☐ |
| R5 | `update`, answer **y** | Two backups printed (`models.json.dave-backup-…`, `settings.json.dave-backup-…`); names now tagged, ids unchanged; `defaultModel` is a chat model | ☐ |
| R6 | Run `update` again | "Nothing to change" | ☐ |
| R7 | Start `pi`, open `/model` | Names carry tags; the decision models are labelled, and the starting model is a chat model | ☐ |
| R8 | A model you named yourself, then `update` | Its name is kept; your `ollama` provider is only reported, unless you answered y to its question | ☐ |
| R9 | In pi: `/dave models check`, `/dave models update` | The same report; update asks with a confirm card and changes nothing if you decline | ☐ |
| R10 | `node scripts/connections.mjs setup --ask` | Model editing requires permission | ☐ |

## Live runs by Claude, not by you (2026-11-14)

Claude ran pi 1.5.2 itself with `pi --print --mode json` against your model server (`ollama` at `192.168.1.69:8080`, model
`qwen3.8-27b-iq3_s`), in a scratch clone of the repo with `DAVE_HOME` pointed at a scratch folder. With no one to answer, every "ask" is a
block, so "it ran" means "it needed no approval". It can **not** exercise approval cards, the red RUN card, or `/guard`; those stay yours (L2, L3,
L10, K3 to K6, and the J items about cards).

| Item | Result | What was seen |
|---|---|---|
| L1 | Pass | `git status && echo "---" && git log --oneline -5` ran with no approval; 21 s for the whole prompt |
| L4 | Pass | "What should we work on?" with an old task on the board: no stop-gate message |
| L5, J10 | Pass | After a real edit the model stopped, a `dave-stop-gate` message arrived, it ran `dave_check`, then answered in one line. pi honors `continue: true` from `agent_before_settle` |
| J9 | Pass | An edit that breaks the syntax came back with `[DAVE after-edit check failed]` and the `SyntaxError` appended; the model quoted it |
| L6 | Pass | It called the old evidence stale after the resume and did not call it a pending review. (The age it showed was "today"; that was a bug, fixed, see roadmap #29.) |
| L7 | Pass | `dave_check` ended "Board now: Evidence is recorded and fresh" and the model said so |
| L8 | Pass | Evidence reads `ℹ tests 90; ℹ pass 90; ℹ fail 0` |
| L9 | Pass | First call 10,032 tokens (smoke) to 10,627 (with the board), against 13,204 before |
| L11 | Pass, with limits | Same settings, unchanged board: 15,511 of 15,533 tokens cached (8 s). **Not cached:** the first call after a prompt that changed the board (16,798 tokens, 43.6 s), and any prompt after switching the thinking level |
| L12 | Pass | Loaded the `dave` skill first, cited the `AGENTS.md` rule, ran `dave.sh brief`, no `dave_task status` |
| K1 | Pass | Read `~/.pi/agent/skills/dave/SKILL.md` and ran `~/.pi/agent/skills/dave/scripts/dave.sh brief` with no card (exit 3 there only because the scratch `DAVE_HOME` is empty) |
| J1, J2 | Pass | A seeded `.dave/task.json` was the active task in a brand-new session, and evidence was reported stale |

**To repeat this yourself:** run `pi --print --mode json --offline --no-mcp --approve --provider ollama --model <id> --session-dir <dir> -- "<prompt>" < /dev/null`
inside a copy of the repo. `< /dev/null` matters: without it pi waits forever on standard input (a first run hung for 7 minutes). Add `--continue` to
carry on a session.

## Not covered on purpose

Hub dashboard (no compatible version pinned), the Android mode, and the judge model
(`/guard judge setup`). Add them later if you use them.

## Report back

Give DAVE the IDs that failed and anything surprising. Items C6 and C7 may fail by design today (they map to roadmap #15).

## S. Skills (roadmap #40, #41)

| # | Do this | Expect | Done |
|---|---|---|---|
| S1 | In pi, run `/dave skills` | Every installed skill with its size and listed/hidden; `Usage:` line | ☐ |
| S2 | In a terminal: `node scripts/skills.mjs check`, then `node scripts/skills.mjs install` and answer `y`, then `n` to the tidy question | The precheck lists what is where; missing recommended skills are cloned from GitHub and appear as real folders (not links) in `~/.agents/skills`; nothing else changes | ☐ |
| S5 | With a global `dave` skill present, start pi and `/export` | `dave` is listed once, from DAVE's `skills/dave`, not from `~/.agents/skills` | ☐ |
| S6 | Run `node scripts/skills.mjs install` again and answer `y` to the tidy question | Only extra copies go (a duplicate in `~/.pi/agent/skills`, a copy of `dave`); nothing is moved; hidden skills stay hidden | ☐ |
| S3 | `/dave skills hide web-pentest`, then `/reload` and send any prompt; `/export` the session | `web-pentest` is not in the skills list of the first request; `/skill:web-pentest` still loads it | ☐ |
| S4 | `/dave skills show web-pentest`, send a prompt | It is listed again | ☐ |

## U. Saving guard rules (roadmap #45)

| # | Do this | Expect | Done |
|---|---|---|---|
| U1 | In a folder with no `.pi/guard.jsonc` (your `~/.pi/agent/guard.jsonc` applies), get a command asked, choose **Allow a pattern…**, edit, then look at the "how long" card | Choices: This session, **Everywhere**, Back (no "This project"). Save it: no `ENOENT` warning; the message says it was saved in `~/.pi/agent/guard.jsonc`; the same command runs without asking next time | ☐ |
| U2 | In a folder that has its own `.pi/guard.jsonc`, the same flow | Choices: This session, This project, Everywhere, with a note that Everywhere does not apply in this folder | ☐ |
| U3 | **Always allow** in a folder with only your user policy | Saved in `~/.pi/agent/guard.jsonc` with no extra question; in a folder with both files, a "Save the rule where?" card | ☐ |
| U4 | `/dave guard dial …` and save, in a folder with only your user policy | Saved in `~/.pi/agent/guard.jsonc` (before, it quietly fell back to this session) | ☐ |

## X. Ladders and step-by-step review (roadmap #48)

| # | Do this | Expect | Done |
|---|---|---|---|
| X1 | Get `ls -la /home/<someone-else>/project/project-1/` asked, choose **Allow a pattern…** | Choices: the exact command, anything directly in `…/project`, anything under `/home/<someone-else>`; nothing as high as `/home` or `/`. The review card warns it is outside your folder | ☐ |
| X2 | Same with `cat docs/<a file>.md` inside a project | Exact, same file type in `docs`, anything directly in `docs`, anything under this folder (the project) | ☐ |
| X3 | Same with `rm docs/<a file>.md` | Exact (recommended), same type, anything directly in `docs`; no "everything under" rung | ☐ |
| X4 | Ask about `cd x && rm a.txt && mv a.txt b.txt` where `rm` and `mv` ask | A card per step that needs an answer ("Step 1 of 2…"), listing all steps with ✔ ▶ ◆ marks; the command runs only after both are approved | ☐ |
| X5 | In step 2 choose **Allow a pattern…** and save for this session, then run the same line again | Only the first step asks now, as an ordinary single question | ☐ |
| X6 | Leave `compoundCommands` unset (or set `"whole"`) and repeat | One question for the whole line; per-step answers live under More | ☐ |

## W. Cards that fit (roadmap #47)

| # | Do this | Expect | Done |
|---|---|---|---|
| W1 | Get a command with 40+ lines (a pasted script) asked, in a short terminal | The card fits the screen: a ▲/▼ line says how much is above or below, the choices and key hints stay at the bottom, PgUp/PgDn scroll the body | ☐ |
| W2 | In that card, find the highlighted line | The card opens with the highlighted (rule-triggering) line in view, not at the top | ☐ |
| W3 | Ask about a file with a very long path, in a narrow terminal (about 40 columns) | Every line wraps inside the frame; the path is complete when read across its lines; no right border is pushed off screen | ☐ |
| W4 | Resize the terminal while a card is open | The card re-flows to the new width and height | ☐ |

## V. Making patterns (roadmap #46)

| # | Do this | Expect | Done |
|---|---|---|---|
| V1 | Get `cat docs/<some file>.md` asked, choose **Allow a pattern…** | Plain choices (exact, same file type, any file here, any file below) with the pattern after each; the same-type one is marked Recommended | ☐ |
| V2 | Same with `rm <some file>` | The exact call is the recommended one; picking a wider one shows a heads-up on the review card | ☐ |
| V3 | Pick a wide choice | The review card says in words what it allows, shows the pattern, and lists how many real files it covers with examples. **Change the pattern** goes back to the choices | ☐ |
| V4 | Choose **Suggest one for me (AI)…** | A spinner, then the review card marked "suggested by … AI-written, can be wrong". A suggestion that doesn't fit the call is refused with a message and you are back at the choices | ☐ |
| V5 | **Type my own…**, enter a pattern that doesn't match | A plain message, then back to the choices (it no longer drops to the approval card) | ☐ |
| V6 | Save for this session, run another matching call | No question. Then save "everywhere" and try in a folder with no policy of its own | ☐ |
| V7 | Ask about a command with `&&` or a pipe, choose **Allow a pattern…** | A message saying a pattern can't cover it and pointing to Always allow | ☐ |

## T. Configuration

| # | Do | Look for | Result |
|---|---|---|---|
| T1 | Run `/dave setup config` | Paths to the installed configuration helpers | ☐ |
| T2 | Run the skills helper with `check` | Local inventory, no downloads | ☐ |
| T3 | Configure an existing MCP server in an isolated profile | The server entry is preserved | ☐ |
| T4 | In a fresh profile, open `/dave setup`, select Guided setup and skip all four steps | No task, personal settings, check profile or policy created | ☐ |
| T5 | Start a task, then reopen `/dave setup task` | Existing task shown without asking for a replacement | ☐ |
| T6 | Choose a starter under Checks and review the file preview | Only approval creates the profile. No checks run during setup | ☐ |
| T7 | With an existing policy, press Enter on Guard, open Review rules, then press Esc twice | The report stays open until dismissed. Focus returns to Guard. The policy stays intact | ☐ |

## Y. DAVE World (roadmap #49)

Use DAVE for a few calls first (an allowed command, one you answer, one that is blocked), so there is something to see.

| # | Do this | Expect | Done |
|---|---|---|---|
| Y1 | `/dave world` with agents running in two projects | A room per project, with each agent at a desk doing what it is really doing | ☐ |
| Y2 | Make an agent ask for permission | Within a few seconds it walks to your desk with a `!`, and goes back once you answer | ☐ |
| Y3 | Click an agent, then **Details** | The dialogue box, then its project, branch, task and last Guard decisions | ☐ |
| Y4 | Click the picture, walk with the arrow keys, press Enter next to an agent and next to TASKS | The agent talks, and the save point page opens. Its link leads back to the room | ☐ |
| Y5 | Switch **Light** between day and night, and reload | Both are readable, and the choice is kept | ☐ |
| Y6 | On the save point page, select a call and step through the Gatehouse | Each gate shows its reason, including who settled the call and who was skipped | ☐ |
| Y7 | Enable reduced motion | Agents change place without walking, and the replay button is hidden | ☐ |
| Y8 | `/dave world close` with the page open | The page says World has closed, and the old link no longer works | ☐ |
| Y8a | Open World, then `/dave world` in a second Pi session, then quit the first | The same address opens both times, and the page carries on after a few seconds | ☐ |
| Y8b | Leave World open with no agent working for an hour | Pi says World closed for the day | ☐ |
| Y8c | `mdave new` in a project, let Claude Code ask for permission, and choose **Allow once** in World | The request is shown in full, and the agent carries on | ☐ |
| Y8d | Same again, but choose **Deny** | The agent is told no | ☐ |
| Y8e | **Send a message** and **Open terminal** on that agent | The line arrives, and a terminal window opens on the agent's screen | ☐ |
| Y8f | Click an agent you started without `mdave` | World says it can only watch, with no control buttons | ☐ |
| Y9 | Turn off Guard auditing, use DAVE, and refresh | The page shows existing history with no new Guard decisions | ☐ |
| Y10 | Use a narrow window and keyboard navigation | The layout fits and the journal, replay, and receipts can all be read and operated | ☐ |
