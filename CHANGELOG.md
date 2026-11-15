# Changelog

All notable changes to DAVE. Versions follow [semver](https://semver.org); commits follow [Conventional Commits](https://www.conventionalcommits.org).

## [0.2.0] - 2026-11-15

DAVE can now be installed for your whole account with one command, kept up to date from inside pi, and its output is readable.

**What it means for you.** Run the install line once and DAVE works in every project folder, not just this repo; a default safety policy and your instructions file are placed only if you don't already have them. `/guard` and `/dave` now print organised, colour-coded cards instead of raw text, with words and symbols so nothing depends on colour. Running setup again keeps the model connection you already saved. DAVE now has real versions: `/dave version` tells you whether GitHub has something newer and what changed, and `/dave upgrade` installs it after asking.

**If you already cloned DAVE.** Run `./setup.sh` once to turn on the commit-message check. Nothing else needs changing.

### Features

- **dave:** /dave version and /dave upgrade; installs follow release tags (3cf0a2e)
- semver release script and Conventional Commits check (5d83476)
- **setup:** keep a saved model connection instead of asking again (ec36527)
- **dave:** /dave as cards; checklist O1-O10 and roadmap #32 (d9210f9)
- **guard:** /guard output as colour-coded cards instead of raw text (e9d9c2f)
- user-level install (install.sh, setup.sh --user/--update/--uninstall, default policy) (aeeca93)

### Fixes

- **setup:** set a default model for a user-level install instead of reading the repo's settings (94bb3eb)

Also 3 documentation, test or maintenance changes.

## [0.1.0] - 2026-11-15

The first packaged version: DAVE's extensions (the task board with its checks and gates, and the safety guard) and the `dave` orchestrator skill, installable into pi as one package. The guard's reviewer model, judge and audit log are per-user settings (`/guard models`): a model can never approve its own session, a stricter answer always wins, and every model or judge decision is logged. A folder with no `.pi/guard.jsonc` uses `~/.pi/agent/guard.jsonc`.

A project's `.pi/guard.jsonc` no longer sets the explainer model or a judge address; those are per-user now, and the old entries are ignored with a notice.
