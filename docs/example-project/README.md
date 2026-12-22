# Example project: pocket-ledger

A small, complete example of a project set up for DAVE. It is here for two readers:

- **You**, to see what a finished `.pi/` folder, project `AGENTS.md` and `.dave/` notes look like.
- **DAVE**, to look at when creating `dave_task` records, memory entries, intake items, guard rules, skills,
  prompt templates or worker definitions for a project.

The project itself is a tiny CLI that totals a CSV of expenses by category. It has **one bug on purpose**:
`parse_amount` rejects `"$1,200.50"`, so `data/sample.csv` fails. [dave-task-walkthrough.md](dave-task-walkthrough.md)
fixes it step by step on the task board.

## Map

| File | What it is | Look here for |
|---|---|---|
| `AGENTS.md` | Project instructions that extend the global DAVE baseline | How to state commands, conventions and "do not" rules |
| `.pi/settings.json` | Project settings for pi | Loading DAVE's extensions into a project outside the DAVE folder |
| `.pi/guard.jsonc` | A complete, self-contained safety policy | Allow rules for the project's own checks, asks for commit, install, push, delete and send |
| `.pi/checks.json` | The reviewed check profile that `dave_check` runs | Argv lists for `verify` and `afterEdit`; protected so the model cannot edit it |
| `.pi/mcp.json` | MCP servers for this project | Just `fetch`; integrations such as Redmine are set up per user by `node scripts/configure-dave.mjs` |
| `.pi/skills/ledger-checks/SKILL.md` | A project skill | Which `dave_task` call to make at each step, and this project's definition of done |
| `.pi/prompts/fix-bug.md`, `handoff.md` | Prompt templates, run as `/fix-bug …` and `/handoff` | Turning a repeatable routine into a command |
| `.pi/agents/reviewer.md`, `handoff-writer.md` | Worker definitions (need [pi-subagents](https://pi.dev/packages/pi-subagents)) | Scoping a worker to the tools its job needs |
| `.dave/memory/decisions.md` | Project memory, with level, source and date on each entry | The format for durable decisions |
| `.dave/intake.md` | Improvement intake: type, impact, urgency, evidence, status | How to log problems without fixing them |
| `dave-task-walkthrough.md` | One task from `start` to `done`, with real board output | What good `dave_task` calls look like |
| `pocket_ledger/`, `tests/`, `data/`, `pyproject.toml` | The project itself | Typed, documented, standard-library Python |

There is deliberately no `.pi/extensions/` folder. DAVE's extensions (guard and the task board) live once, in
the `agent-dave` folder, and this project loads them by path from `.pi/settings.json`. Copying the code into
every project would give you many versions of the guard to keep in sync.

## Try it

```bash
cd docs/example-project          # inside your agent-dave clone
python3 -m unittest discover -s tests          # 3 tests, OK
python3 -m pocket_ledger data/sample.csv       # fails: ValueError: not an amount: '$1,200.50'
# in pi, /dave task check shows the same two results (unit tests pass, sample file fails)
pi                               # say yes when pi asks to trust the folder
```

Then in pi, `/fix-bug parse_amount rejects "$1,200.50" so data/sample.csv fails`, and watch the board with
`/dave task status`. Afterwards `git diff` shows what DAVE changed, and `git restore pocket_ledger tests` puts the bug
back (once this folder is committed).

## Use it for your own project

1. Copy `.pi/` into your project. Keep `guard.jsonc`, `settings.json`, `mcp.json`; copy skills, prompts and agents only
   when you have a use for them.
2. In `.pi/settings.json`, point `extensions` at where DAVE lives on your machine. Paths are resolved from the
   project's `.pi` folder, and `~` works:
   ```json
   "extensions": ["~/agent-dave/.pi/extensions/guard.ts", "~/agent-dave/.pi/extensions/dave.ts"]
   ```
3. Replace `.pi/checks.json` with your own `verify` commands (and `afterEdit` if you have a cheap one), as argv lists.
   Add a `dave_check` allow rule to your `guard.jsonc` if you copy your own rather than this one.
4. In `.pi/guard.jsonc`, fix the `"$schema"` path (or delete that line) and replace the project-check rule
   (`python3 -m unittest`, `python3 -m pocket_ledger`) with your own test command.
5. Rewrite `AGENTS.md` and the `ledger-checks` skill for your stack. Keep the shape: commands, conventions,
   a definition of done, and which `dave_task` call goes with which step.
6. Create `.dave/memory/decisions.md` and `.dave/intake.md` empty, with their headers.

pi asks you to trust a folder before it loads anything from `.pi/`, and DAVE's built-in protection makes
changes to the guard's own files (`.pi/guard.jsonc`, `.pi/settings.json`, `.pi/mcp.json`, `.pi/agents`, `.pi/checks.json`) need you
to type `RUN`. So DAVE can read these files freely but cannot quietly rewrite its own rules.

## What has been checked, and what has not

Checked on 2026-11-14:

- The project's 3 tests pass, and the CLI fails on `data/sample.csv` with the error shown above.
- `.pi/guard.jsonc` parses with no problems in DAVE's real guard code. 18 sample calls (the test command,
  `git status`, `git push`, `rm`, `cat .env`, `dave_review`, and others) were decided as the comments say, run
  with nobody to answer so that any "ask" shows as blocked.
- The two extension paths in `.pi/settings.json` resolve from `.pi/` to real files and load with no errors in
  pi 1.5.2's own extension loader.
- The whole walkthrough, including `dave_check`, the stale-evidence refusal and picking the task up from
  `.dave/task.json` in a new session, was replayed through the real `dave.ts` extension on a scratch git copy.

**Not checked:** a live pi session in this folder. The replay drove the extension through a mock of pi's API, so
these are untested: skills, prompt templates and worker definitions loading, `/fix-bug` end to end, the workers
under pi-subagents, and pi actually delivering the after-edit and stop-gate events. Treat those as a worked draft
until you have tried them.
