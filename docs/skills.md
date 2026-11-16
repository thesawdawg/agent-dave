# Skills: where they come from and what the model is told

Pi lists every installed skill (name and description) in the system prompt on every request. With about 25 skills that is
14 KB, the biggest part of the prompt, so DAVE keeps the list short and keeps one copy of each skill.

## One copy, installed from one place

DAVE no longer carries copies of the general skills. They live in
[thesawdawg/agent-skills](https://github.com/thesawdawg/agent-skills), and `skills.json` says which ones DAVE recommends:

| Group | Skills | Installed by |
|---|---|---|
| `recommended` | accessibility-audit, code-review, dependabot-validator, dogfood, memory, ollama-delegate, pr-grill-me, rest-graphql-debug, system-one | `setup.sh` step 7c, after asking |
| `extras` | commit-documentor, cloudflare-temporary-deploy | `node scripts/skills.mjs install extras` |
| `planning` | ideator, constructor, datasecurer, app-design | `node scripts/skills.mjs install planning` |

`node scripts/skills.mjs check` shows what is installed. Installing runs `npx skills@1.6.0 add thesawdawg/agent-skills -g --skill …
--copy`, which adds folders to `~/.agents/skills`; it asks first and never changes a skill that is already there. To update them
later, use that same installer (`npx skills@1.6.0 update -g`). What stays in this repo is only DAVE's own: `skills/dave`,
`.pi/skills/coding-task` and `.pi/skills/android-files`. Those are bundled in the repo as real files (no symlinks, nothing
reached outside the folder), so the repo works as cloned; the installed general skills are an addition, not a requirement.

## Hide a skill from the model, keep it installed

```
/dave skills                 what is listed, how big each entry is, what is hidden
/dave skills hide web-pentest flask-tests
/dave skills show web-pentest
```

A hidden skill is left out of the prompt's list, so the model does not pick it on its own; `/skill:web-pentest` still runs it.
The choice is saved in `~/.pi/agent/dave.json` (`skills.hide`). No skill file is edited, an update cannot undo it, and other
agents sharing `~/.agents/skills` are not affected. It takes effect from the next prompt.
