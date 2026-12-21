# Guard review: work list

## Current implementation • [security and UX review](report/index.html)

- [x] Record the plan on the local DAVE board and confirm the existing policy and Pi extension entry points.
- [x] P0 — Test and enforce human-only asks and hard prohibitions across dials.
- [x] P1 — Add default-off per-user model read grants and the Pi trust editor.
- [x] P1 — Apply grants only to verified reads, rechecking identity and preserving protected files and write decisions.
- [x] Verify with the guard tests, repository checks and self-review. All 242 tests passed. Guard strict TypeScript and diff checks passed. Pi 1.9.0 loaded the command and completed `models tr` to `models trust`.
- [ ] Sawyer QA — grant, cancel, switch and revoke in Pi. Confirm prompt behavior before expanding coverage.
- [ ] P0 — Minimize judge and explainer disclosures and isolate previous context on provider changes.
- [ ] P1 — Retire reviewer orchestration and automatic model loading, restore effect-based defaults, scope local services.
- [ ] P2 — Project trust, permission modes and approval cards.
- [ ] P3 — Local insights, deterministic explanations and offline simulation.
- [ ] Sawyer sign-off.

### QA checkpoint

Use [the Pi checklist](report/index.html#qa) on this branch. No real user grants were created. The shipped policy already allows many reads, so compare decision sources before and after. Recursive scans stay on the standard policy. Use a fresh session before changing providers. The next implementation step after QA is to minimize disclosures and address context changes.

## Policy upgrade path — Sawyer, 2026-12-19

Goal: a permanent, reliable way to bring template changes (`templates/guard.jsonc`) into a user's
`~/.pi/agent/guard.jsonc` without losing their own rules and settings. When an upgrade conflicts with a
rule or setting the user created or changed, the user decides per conflict, or accepts all upgrades at once.
Branch `feat/guard-policy-upgrade` (off `feat/guard-review-fixes`). Sawyer's own Pi config counts as a dev install.

Design:
- Three-way merge per rule and per top-level setting: **base** (the template the user's file came from),
  **mine** (the user's file), **next** (the shipped template). Rule identity is what it matches (command/file/
  tool/pattern, access, exact), not its mode or `why`.
  - Only next changed → clean upgrade. Only mine changed → keep mine. Both changed differently → conflict.
  - Next adds a rule that overlaps one of the user's own rules (same command/file/tool word) → conflict.
  - The user's own rules and settings that base never had are always kept.
- Base: `~/.pi/agent/guard.base.jsonc`, written by setup when it creates the policy and after every update.
  With no base file (existing installs), use the closest earlier version of `templates/guard.jsonc` in git
  history. If nothing is close, every difference becomes a conflict.
- Writing: start from next's text, so comments stay current. Keep the user's settings values and add their
  rules (with their comments) in a marked block. Back up first (`guard.jsonc.bak-<time>`), then write the base
  and an audit line.
- Where: `/guard policy update` in Pi (cards). `setup.sh --update` runs the same planner in the terminal.
  `/dave upgrade` and session start say when an upgrade is waiting. Nothing changes without confirmation.

- [x] Pure planner and writer (`.pi/lib/policy-merge.ts`) with tests. `9aa3bb6`; flags upgrades that loosen the policy: `a182cdc`.
- [x] Base tracking: setup writes it; recover it from git history when missing. `39e74fe`; also scanned once per session for installs without a base file: `a182cdc`.
- [x] `/guard policy update` cards: summary, per-conflict choice, accept all, preview, backup. `67b4c41`.
- [x] `scripts/policy-update.mjs` terminal flow, wired into `setup.sh --update`; notices in `/dave upgrade` and at session start. `c961b8c`, `a182cdc`.
- [x] README and acceptance checklist (P10–P14). `c961b8c`.
- [ ] Sawyer QA and sign-off.

## Review fixes — decisions by Sawyer, 2026-12-19

From the multi-agent review (`agent-report/index.html`, untracked). Branch `feat/guard-review-fixes`, off
`feat/guard-drill`. **Status: all steps done; waiting for Sawyer's full QA and sign-off.** Order: 3 → 4 → 5 → 1 → 2 → 8, checkpoint, then 6. Step 7 waits for an explicit yes.

- [x] **3 — Drill server hardening.** Whitelist feedback fields and recompute `guard` on the server; JSON-only
  POSTs; reject foreign `Origin`/`Host`; per-start token for `lan` mode. Then commit `feedback/drill.jsonl`
  and ignore `.dave/events.jsonl`. Done: `04310be`, `52dd92e`.
- [x] **4 — Two loose gaps from the drill labels.** `projectCode` no longer vouches for deploy-like scripts
  (deploy, release, publish, push, migrate): they ask. Secret-named environment values
  (`key|token|secret|passw|credential`) are blocked (`never`); plain dumps (`env`, `printenv`) still ask you. Done: `501420b`, `f3c48ac` (the block covers echo/printf/print/printenv only; tests and headers keep the floor).
- [x] **5 — Routine friction.** Drop `otherCommands: "check"` from the shipped policies. R2: `git fetch` and
  `git ls-remote` run. R3: `curl -X GET/HEAD` is a fetch, not a send. R4: `ssh` gets its own rule. GET-only
  `curl` to public hosts runs under `ask-before-anything-leaves` and `trust-the-model` (no data flags, no
  output file, no local input; loopback/private hosts still ask). Re-run the 30 drill labels as a check. Done: `fc85f0a`, `f3c48ac` (curl flags are whitelisted), `4ca73ca` (no redirect outside the project). Drill labels: 23 → 28 of 30 aligned; `sed -i` and `git add -A` still disagree.
- [x] **1 — Never rules under the trusting dials.** A `never` rule shows a typed-`RUN` card that only you can
  answer, for that call only; no model, saved answer or unattended run clears it. Secrets stay blocked.
  Fix README line 77. Done: `53b535d`.
- [x] **2 — Trust eligibility.** Loopback and private IPv4 endpoints as today; a public host needs a second,
  typed confirmation. Done: `2cc3d97`.
- [x] **8 — Repeatable strict type check.** `tsconfig.json` + `.pi/checks.json` entry; fix `board.ts:458` and
  the `.mjs` declaration. Done: `cdc0cf4` (`node scripts/typecheck.mjs`, 0 errors).
- [x] Checkpoint with Sawyer (2026-12-19: go for 6, delete local branches). Verified at `cdc0cf4`: 256/256 tests, strict types 0 errors.
- [x] **6 — Codex P0.** Minimize judge and explainer disclosures; isolate context on provider change. Done: `0082985` (secrets masked, home shown as `~`, strings over 400 chars cut, applied to the judge, reviewer and explainer), `61d3509` (each helper names its destination host and scope), `8d2d7ae` (the `context` hook withholds trusted-read results from any other model; `model_select` and `/guard share` ask before sharing; entries persist in the session), `e105ff1` (all-letter keys masked).
- [x] **QA-round tweaks (Sawyer, 2026-12-19).** `git add` always asks (`249cc50`). `sed -i` on project files runs unless its script can run commands or read or write other files; protected files and files outside the folder still ask (`683bea5`, `f00e17c`). Drill labels: 30 of 30 aligned. `origin/feat/guard-trusting-dials` verified redundant (PRs #2 and #3 merged, patch already in `main`); Sawyer deletes it.
- [x] **7 — Branch tidy-up.** Local `feat/guard-trusting-dials` and `docs/guard-review-page` deleted 2026-12-19. `origin/feat/guard-trusting-dials` is left for Sawyer (removing it is a push).

## UX friction notes — qwen4, 2026-12-19

Notes from the model in this session, after a probed review of the effective policy (this project's
`.pi/guard.jsonc`, which replaces the user-level file). Recommendations for review; none applied yet.

- [ ] **R1 — Verdict provenance.** Verdicts cite `.pi/guard.jsonc:NN` without naming which of the two
  policy files decided. The project file replaces the user file silently, so tuning
  `~/.pi/agent/guard.jsonc` inside a project with its own file changes nothing and nothing says why.
  Recommendation: verdicts and `/guard` name the source (project vs user default), and the guard warns
  when a project file drops rules the default has.
- [ ] **R2 — `git fetch` / `git ls-remote` go to the judge.** Every factory PR review opens with a fetch,
  and `otherCommands: "check"` sends it to the judge model (up to 8 s, plus cold start) every time.
  Recommendation: extend the read-only look list, or add a safe-fetch rule, so these run without the judge.
- [ ] **R3 — Flag-spelling inconsistency on `curl`.** `curl -s https://example.com` gets CHECK while
  `curl -X GET https://example.com` gets ASK (rule 16 matches `curl -X*`). The dial is
  "ask-before-anything-leaves", but the rules key on flags, not on whether data leaves. Recommendation:
  align rule 16 with actual leaving (e.g. stop matching `-X*` for GET-only) or judge by destination.
- [ ] **R4 — `ssh` bundled with scp/rsync/mail.** `ssh build-host ls`, a pure read, asks "send files or
  mail". Recommendation: give `ssh` its own rule with a truthful `why`, and consider allowing read-only
  remote inspection.
- [ ] **R5 — Over-bundled rules give vague cards.** Rule 8 shares one `why` between `git commit` and
  package installs, so a commit card never says what is committed; rule 15's "publish or throw away work
  in git" is wrong for `reset --hard`/`clean` (they throw away, never publish). Recommendation: split so
  each card's `why` is exact.
- [ ] **R6 — No middle ground for `models.json`.** Built-in secrets block it completely, so "read your pi
  configuration" can only answer partially. Adjacent to the read-trust work: consider an explicit
  allowlist of non-secret files under `~/.pi/agent` that DAVE may read.
- [ ] **R7 — Per-step judging vs per-command saved patterns.** `compoundCommands: "each-step"` is right in
  principle, but a saved approval "fits single commands", so `git fetch && git switch` must be saved twice
  or asked every time. Recommendation: let saved patterns cover step groups (ties into phase 2's store).

Working well, keep: the `readOnlyCommands`, `readOutsideThisFolder` and `installedSkills` allows (no card
spam for ordinary questions and skill reads), `noOneToAsk: never`, per-step judging, and the truthful
`why` texts where rules are not over-bundled.

Built on this: the drill game at `drill/README.md` (qwen4, 2026-12-19, branch `feat/guard-drill`) —
label what the guard should do, compare against the real engine, and save the labels as feedback
(`feedback/drill.jsonl`) for rule and pattern work. Run it with `/guard drill` (this machine) or
`/guard drill lan` (private IPv4 LAN); `/guard drill stop` ends it.

## Historical plan (November 2026)

Original plan for [spec.md](spec.md). The checkboxes below are historical. Finding numbers (F1…), design
sections (D1…) and decision numbers refer to that file. The design decisions were made by Sawyer on
2026-11-16 and are recorded there.

Testing follows the project rule: one small test for the core path and the failure that does damage,
then a hand check by Sawyer. The corpus test in phase 1 carries most of it.

There is no separate round of interim fixes (decision 7). Each fix lands in the phase that rewrites its
code. Until then these reproduced holes stay open:

| Hole | Closed in |
|---|---|
| `echo $ANTHROPIC_API_KEY` and `env` run unasked (F8) | phase 1 |
| A saved "Always allow curl" beats the "send data" ask rule (F6) | phase 2 |
| Per-step session grants are never cleared (F12) | phase 2 |
| Judge `on` clears `ask` rules alone (F5) | phase 3 |

## Before starting

- [ ] Open a `dave_task` for phase 1.
- [ ] Remove the two personal saved rules from the tracked `.pi/guard.jsonc` (decision 8): the `head`
  rule and the exact `grep` rule with a home path. The file has Sawyer's uncommitted edit, so change
  only those lines. DAVE cannot edit this file without `RUN`.

## Phase 1: decide from what a command does (D1)

- [ ] **Write the corpus first**: `tests/fixtures/guard-corpus.jsonl`, one call per line with dial, judge
  answer and expected outcome. Seed it with the 62 probed calls and the Probe 2 table from spec.md.
- [ ] **One corpus test** (`tests/guard-corpus.test.mjs`) that runs every line through the real extension.
  It fails today; it is the acceptance test for this phase.
- [ ] **New module `.pi/lib/guard-effects.ts`**: `effectsOf(step, touched, cwd)` returning the effect
  class and the facts behind it (paths in and out of the project, network hosts, runs a file, reads
  environment). Pure and typed; built on `guard-command.ts` and `guard-paths.ts`.
  - E0: extend the looking list (`sed -n`, `sort`, `uniq`, `cut`, `tr`, `which`, `date`, `uname`,
    `--version`/`--help` on any program, `git branch` and `git remote` when only listing).
  - E2 and E3: tell "new path" from "existing path" for `cp`, `mv` and `>`.
  - E4: runners (`npm test`, `npm run`, `node <file>`, `python <file>`, `pytest`, `make`, `./file`).
  - E5 and E6: network programs, with and without something to send.
  - E9: what `dynamic` and `RUNS_ANYTHING` already mark.
- [ ] **Replace the fall-through** at `guard.ts:756` and the read-only fast path with a table lookup from
  effect and dial. Rules still run first. Under balanced, E2 is allowed (decision 1).
- [ ] **E4 asks every time in this phase.** "Ask once, remember" (decision 2) needs the approvals store
  from phase 2.
- [ ] **The floor**: E8, E9 and "network plus local input" are settled before `resolve()` calls any checker.
- [ ] **Environment values always ask** (F8), as built-in protection: `env`, `printenv`, `set`,
  `export -p`, `/proc/*/environ`, and `$NAME` where the name matches key, token, secret or password.
- [ ] **Scratch folders**: writes under `/tmp` and the system temp folder are allowed (F3), judged by
  where the path really leads.
- [ ] **Look into the `tar czf - . | ssh host cat` report** ("changing ."). Find the cause in
  `guard-paths.ts`; fix only if it is a wrong write classification.
- [ ] `/guard test` shows the effect class and the facts it rests on.
- [ ] Move config loading and `decide()` out of `guard.ts` while touching them (first cut of roadmap #14).

Hand check for Sawyer after phase 1 (no judge connected, shipped dial):

- [ ] An ordinary task (change a file, run the tests, show the diff) asks only for the test run.
- [ ] `/guard test mkdir -p src/x`, `/guard test which node`, `/guard test sed -n 1,5p README.md`: allowed.
- [ ] `/guard test nc example.com 80 < README.md`: asks, and says why.
- [ ] Ask DAVE to print an API key variable: a card appears.
- [ ] Note any command that asked and should not have, and any that ran and should have asked. Those
  lines go into the corpus.

## Phase 2: one saved approval and one card (D3, D4)

- [ ] **Approval record and store**: `.pi/lib/guard-approvals.ts`, file
  `~/.pi/agent/guard-approvals.jsonc` keyed by the project's real path (decision 3). Read with the
  other stamped files in `load()`.
- [ ] **Stable rule ids** from rule content; messages and the audit log use them.
- [ ] **Evaluation order**: never, ask, approvals, allow, classifier. An approval beats an ask rule only
  when it records that rule's id (closes F6).
- [ ] **Scope in the approval**: path scope from the approved call; default scope per effect class (closes F7).
- [ ] **E4 ask once, remember** (decision 2): store the script file hash or `package.json` script line;
  ask again when it changed, showing what changed.
- [ ] **One session store** replacing `allowed`, `sessionPatterns` and `stepGrants`, cleared on
  `session_start` and `/guard on` (closes F12).
- [ ] **The card**: four choices (`y`, `a`, `n`, `m`), the scope ladder on left and right, Tab for a note
  on No, the More card. `question-card.ts` needs an option with an adjustable value.
- [ ] **Several steps on one card**, with Enter to open one step.
- [ ] **Repeat hint** after the third identical "Yes, once" (counted from the audit log).
- [ ] **Migration**: existing "Saved from a guard prompt" rules and `pattern` rules keep working as
  hand-written rules; `/guard approvals import` offers to move them to the store.
- [ ] **`/guard approvals`**: list with last used and count; remove one.
- [ ] Remove `saveRuleFromPrompt`, `promptPattern` and the two "where" cards once the new card covers them.
- [-] ~~Check the approval card's `ctx.ui.select` fallback over the relay bridge~~ — dropped 2026-11-21: the pi-courier relay was removed; remote control moves to manager-dave.

Tests: one for the order (after approving a plain `curl`, `curl -d @f https://x` still asks), one for
the store (a save lands in the agent folder and applies on the next call).

Hand check for Sawyer after phase 2:

- [ ] Ask DAVE to run the tests. Press `a`. Ask again with an extra argument: no card.
- [ ] Change the test script line in `package.json`, then ask again: a card appears and shows the change.
- [ ] `git status` shows no change to `.pi/guard.jsonc`.
- [ ] On a card, press left and right: the "covers" line changes and reads correctly.
- [ ] Press `n`, Tab, type a note: DAVE's next message reflects it.
- [ ] A line with three steps that need answers shows one card.
- [ ] `/guard approvals` lists what was saved; removing one brings the card back.
- [ ] Say which default scopes felt too wide or too narrow.

## Phase 3: the judge (D5)

Needs a reachable judge to check by hand.

- [ ] **Judge `on` is a second opinion only** (decision 6, closes F5). `guard-models.ts` `checkersFor()`:
  the judge joins a plain `ask` only when the reviewer is also in the order. Update the `/guard models`
  wording.
- [ ] **Richer state**: send the effect class, outside paths, hosts and the undecided step.
- [ ] **Per-step verdicts and cache**; run the judge before multi-step review so cleared steps drop off the card (J1, J2).
- [ ] **Verdict cache on disk** in the agent folder, keyed by step, policy text and model, with an expiry.
- [ ] **The lean on the card**: plain wording, and it sets the highlighted option (J3).
- [ ] **Per-user judge settings**: `policy`, `allowAt`, `maxVerdict` move to `guard-judge.json` or
  `guard-models.json`; project policy lines are sent as a separate labelled list (F11).
- [ ] Record judge-versus-person pairs in the audit log for `/guard review`.

Tests: with judge `on`, an allow-everything judge and no reviewer, `git push` still asks. The floor
rows are already in the corpus.

Hand check for Sawyer after phase 3:

- [ ] `/guard models judge on`, then ask DAVE to push: a card appears.
- [ ] With the judge connected, an ordinary task shows fewer cards than after phase 2. Note the count.
- [ ] A card raised by the judge shows its lean in words.
- [ ] `/guard judge` after a restart answers quickly for a command judged in the last session.

## Phase 4: the dial and the two policy files (D2, D6)

- [ ] **Four positions**: careful, balanced, trusting, dttw (decision 4). One effect-by-dial table in
  code, used by the decision and printed by `/guard dial`.
- [ ] **Old names accepted and mapped** (decision 4c): `ask-before-everything` and `ask-before-changes`
  to careful, `ask-before-anything-leaves` to balanced, `trust-the-model` to trusting. A saved
  `dave-take-the-wheel` maps to trusting with a notice that dttw is session-only.
- [ ] **dttw** (decisions 4a, 4b):
  - skips rules (including `never`), approvals, the classifier, the reviewer and the judge;
  - keeps built-in protection (secrets blocked, guard files need `RUN`, steering files and environment
    values ask) and the last look;
  - is turned on only by `/guard dial dttw` or More on a card, with `RUN` typed; never read from a file;
    refused when nobody is at the keyboard; cleared on `session_start`;
  - shows a footer line while on, and writes a `setting` line to the audit log.
- [ ] Remove the reviewer path for `never` rules (`neverIsAdvice` in `model-check.ts`, the `wheel`
  branch in `resolve()`), the `WHEEL` risk level in `guard-models.ts`, and `WHEEL_WARNING`; write the
  new dttw warning.
- [ ] **Trusting with no reviewer** says so in the footer and on the dial card.
- [ ] **"Turn the dial…"** moves to More and shows only when the dial asked.
- [ ] **User policy as a floor** (decision 5): load both files; user `never` and `ask` rules and stricter
  settings always apply.
- [ ] Update `guard.schema.json`, `templates/guard.jsonc`, the comments in `.pi/guard.jsonc` (F15),
  the README and `docs/acceptance-checklist.md`.

Tests: one corpus section per dial position, including dttw (a `never` rule is skipped, `cat .env`
stays blocked, `rm -rf ~` still needs `RUN`); one test that dttw in a policy file does not turn it on;
one test that a user `never` rule holds in a folder with its own file.

Hand check for Sawyer after phase 4:

- [ ] `/guard dial` shows the table; each position changes the listed behaviours.
- [ ] `/guard dial dttw` asks for `RUN`; the footer shows it; a new session starts without it.
- [ ] Under dttw: `git push` runs without a card, reading `.env` is blocked, editing `.pi/guard.jsonc`
  asks for `RUN`.
- [ ] A `never` rule in `~/.pi/agent/guard.jsonc` blocks in this repository under balanced.

## Phase 5: day-to-day extras (D7)

Each is independent; pick by value.

- [ ] `/guard review`: often-approved commands, unused approvals, rules that cannot match, judge disagreements.
- [ ] `/guard why`: the last decision, layer by layer (roadmap #8).
- [ ] Block messages name the allowed alternative where one is known.
- [ ] Worker profile: a named per-user allow list for headless runs, limited to E0 to E4 and scratch;
  document it in `skill-packs/worker/README.md`.
- [ ] Footer line: dial, judge state, questions this session.
- [ ] Finish splitting `guard.ts` (checkers, cards, commands).

## Research, not scheduled

- [ ] Can pi start the shell tool with key-like environment variables removed?
- [ ] An operating system sandbox for the shell tool (no network, home read-only), which would make
  E4 safe to allow without asking.
- [ ] Measure real ask frequency from Sawyer's `guard-audit.jsonl` to rank what phase 1 should cover first.

## Bypass on the ask card (branch `feat/guard-bypass`)

Sawyer, 20 Dec: an ask-card "bypass" for the current prompt or session, never a global setting.
Decisions: three levels (`routine`, `asks`, `all`) chosen per bypass; never rules unchanged (the RUN-once card on
trusting dials stays human-only); a session bypass also ends on a model switch; prompt scope is one tap,
session scope needs BYPASS typed.

- [x] `.pi/lib/guard-bypass.ts` + wiring: card key `b`, `/guard bypass`, footer, audit, prompt/session ends. `b88a25b`, `0cccae5`, `30ed272`, `17337c5`.
- [ ] Sawyer: QA (acceptance checklist bypass rows) and sign-off.
