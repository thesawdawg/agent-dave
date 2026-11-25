# Task board v3: spec (draft for Sawyer's review)

Status: **agent-dave side built 2026-11-24 (see "As built" below); manager-dave side in its own repo.** Written 2026-11-24 from a walkthrough of `dave_task` in
agent-dave and the board reader in manager-dave (`manager_dave/dave.py`, `masterboard.py`).

## Goal

Make DAVE's task state rich and explicit enough that manager-dave can draw a multi-agent kanban
board **by reading, not guessing**, and can send moves back without writing DAVE's files.

## Decided (Sawyer, 2026-11-24)

1. **One agent per repo.** That agent may spawn subagents (`dave_implement`) in git worktrees.
   So: one board per repo, and subagent work hangs off the parent's task. No multi-writer board.
2. **Inbox approved.** manager-dave sends moves by dropping request files; DAVE stays the only
   writer of the board.
3. **The archive mismatch is folded into this design**, not fixed on its own (see "Known gap").

## Known gap this fixes

`/dave archive` (commit `da5691e`) keeps a task in `archived[]`. manager-dave only treats `queue`
and `paused` as "still held", so an archived task looks like it left the board and is recorded in
Done as `ended`/`done`. Until phase 1 lands, **avoid `/dave archive` while manager-dave is running.**

## What is wrong today

| # | Problem | Evidence |
|---|---|---|
| 1 | Queue is bare strings (no id, priority, notes) | live `.dave/task.json` queue holds whole completion reports |
| 2 | No "waiting for sign-off" state, though Definition of Done step 4 needs one | same reports parked in the queue |
| 3 | A task has no owner, and workers are not linked to it | `dave-worker` entries carry no task id |
| 4 | manager-dave infers status (regex over evidence strings, open questions) | `dave.py` `_EVIDENCE`, `masterboard.py` lanes |
| 5 | Finished tasks are inferred from disappearance; done, dropped, force-done and archived look alike | `TaskHistory.observe`, 10-minute dedupe |
| 6 | Cards can't be moved | manager-dave is read-only toward DAVE |

## Design

### Files (all under the repo's `.dave/`, git-ignored)

| File | Writer | Purpose |
|---|---|---|
| `task.json` | DAVE only | current board, `version: 3` |
| `events.jsonl` | DAVE only, append-only | one line per change, including every task ending with its outcome |
| `inbox/<id>.json` | manager-dave | a move request |
| `inbox/<id>.result.json` | DAVE | `applied` or `rejected`, with the reason and new revision |
| `worktrees/<id>/` | `dave_implement` | unchanged |

### Task record (v3)

```
Task {
  id, title, status, priority('high'|'normal'|'low'), notes, handoff,
  plan[], questions[], decisions[],
  evidence: [{kind:'ran'|'noted', command, exit?, summary?, tree, at}],   // structured, no regex
  blocked?: {reason, since},                                              // explicit "needs you"
  owner?: {session, agent},  claimedAt?,                                  // who is working it
  workers: [{id, kind:'review'|'implement', state, branch?, worktree?}],  // children of this task
  createdAt, updatedAt, finishedAt?, outcome?
}
status: queued | active | paused | blocked | review | done | dropped | archived
outcome: done | forced | dropped | archived
```

`board = {version:3, limit, focus: <task id or ''>, tasks: Task[]}`. `queue`, `paused` and
`archived` stop being separate lists; they are `status` values. At most one task is `active`.
Finished tasks (done/dropped) leave `tasks` and live only in `events.jsonl`.

### State machine

```
queued -> active -> review -> done            (review = checks pass, waiting for /dave signoff)
            |  \-> blocked -> active          (blocked = question or reason set)
            +-> paused -> active
            +-> archived -> active (resume)
active/paused/queued -> dropped               (user, after confirm)
active --force--> done (outcome: forced)      (user, after confirm)
```

`/dave done` moves active -> review when the gates pass; `/dave signoff` (user only) moves
review -> done. `/dave done force` and `/dave drop` keep today's confirmation.

### Workers as children of a task

`dave_implement` and `dave_review` record `taskId` on their `dave-worker` entry and mirror a short
summary into `task.workers[]`. A worker in `awaiting-review` shows as a chip on its parent task, and
manager-dave's Review lane is derived from it. Subagents run with `--no-extensions`, so they never
write the board. A session opened inside `.dave/worktrees/<id>` resolves its board through
`git rev-parse --git-common-dir` to the main checkout, so there is still one board per repo.

### Inbox protocol (manager-dave -> DAVE)

Request: `{id, createdAt, from:'manager-dave', op, taskId, args, expectRevision}`.

| Op | Effect | Applied |
|---|---|---|
| `queue` | add a queued task | at once |
| `reprioritize`, `reorder`, `note` | change priority, order or notes | at once |
| `pause`, `resume`, `switch` | change the focused task | **proposed to the user as a card; applied only on confirm** (it would change what the agent is doing) |
| `archive` of a queued/paused task | park it | at once |

Never accepted from the inbox: `drop`, `done`, `done force`, `signoff`, and anything touching
`evidence`. These stay user-typed `/dave` commands. DAVE reads the inbox on each turn and on a
file watch, rejects a stale `expectRevision` or an unknown op, and treats file text as data, never
as instructions. Requests are 0600, in a directory owned by the user, and size-capped.

### manager-dave changes (separate repo; needs its own approval)

- Read v3 and `events.jsonl`; keep the v1/v2 readers for old boards.
- Take lanes straight from `status` (Queued, Active, Needs you = blocked, Checking = active with
  evidence, Review = review or a worker awaiting review, Done from events).
- Retire `TaskHistory` inference for boards that have events; keep it as the fallback.
- Write inbox requests when you drag a card or add one, and show the result.

### Migration

Version 3 is read on load from v1 and v2: `task` becomes the `active` task, each queue string
becomes a `queued` task (title = first line, long text moved to `notes`), `paused` and `archived`
keep their status, evidence strings are parsed once into records. Saving writes v3. A v3 board
opened by an older DAVE is refused with a clear message, never half-read.

## Phases (each shippable on its own)

1. **Events and outcomes.** Write `events.jsonl` with the outcome for done, forced, dropped and
   archived. manager-dave reads it. Fixes the archive gap and ends inference.
2. **Review state.** `review` status and `/dave signoff`; explicit `blocked` with a reason.
3. **Task records.** Queue becomes records (priority, notes); structured evidence; v3 file and
   migration.
4. **Ownership and workers.** `owner`, `taskId` on worker entries, `task.workers[]`, worktree
   board resolution.
5. **Inbox.** Protocol above; manager-dave drag-and-drop writes requests.

## Testing (kept minimal, per standing rules)

- One test: a v2 board loads into v3 and a task round-trips unchanged.
- One test: the inbox refuses `drop` and `done` and a stale revision, and applies a `queue`.
- Everything else goes to hand checks per phase (card moves, a worker's worktree appearing under
  its task, sign-off flow), listed when each phase lands.

## Open questions

1. Should `/dave signoff` exist as its own command, or should `/dave done` stay one step and
   `review` appear only when a human reviewer is configured?
2. Events log retention: keep forever, or cap and rotate (for example 5,000 lines)?
3. Does a session started inside a worktree (by a person, not `dave_implement`) share the main
   repo's board, or get its own? This spec assumes it shares.
4. Priority: three levels enough, or do you want a free ordering only?

## As built (agent-dave, 2026-11-24)

Built from the recommendations, to be refined by use. Where it differs from the draft above:

- **Same in-memory and file shape, enriched; not a `tasks[]` list.** The board keeps `task` (focus),
  `queue`, `paused`, `archived`, so every reader keeps working. Each task now carries `status`,
  `priority`, `notes`, `blocked`, `review`, `owner`, `workers`, `createdAt`, `updatedAt`. `status` is
  recomputed from position after every change, so it cannot go stale. File `version` is 3; v1 and v2
  load (queue strings become tasks with stable ids, long text goes to `notes`); an older DAVE refuses v3.
- **Evidence stays as strings** (`[ran tree …] …`). Structuring it is deferred: the event log carries
  the outcome and the gate, which is what manager-dave needed.
- **Archive is its own event, not an ending.** An archived task can be resumed, so `archived` is an
  event type; only `finished` (outcome `done`, `forced`, `dropped`) ends a task.
- **Open questions answered with recommendations:** sign-off is its own step (`/dave signoff`) and on
  by default (`signoff: false` makes `done` finish directly); the events log rotates at 5,000 lines;
  worktree sessions share the main checkout's board; priorities are configurable.

### Commands added

`/dave signoff` · `block REASON` / `unblock` (the model may use these two) · `priority ID LEVEL` ·
`note ID TEXT` · `move ID POSITION` · `queue [!LEVEL] TEXT` · `next [ID]` (an ID starts that item, even a
parked one) · `config` (show the effective settings). `done` now parks a passing task in `review`
(unless `signoff` is off); `done force` still finishes at once and is recorded as `forced`.

### Configuration

Layered, later wins: built-in defaults, then `board` in `<agent dir>/dave.json`, then `.dave/config.json`
in the project (a `board` key, or the keys at top level). A bad value is ignored and the default kept.

| Key | Default | Meaning |
|---|---|---|
| `priorities` | `["high","normal","low","backlog"]` | Levels, most urgent first (1 to 8 lower-case words) |
| `defaultPriority` | `"normal"` | Level for a new task; must be in `priorities` |
| `parkedPriorities` | `["backlog"]` | Levels `/dave next` skips; start one on purpose with `next <id>` |
| `signoff` | `true` | `done` waits in `review` for `/dave signoff` |
| `eventsMax` | `5000` | Lines kept in `.dave/events.jsonl` (100 to 100000) |
| `shareAcrossWorktrees` | `true` | A linked worktree uses the main checkout's board |
| `inbox.enabled` / `pollSeconds` / `maxPending` | `true` / `5` / `50` | manager-dave request inbox |
| `inbox.signoff` | `true` | accept a signed `signoff` from manager-dave's web view (see "Web sign-off") |

A task whose priority is no longer in the list keeps it as written and sorts last.

### Files

`.dave/task.json` (v3) · `.dave/events.jsonl` (append-only; `created started paused resumed archived
review blocked unblocked priority worker finished`, each with `at` and `session`; `finished` has
`outcome` and `checks`) · `.dave/inbox/<id>.json` requests and `<id>.result.json` answers.

### Inbox ops (as built)

Applied at once: `queue`, `reprioritize`, `note`, `reorder`, `archive` (a queued or paused task by `taskId`).
Asks the person first (refused with no one at the terminal): `pause`, `resume`, `switch`. Everything else,
including `drop`, `done` and `block`, is refused (`signoff` only with a valid signature: see "Web sign-off"). Requests must be small regular files owned
by the user and not writable by others; `expectRevision` (sha256 of `task.json`) makes a stale request fail.

### Tasks from tools (dave-factory), 2026-11-25

Built from dave-factory's feedback (its `docs/tool-builder/spec.md`, items 1 to 3) so a tool can keep its own tasks on
this board without workarounds:

- **Project and origin.** Every task has `project` ('' = none) and `origin` (`{source, ref}` or `null`). An inbox
  `queue` may set them with `args.project` and `args.origin`. An origin's `source` must equal the request's `from`,
  so a request can't borrow another tool's name. Tasks people make have no origin. A board reader can group by
  `project`; manager-dave does not yet.
- **The new task's id.** The result of an applied `queue` carries `taskId`.
- **`finish`**, a signed op for tools. A tool may finish a task it queued (same `origin.source`), never one a person
  made and never the focused one. The task leaves the board with a `finished` event, outcome `done`, and
  `detail: "finished by <tool>: <evidence>"`.
  - **Who:** only `from: "dave-factory"` for now.
  - **Signature:** HMAC-SHA256 with `factory.key` (`$DAVE_FACTORY_HOME`, else `~/.dave-factory`). DAVE requires
    the key file to be private, and the guard keeps `.key` files from the model. The signed lines are `finish`,
    request id, `taskId`, `createdAt` and `args.evidence`. Requests older than 10 minutes are refused.
  - **When the factory sends it:** after you confirm a project's merge, which is the project's sign-off. Until
    then, an accepted task only gets a note.
- `finish` is a user-only board action (`USER_ACTIONS`), so the model's `dave_task` can't call it.

### Not built yet

Structured evidence; the model's `dave_task` has no `priority` parameter (the user sets it);
reaching the inbox over anything but local files.

### Web sign-off (2026-11-24, decided by Sawyer)

`signoff` is now accepted from the inbox, but only when the person has reviewed the task in
manager-dave's web view and confirmed with its PIN. Because the agent runs as the same user and could
write an inbox file, the request must be **signed**:

- manager-dave makes `signoff.key` (64 hex characters, mode 0600) in its config folder
  (`$MDAVE_CONFIG_DIR`, else `$XDG_CONFIG_HOME/manager-dave`, else `~/.config/manager-dave`) the first
  time a sign-off is sent. A `.key` file is a secret to the guard, so the model cannot read or change it.
  This is the guard's gate, not an OS sandbox.
- The request carries `args.signature` = HMAC-SHA256 of `signoff`, the request id, `taskId`,
  `expectRevision` and `createdAt`, one per line. DAVE refuses it when the key is missing or not private,
  the signature is wrong, the request is older than 10 minutes, the revision is not the board's current
  one (so what the person reviewed is what is signed off), the task is not the active one, or it is not
  in review. `drop`, `done`, `done force`, `block` and evidence still cannot be sent.
- `inbox.signoff: false` turns it off.
