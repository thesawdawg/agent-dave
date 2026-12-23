# DAVE Core for Pi

Keep a task board across sessions, switch focus without losing your next step, and record what you verified. This public alpha includes Guard as a second Pi extension.

## Try it

Install the alpha from npm, then start Pi from a trusted project.

```sh
pi install npm:pi-dave
```

Run `/dave setup` and select **Guided setup** to walk through Guard, your Pi model, project checks and a first task. Each step is optional. If a task is active, DAVE shows the board and keeps your current focus.

You can also start a task directly.

```text
/dave task start Fix empty search results
/dave task plan Reproduce the empty query and check the fallback
/dave task status
/dave task switch Repair CI --next Add the empty query test
/dave task status
```

Use `/dave task resume <id>` to return to a paused task. Tab completion offers task IDs.

## Setup dashboard

Open `/dave setup` again at any time. The terminal shows up to five choices at once. Scroll with the arrow keys or Page Up and Page Down. Enter opens the selected section. Esc returns to the previous menu with your selection preserved. Reports stay open until you press Enter or Esc.

Opening the dashboard reads local settings without starting services, probing providers or running checks. Each change takes effect when you make it.

| Shortcut | What you can do |
|---|---|
| `/dave setup guided` | Walk through the four first-run steps. Skip any you already completed. |
| `/dave setup status` | Print a read-only summary. Headless sessions get this view automatically. |
| `/dave setup task` | Start a task or view the active one. |
| `/dave setup guard` | Create a personal policy or review the active rules, approval level, reviewer settings and user policy updates. Choose whether to change the level for this session or save it in the indicated policy. |
| `/dave setup models` | Select a model for this session or manage permission for reviewed model file updates. |
| `/dave setup board` | See the board location and default priority, or change the project's soft limit on open tasks. |
| `/dave setup checks` | Review a profile or create a starter for Node or Python. Existing profiles stay intact. |
| `/dave setup skills` | Hide or show a skill in prompts across projects. Hidden skills still run with `/skill:NAME`. |
| `/dave setup integrations` | Configure GitHub read-only access, bind an existing Redmine MCP server by name or clear a selection. |
| `/dave setup config` | Find the installed terminal helpers for credentials, custom endpoints, the Redmine bridge, workers and shared skills. |
| `/dave setup help` | Print the task workflow and data-sharing reminders. |

Integration status reflects saved choices. It does not verify connectivity. A reused server keeps its credentials and permissions. Review the selection before saving. Pi can start enabled servers on reload.

## Plan with questions

For work with several decisions, ask for a visual plan or run `/skill:plan-with-questions` with your idea. DAVE writes one HTML page for the task under `.dave/plans/`, with the plan, its findings and open questions as options you click. Press **Copy my answers**, paste them into the chat, and DAVE updates the same page for the next round. The page works offline, and your choices stay in your browser until you paste them.

## Verification

With an active task, `/dave task check` and the model's `dave_check` tool show the commands for approval before running them with your permissions. Review the project and the programs they invoke first. Headless runs decline checks. Core skips automatic after-edit commands.

For a Node project, a minimal `.pi/checks.json` could contain

```json
{"verify": [{"name": "tests", "argv": ["node", "--test"]}]}
```

Use `/dave task evidence <result>` for manual checks. Git lets DAVE detect changes since verification. Without a working Git fingerprint, DAVE cannot detect stale files. By default `/dave task done` brings a task to review and `/dave task signoff` finishes it.

## Data and permissions

The `dave_task` tool can change your board. Pi includes task context and check results in model conversations. Keep secrets out of both. DAVE saves the board and events under `.dave/` and uses Pi session entries for branch history. Add `.dave/` to your project's ignore rules. Linked worktrees share the main checkout's board by default.

Type `/dave ` and press Tab to browse DAVE commands. Type `/dave guard ` and press Tab to browse Guard commands.

Core uses your existing Pi profile. A project policy replaces your user policy. Run `/dave guard setup` to create a user policy, `/dave guard` to inspect it and `/dave guard test git push` to simulate a decision. A configured judge may contact its endpoint at startup. Guard checks Pi tool calls and cannot sandbox other extensions.

## Configuration

- `/dave task config` shows effective board settings. `/dave setup config` prints the installed paths to optional configuration helpers for Node 22.18 or newer.
- `/dave models check` contacts your configured providers. `/dave models allow`, `update` and `revoke` control changes to model files.
- `/dave skills hide NAME` and `/dave skills show NAME` adjust the skills offered to your model.
- The optional skill installer uses [thesawdawg/agent-skills](https://github.com/thesawdawg/agent-skills) by default. Set `DAVE_SKILLS_SOURCE` to another Git repository URL with the same skill layout when running the skills helper shown by `/dave setup config`. Review the source before installing.
- The integrations helper preserves unrelated settings in `dave.json` and configures native Pi MCP entries. Review access before enabling a server. Pi can connect on reload. If you select the bundled Redmine bridge, follow the printed dependency command before reloading and check it again after updates. Existing MCP servers need no local bridge.
- Worker settings are retained for the development tools. Core does not launch workers or publish pull requests.

Use `pi update --extensions` for npm updates.

## License

[MIT](LICENSE). DAVE is provided as is.
