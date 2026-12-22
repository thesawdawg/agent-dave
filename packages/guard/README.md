# DAVE Guard for Pi

Use Guard alone for Pi tool approvals. DAVE Core already includes this extension. Install one distribution to avoid duplicate copies.

With DAVE Core loaded, use `/dave guard` in place of `/guard` in the examples below.

In a trusted directory, try the unpacked preview with `pi -e /path/to/package`. Run `/guard setup` to review the location and defaults for a user policy. You can decline and keep the fallback that asks before changes. A project's `.pi/guard.jsonc` replaces your user policy in that project.

- `/guard` shows the active policy.
- `/guard test git push` simulates a command without running it.
- `/guard dial` changes the approval level.
- `/guard models` and `/guard judge setup` configure optional model connections. A configured judge can contact its endpoint on startup.
- `/guard policy update` previews changes to your saved template.
- `/guard drill` opens the local practice page. Feedback stays in `guard-drill.jsonl` under the Pi agent directory.

Guard checks calls that Pi sends through its tool hooks. Extensions run with your account permissions and can run code outside those hooks. Review packages and project settings before trusting them.
