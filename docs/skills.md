# Skills: where they come from and what the model is told

Pi lists every installed skill (name and description) in the system prompt on every request. With about 25 skills that is
14 KB, the biggest part of the prompt, so DAVE keeps the list short and keeps one copy of each skill.

## One copy, installed into one folder

DAVE no longer carries copies of the general skills. They live in
[thesawdawg/agent-skills](https://github.com/thesawdawg/agent-skills), and `skills.json` says which ones DAVE recommends:

| Group | Skills | Installed by |
|---|---|---|
| `recommended` | accessibility-audit, code-review, dependabot-validator, dogfood, memory, ollama-delegate, pr-grill-me, rest-graphql-debug, system-one | `setup.sh` step 8, after asking |
| `extras` | commit-documentor, cloudflare-temporary-deploy | `node scripts/skills.mjs install extras` |
| `planning` | ideator, constructor, datasecurer, app-design | `node scripts/skills.mjs install planning` |

They are installed as plain folders (a shallow `git clone` of agent-skills, then a copy; no symlinks, no `npx`) into
**`~/.pi/agent/skills`** only. What stays in this repo is DAVE's own: `skills/dave`, `.pi/skills/coding-task` and
`.pi/skills/android-files`, as real files, so the repo works as cloned.

### The precheck

Before installing, `skills.mjs` looks at the two folders pi reads for every project, `~/.pi/agent/skills` and `~/.agents/skills`, and
reports for each DAVE skill: installed, missing, in the wrong place (a link, or only in `~/.agents/skills`), in both places, or
a copy of a skill DAVE bundles itself (which only causes a name clash). `node scripts/skills.mjs check` shows it without changing
anything.

- **Missing** ones are installed after a yes.
- **Tidying** (moving a skill into `~/.pi/agent/skills`, replacing a link with the real folder, removing a duplicate from
  `~/.agents/skills`) is a separate question with default **No**, because `~/.agents/skills` is shared with other agents.
  `DAVE_CONSOLIDATE_SKILLS=yes` answers it without a terminal.
- A skill you **hid** from the model (`/dave skills hide`) or set to slash-only (`disable-model-invocation: true`) is never moved:
  it stays where it is and is listed as waiting for your decision.
- Two different copies of one skill, one in each folder, are left alone and listed.
- `node scripts/skills.mjs update` replaces the installed ones with the newest copies (after asking; local edits are lost).

## Hide a skill from the model, keep it installed

```
/dave skills                 what is listed, how big each entry is, what is hidden
/dave skills hide web-pentest flask-tests
/dave skills show web-pentest
```

A hidden skill is left out of the prompt's list, so the model does not pick it on its own; `/skill:web-pentest` still runs it.
The choice is saved in `~/.pi/agent/dave.json` (`skills.hide`). No skill file is edited, an update cannot undo it, and other
agents sharing `~/.agents/skills` are not affected. It takes effect from the next prompt.
