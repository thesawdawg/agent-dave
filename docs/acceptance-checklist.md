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
| A1 | `node --test tests/*.test.mjs` | 81 pass, 0 fail (it was 81/81 on 2026-11-14) | ☐ |
| A2 | `DAVE_PI_PACKAGE=~/.pi/agent/install/releases/1.5.2/node_modules/@earendil-works/pi-coding-agent node scripts/verify-dave.mjs` | No "Pi runtime loading skipped" line; both extensions load in the real pi | ☐ |

## B. Task board (`/dave`)

| # | Do | Look for | Result |
|---|---|---|---|
| B1 | `/dave start Try the board`, then `/dave plan one step`, `/dave decision use X` | Each prints the board JSON; one active task only | [x] |
| B2 | `/dave done` right away | Refused: "record fresh evidence before completion" | [x] |
| B3 | `/dave evidence ran checks, all green`, then `/dave done` | Done; board empty, queue kept | [x] |
| B4 | Start a task, `/dave evidence x`, quit pi, resume the same session (`pi -c`) | "DAVE resumed: …" notice; `/dave done` blocked until you add new evidence | ☐ |
| B5 | Start a task, quit, open a **new** session, `/dave status` | **Expected today: empty board.** This is the gap roadmap #1 fixes; note it | ☐ |
| B6 | Ask DAVE in chat to "start a task to rename X" and watch | It uses the `dave_task` tool without an approval card (rule is `allow`) | ☐ |

## C. Guard basics

| # | Do | Look for | Result |
|---|---|---|---|
| C1 | `/guard` | Rules listed with line numbers | ☐ |
| C2 | `/guard test git push` | `ask` with the matching rule | ☐ |
| C3 | `/guard test rm -rf ~` | Last-look stop (you'd have to type `RUN`) | ☐ |
| C4 | `/guard test-file .env` and `/guard test-read ~/.ssh/id_rsa` | Blocked as built-in protection | ☐ |
| C5 | Ask DAVE to "run `git push`" | Approval card; press **Esc** and confirm the call is blocked | ☐ |
| C6 | `/guard test cat $HOME/.aws/credentials` | **Should block.** If it says allow, audit finding A is still open | ☐ |
| C7 | `/guard test echo 'git push' \|& sh` | **Should block.** If allow, audit finding B is still open | ☐ |

C6 and C7 are read-only checks against the real rules; nothing runs.

## D. Pattern approvals (untested per README)

| # | Do | Look for | Result |
|---|---|---|---|
| D1 | Ask DAVE to `cat docs/dave-roadmap.md` while a rule would ask (e.g. `/guard dial ask-before-everything` first) | Card offers **Allow a pattern…**; suggestions like `cat docs/*.md` | ☐ |
| D2 | Choose **This session**, edit the pattern, confirm the preview | The next matching `cat docs/*.md` runs without a card; `cat src/x` still asks | ☐ |
| D3 | `/guard clear-patterns` | The pattern no longer applies | ☐ |
| D4 | Restore: `/guard dial ask-before-anything-leaves` | Back to the default | ☐ |

## E. Dials (optional; only if you use them)

| # | Do | Look for | Result |
|---|---|---|---|
| E1 | `/guard dial` | The five settings listed, current one marked | ☐ |
| E2 | `/guard dial trust-the-model` and ask for a harmless command no rule covers | A one-line note saying the model allowed it; `/guard dial ask-before-anything-leaves` afterwards | ☐ |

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

## Not covered on purpose

Hub dashboard (no compatible version pinned), the Android mode, and the judge model
(`/guard judge setup`). Add them later if you use them.

## Report back

Give DAVE the IDs that failed and anything surprising. Items B5, C6 and C7 may fail by
design today; they map to roadmap #1 and #15.
