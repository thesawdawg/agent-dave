# DAVE Core for Pi

Keep a task board across sessions, switch focus without losing your next step, and record what you verified. Guard is included as a second Pi extension. This is a local alpha preview.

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

Core uses your existing Pi profile. A project policy replaces your user policy. Run `/guard setup` to create a user policy, `/guard` to inspect it and `/guard test git push` to simulate a decision. A configured judge may contact its endpoint at startup. Guard checks Pi tool calls and cannot sandbox other extensions.

## Configuration

- `/dave config` shows effective board settings. `/dave setup config` prints the installed paths to optional configuration helpers for Node 22.18 or newer.
- `/dave models check` contacts your configured providers. `/dave models allow`, `update` and `revoke` control changes to model files.
- `/dave skills hide NAME` and `/dave skills show NAME` adjust the skills offered to your model.
- The integrations helper preserves unrelated settings in `dave.json` and configures native Pi MCP entries. Review access before enabling a server. Pi can connect on reload. If you select the bundled Redmine bridge, follow the printed dependency command before reloading and check it again after updates. Existing MCP servers need no local bridge.
- Worker settings are retained for the development tools. Core does not launch workers or publish pull requests.

Use `pi update --extensions` for npm updates. You only need the separate Guard distribution if you want Guard without the board.
