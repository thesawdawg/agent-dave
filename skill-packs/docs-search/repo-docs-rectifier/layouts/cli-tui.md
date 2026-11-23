# Layout: CLI or TUI app

Roles: README (entry, install, 5-minute start) | user guide | reference | troubleshooting |
agent reference and `llms.txt` (if the app has an assistant or is driven by agents).

Reference must cover: every subcommand and flag with an example; every config key with type,
default and whether it needs a restart; env vars; state and file locations; exit codes; every
TUI view with its hotkeys and the modal screens; themes or display options.
Guide: first run, the main workflows, what each view is for.
Troubleshooting: real error text -> cause -> fix.
Ships: docs go inside the package (for example a `site/` folder) so `--search` or the
built-in assistant can read them after a normal install.
