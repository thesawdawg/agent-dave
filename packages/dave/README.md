# DAVE Core for Pi

Keep a task board across sessions, switch focus without losing your next step, and record what you verified. This is a local alpha preview.

## Try it

From a trusted project, run `pi -e /absolute/path/to/unpacked/package` and enter `/dave setup`. You can skip setup and use the commands directly.

```text
/dave start Fix empty search results
/dave plan Reproduce the empty query and check the fallback
/dave status
/dave switch Repair CI --next Add the empty query test
/dave status
```

Use `/dave resume <id>` to return to a paused task. Tab completion offers task IDs.

## Verification

With an active task, `/dave check` and the model's `dave_check` tool show the commands for approval before running them with your permissions. Review the project and the programs they invoke first. Headless runs decline checks. Core skips automatic after-edit commands.

For a Node project, a minimal `.pi/checks.json` could contain

```json
{"verify": [{"name": "tests", "argv": ["node", "--test"]}]}
```

Use `/dave evidence <result>` for manual checks. Git lets DAVE detect changes since verification. Without a working Git fingerprint, DAVE cannot detect stale files. By default `/dave done` brings a task to review and `/dave signoff` finishes it.

## Data and permissions

The `dave_task` tool can change your board. Pi includes task context and check results in model conversations. Keep secrets out of both. DAVE saves the board and events under `.dave/` and uses Pi session entries for branch history. Add `.dave/` to your project's ignore rules. Linked worktrees share the main checkout's board by default.

Core uses your existing Pi configuration. It does not install Guard, manage models, launch workers, connect external accounts or configure MCP. Run `/dave config` for board settings. For npm installations, use `pi update --extensions` to update.
