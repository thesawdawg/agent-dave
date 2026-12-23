# Coding DAVE implementation

This iteration adds a small coding workflow to the existing Pi agent. Native Pi
MCP remains the only transport; no MCP adapter is installed or required.

## Available now

- `/dave task start TEXT`, `status`, `queue TEXT`, `decision TEXT`, `evidence TEXT`,
  `plan TEXT`, `question TEXT`, `next`, and `done`: one focused task, resumable paused tasks, and a queue of unstarted work.
  The model uses the same transitions through `dave_task`. `done` is gated on fresh, passing evidence; see
  [Verification and the saved board](#verification-and-the-saved-board). `dave_task` itself is still a record, not a test runner;
  `dave_check` is what runs the project's checks.
  Resume and session-tree navigation restore the current branch records and invalidate old completion evidence. The active board is included in model context.
- The `coding-task` skill supplies acceptance, implementation, verification,
  visible project memory and categorized improvement intake conventions.
- Guard stays enabled; unknown shell commands and unfamiliar tools go to Judge.
  With no Judge, approval is required. Noninteractive approvals block.
  Explicit push rules deny; dependency installation and commits ask first.

Use `/guard judge setup` to configure the separate local decision endpoint.
Use `/dave task start Fix the parser` before a coding task, and record exact check
results with `/dave task evidence ...`. Session records follow Pi session branching;
this board is not a repository-wide concurrent scheduler.

## Candidate decisions

Selected: existing Guard/Judge (C3), focused task state (C2), plain Markdown
memory (C4), intake conventions (C8), and coding verification workflow (C1).
Use built-in code tools first; no extra language intelligence or memory dependency.
Keep the existing fetch tool.

Selected for later integration: GitHub/Actions through native MCP, Redmine through
a narrowly scoped connector, and Hub as the session dashboard. No credentials or
service URLs were invented. Hub's documented Pi peer mismatch prevents enabling
it alongside a modern runner without compatibility testing. Worker execution is
disabled pending that test, isolation and Guard propagation. Do not install an
MCP adapter to solve this mismatch.

Deferred: overlapping search/browser clients, LSP, semantic memory, automatic
updater publication and retrospective Judge review. The updater proposal remains
unimplemented; it must not imply permission to publish during ordinary work.

## Verification and remaining acceptance

Run `node scripts/verify-dave.mjs` with Node 24. Set `DAVE_PI_PACKAGE` to an installed Pi package directory to additionally verify runtime loading. Tests cover task exclusivity,
completion gating, queue persistence and restart restoration using a mock Pi API. Guard regressions cover explicit denies, exact-action session grants, unknown MCP calls and noninteractive blocking.
Pi 1.5.1 was subsequently located outside PATH; both extensions load with its real loader. Native MCP
hooks, command bypass coverage, worker enforcement, Hub visibility and the three
coding acceptance scenarios remain unverified. Guard is a tool-call interlock,
not an OS sandbox: arbitrary extensions and shell invocation outside Pi are not
covered. No first-hook or complete security-boundary claim is made.

Native configuration reference: https://pi.dev/docs/latest/mcp

`/dave-update` now provides a local review prompt; it does not implement automatic PR publication. Session approvals are scoped to exact tool inputs and working directory, and cleared when a session starts. Judge outage configuration cannot permit unresolved actions.

## Personal integration setup

Run `node scripts/configure-dave.mjs` to configure coding services without rerunning
installers or model setup.
Settings go to `$PI_CODING_AGENT_DIR/dave.json` (default `~/.pi/agent/dave.json`),
with native MCP entries merged into the adjacent `mcp.json`. Files are private
(mode 0600); tokens are never collected or saved. DAVE loads the repository,
base branch and Redmine project at session start.

Environment variables also support unattended setup:

| Variable | Meaning |
| --- | --- |
| `DAVE_GITHUB_READ` | `yes` turns on the read-only GitHub service (across all repositories your token can see); default `no` |
| `DAVE_GITHUB_REPOSITORY` | `owner/repository` of your own copy of DAVE, for draft update pull requests; empty skips it (independent of `DAVE_GITHUB_READ`) |
| `DAVE_GITHUB_BASE` | Base branch; default `main` |
| `DAVE_GITHUB_MCP_URL` | GitHub MCP endpoint; defaults to GitHub's hosted service |
| `DAVE_GITHUB_TOKEN` | Token exported when running Pi, not persisted by setup |
| `DAVE_REDMINE_URL` | Redmine website URL; empty disables the DAVE bridge |
| `DAVE_REDMINE_PROJECT` | Project identifier |
| `DAVE_REDMINE_MCP_URL` | Existing HTTP MCP bridge endpoint, distinct from Redmine's REST API |
| `DAVE_REDMINE_MCP_TOKEN` | Bridge bearer token exported when running Pi |
| `DAVE_MAX_WORKERS` | Reserved maximum 0–2, default 2 |
| `DAVE_WORKER_MINUTES` | Reserved time limit 1–120, default 15 |

GitHub is configured read-only. The bridge's token controls Redmine access;
Guard still evaluates its tools. Use `/mcp` after reload to inspect connectivity.
Setup does not connect or verify credentials. Without a Redmine bridge URL,
only project metadata is configured. Worker limits are reserved configuration:
workers remain disabled because the runner and Hub integration are unfinished.
Automatic update publication is also still unimplemented.

GitHub endpoint and read-only header reference:
https://github.com/github/github-mcp-server/blob/main/docs/remote-server.md


## Guard: reviewer model, judge and audit

Where a call would ask, or a rule says `check`, up to two checkers look at it: a **reviewer model** (only under the
`trust-the-model` and `dave-take-the-wheel` dials) and the **judge** (a System One endpoint). They are chosen per user in
`~/.pi/agent/guard-models.json` (`modelCheck`, `judge`, `first`, `audit`, `explainer`), never in a project's `guard.jsonc`.
Code: `.pi/lib/guard-models.ts` (rules), `guard-models-command.ts` (`/guard models` and the warnings), `guard-audit.ts`
(the log), and `resolve()` in `.pi/extensions/guard.ts`.

- `checkersFor` lists who is asked and in which order; `combine` makes the stricter answer win and treats an error as ask;
  the loop in `resolve()` stops at the first refusal.
- `pickChecker` refuses the session's own model at the same address (`endpointOf` treats localhost, 127.0.0.1 and ::1 as one),
  and a model pi does not know. Another model on the same server is allowed at risk level 2.
- `riskOf` adds up what a combination gives away; level 1 needs nothing typed, 2 to 3 need `yes`, 4 needs `RUN`. Only a change that
  raises the level asks. Under dials that do not use a reviewer the risk is 0.
- A model's `never` and the judge's `never` under `judge.maxVerdict: "ask"` become questions you cannot save as "always allow".
- The audit log is `~/.pi/agent/guard-audit.jsonl` (mode 600, rotated at 2 MB, text cut to 200 characters with secret-looking values
  masked). Besides model and judge decisions it holds one `call` line per tool call (`.pi/lib/guard-trail.ts`: the layer that settled it,
  what the rulebook or pattern clerk said first, each checker's verdict, your answers). DAVE World reads bounded portions
  of the two audit logs and the current project's Pi session metadata. It combines them with the active task board in
  `.pi/lib/world-workshop.ts`. The reader filters project paths on the server and omits transcript text. The page reads
  JSON from an allowlisted HTTP server on this machine whose data endpoints require a fresh link key per listener.
  The live room's agents come from `.pi/lib/world-agents.ts`: `mdave status --json` when it is installed, otherwise the last
  record of recent Pi session files. Only states, tool names and masked commands leave it. `world/room.js` moves people about
  and `world/room-art.js` draws them. `.pi/lib/world-actions.ts` turns a click into fixed `mdave` arguments, and a prompt's
  `prompt_ref` goes with every answer. `.pi/lib/world-host.ts` keeps one World for all Pi sessions.
  Tests use scratch records (`tests/world-workshop.test.mjs`, `tests/world-agents.test.mjs`, `tests/world-host.test.mjs`,
  `tests/world-actions.test.mjs`).

## Reviewer and Hub tools

`dave_review` is now a model-callable synchronous read-only reviewer. Guard asks
before launching it. It starts Pi with only read, grep, find and ls, explicitly
loads Guard and a workspace scope hook, and disables MCP, extension discovery,
skills and prompt templates. No writing-worker capability is enabled.
The configured maximum (0–2) and timeout (1–120 minutes) apply, with a 1 MiB
output cap and cancellation propagation. Pi must be on PATH and have a working
model connection. An optional model parameter selects a configured provider/model.
Worker start and terminal records are saved as `dave-worker` session entries.
A running record after a crash is historical, not evidence that a worker is live;
workers are not automatically resumed. Filesystem hooks are not an OS sandbox.

Task changes now publish `pi-agent-hub-context` snapshots using Hub's documented
version-1 contract, including blocked attention when resumed evidence is stale.
This completes the metadata producer, not Hub installation or dashboard runtime
verification. See https://github.com/masta-g3/pi-agent-hub/blob/main/docs/CONFIG.md.

Verification now includes reviewer capability arguments, scope rejection and
Hub attention clearing. Five test files pass and both parent extensions load in
Pi 1.5.1. A live model-backed reviewer run is still unverified. Writing worktrees,
full Hub compatibility, native Redmine bridge implementation and automatic update
publication remain outstanding; earlier disabled-worker statements refer to
writing workers, while the bounded read-only reviewer is now available.

## Built-in Redmine connector

The external-bridge requirement above is superseded: setup now defaults to the
bundled read-only stdio connector when a Redmine URL/project is configured.
Export `DAVE_REDMINE_API_KEY`; `DAVE_REDMINE_MCP_URL` remains an optional override
for an existing external bridge. See [connector details](../mcp/redmine/README.md).
The connector reuses setup's existing MCP SDK installation, exposes list/get
issue tools and limits queries to the configured project. No external writes
are implemented. Fourteen unit tests now pass with Node's in-process test mode;
live Redmine and stdio end-to-end verification remain outstanding.

## Completion pass — user testing deferred

This section supersedes earlier outstanding implementation statements. No tests,
installation, model runs or publication were performed for this pass.

- `dave_implement` creates a unique branch/worktree from committed HEAD, runs a
  bounded Pi child with file tools and Guard, and retains changes for parent
  review. Shell, MCP, policy edits and repository internals are unavailable to
  the child. Parent uncommitted changes are deliberately absent. A missing Guard
  configuration is supplied from DAVE and must be excluded from integration if
  it is only worker scaffolding. Review untracked as well as tracked files.
- Reviewers and writers share the configured maximum of two workers and timeout.
  Runs are synchronous and cancellable; records persist, processes do not resume
  automatically. Hooks are not an OS sandbox. No token or monetary hard cap is
  implemented; use provider-side limits when required.
- `dave_publish_update` creates a draft PR through GitHub's API after Guard
  approval. Only the three declared baseline/package files are accepted. Stable
  content identities allow duplicate-PR reuse; conflicting existing branch trees
  are never overwritten. It does not install or activate packages. Supplied
  verification is a user/model record, not independently executed proof.
- `.pi/baseline.json` declares the Pi pin and native transport. `node scripts/setup-hub.mjs`
  installs exact Pi/Hub versions into `.dave/tools`, with strict npm peer checks
  and lifecycle scripts disabled. Set `DAVE_HUB_VERSION` or `baseline.hub` to a
  reviewed compatible version; no compatible Hub pin has been verified yet.
  The installer refuses a missing pin or peer conflict. Run Hub through its local
  launcher under `.dave/tools/node_modules/.bin`. DAVE publishes supported Hub
  context snapshots; dashboard behavior is for the user-testing pass.

Suggested user acceptance: setup integrations; inspect `/mcp`; list a Redmine
issue; run one review and one isolated implementation; inspect their records and
worktree after restarting; decline a publication request; then approve a small
verified baseline update and invoke it twice to confirm matching-PR reuse.
Do not activate an unreviewed Hub pin or treat this checklist as passed.

## Verification and the saved board

Added after the hand-acceptance checklist was written. Automated tests pass (see `tests/verify.test.mjs`); the
live pi behavior is for the hand tests in [acceptance-checklist.md](acceptance-checklist.md), section J.

- **The board is saved.** Every change is also written to `.dave/task.json` (git-ignored, written atomically).
  A brand-new session in the same folder, with no board entries of its own, loads it and says
  "DAVE resumed from .dave/task.json". Resuming a session restores from the session's own entries instead, and
  moving around the session tree never reads the file. A loaded task starts with `needsReview` set. Each session has its own focus. The shared file is the last saved project snapshot.
  Updates compare the file revision under an exclusive lock. On conflict, `/dave task reload` reads
  the latest project board and retains the session's focus if that task is still open. Review it
  and retry the action. A lock left by a crashed writer contains its PID. Once the writer has
  exited and no session is saving, remove the orphaned `.dave/task.json.lock` to resume writes.
- **Interruptions.** Version 2 saves a stable ID and handoff per task, full paused records,
  the existing queue and a soft limit (default two). Version 1 files upgrade on the first
  successful write. `switch` and `resume` save the outgoing task and change focus atomically.
  Checks record against the task ID and tree captured at the start of their run.
- **Dashboard.** The Hub ticket ID is the focused task ID. A `dave-board` session entry publishes
  the full session view on each change and restore. While Pi buffers a command-only session,
  DAVE writes a private preview beside the pending transcript (`<session-file>.dave-board.json`).
- **Evidence is tied to the files.** Recording evidence stores a fingerprint of the project folder: git's tree hash
  of tracked files as they are on disk plus untracked, non-ignored files, with `.dave/` left out. It is built in a
  temporary index and object store, so nothing is written into `.git`, and it follows content, so committing the
  same files does not change it. `.dave/` and `.pi/guard.jsonc` are left out of it (the board, and the rules that
  every "Always allow" answer adds, say nothing about whether the code passes). Each evidence line is labelled `[ran tree …]` (DAVE ran the command),
  `[noted tree …]` (typed by a person or the model) or `[noted no-tree]` (no git repository). Outside a git
  repository the freshness gate is skipped.
- **`done` is gated.** Refused with a specific reason when there is no task, no evidence, the session was resumed,
  the last `dave_check` run had a failure, or the files changed after the last evidence. `/dave task done force`
  skips the last two, and `/dave task drop` abandons the active task (a persisted task needs a way out); only the slash
  commands can send them, the model's tool is refused.
- **`.pi/checks.json` and `dave_check`.** The profile lists `verify` commands and cheap `afterEdit` commands as argv
  lists, run without a shell. `dave_check` (and `/dave task check`) runs `verify`, and records each result as `ran`
  evidence. The file is on the guard's protected list, so changing it needs the user to type `RUN`; the root and example
  `guard.jsonc` allow the `dave_check` tool, because it can only run what that file says. Because these commands run
  from the extension and not through the bash tool, Guard's rules do not see them: review the profile as you would
  a CI config. They also run the project's own code, including tests the model has just written, with your
  permissions (the same is true of allowing a test command in `guard.jsonc`). Absent profile: `dave_check` says so and nothing else changes.
- **After-edit check.** After a successful `write`, `edit` or `multiedit`, the `afterEdit` commands run. A failure is
  appended to that tool's result; a pass adds nothing.
- **Stop gate.** At `agent_before_settle`, if a task is active, the files changed *during this prompt* (compared with
  how they were when the prompt began), and the evidence is missing, stale or failing, DAVE adds one reminder and
  asks for one more turn, in one line. At most once per user prompt; a prompt that changes nothing is never nagged.
  `"stopGate": false` in the profile turns it off.
- **Refusal messages** now say which rule was hit.
- **Evidence summaries.** A check in `.pi/checks.json` may set `"summary"`, a regular expression; the output lines it
  matches end the evidence line (`ℹ tests 90; ℹ pass 90; ℹ fail 0`) instead of the last line of output.
- **A board the model reads correctly.** The board message starts with a plain reading of the board (what the
  evidence state means, how long ago it was saved in whole days, the queue), then the raw state. It says `needsReview` is not a
  request for a code review, and tells the model to ask before continuing an old or unrelated task. `dave_check`
  results end with "Board now: …", because the board message is from the start of the prompt.

Limits, stated plainly: a gate proves the evidence is fresh and passing, not that `verify` is the right set of
checks. A model can still record a `noted` line that says anything; prefer `dave_check`. The fingerprint covers
the folder pi was started in. Beyond Node's type stripping, `node scripts/typecheck.mjs` runs a strict check:
it borrows a `tsc` (repo, PATH or the newest npx cache) and resolves Pi's own types from the installed release,
so no compiler is a dependency of this repository.
