# Skills: where they come from and what the model is told

Pi lists every installed skill (name and description) in the system prompt on every request. With about 25 skills that is
14 KB, the biggest part of the prompt, so DAVE keeps the list short and keeps one copy of each skill.

## One copy, installed into one folder

DAVE no longer carries copies of the general skills. They live in
[thesawdawg/agent-skills](https://github.com/thesawdawg/agent-skills), and `skills.json` says which ones DAVE recommends:

| Group | Skills | Installed by |
|---|---|---|
| `recommended` | accessibility-audit, code-review, dependabot-validator, dogfood, memory, ollama-delegate, pr-grill-me, rest-graphql-debug, system-one | `node scripts/skills.mjs install` after approval |
| `extras` | commit-documentor, cloudflare-temporary-deploy | `node scripts/skills.mjs install extras` |
| `planning` | ideator, constructor, datasecurer, app-design | `node scripts/skills.mjs install planning` |

They are installed as plain folders (a shallow `git clone` of agent-skills, then a copy; no symlinks, no `npx`) into the shared Agent Skills
folder, **`~/.agents/skills`**, which pi and other agents read. Skills stay there whether or not DAVE shows them to the model: you
choose that with `/dave skills` (below). What stays in this repo is DAVE's own: `skills/dave`, `.pi/skills/coding-task`,
`.pi/skills/plan-with-questions` (one live page per task with the plan, open questions and decisions; your choices build the answer you paste back) and
`.pi/skills/android-files`, as real files, so the repo works as cloned.

### Where a skill can be, and what pi does

| Where | Result |
|---|---|
| `~/.agents/skills/X` (real folder) | DAVE's home for it. pi and other agents see it. |
| `~/.pi/agent/skills/X` as a link to the shared one | Fine: pi lists it once, no warning. |
| `~/.pi/agent/skills/X` as the only real copy | Fine too; DAVE leaves it. |
| A real copy in both | pi would list it twice; the precheck offers to remove the one in `~/.pi/agent/skills` if they are identical, and leaves them alone if they differ |
| A copy of a skill DAVE bundles (for example your own `dave`) | pi lists the first copy it finds, and a copy in `~/.agents/skills` beats the bundled one **silently**. DAVE puts the bundled one back in the prompt's list on every request, and the precheck offers to remove the extra copy (so `/skill:dave` loads the bundled one too) |

### Installed, but not loaded automatically

| | Hidden (`/dave skills hide X`) | Slash-only (`disable-model-invocation: true`) |
|---|---|---|
| In the prompt's skill list | no | no |
| `/skill:X` still runs it | yes | yes |
| Stored in | `dave.json`, by name | the skill's own `SKILL.md` |
| Affects other agents | no | yes |
| Survives updating the skill | yes | no |

Use **hide**. Moving or installing never changes either.

### The precheck

Before installing, `skills.mjs` looks at both folders and reports what it found. `node scripts/skills.mjs check` shows it without changing
anything.

- **Missing** recommended skills are installed after a yes.
- **Removing extra copies** (the two cases above) is a separate question with default **No**. `DAVE_CONSOLIDATE_SKILLS=yes` answers it
  without a terminal. Nothing is ever moved, and nothing is removed from `~/.agents/skills` except a copy of a skill DAVE bundles.
- Two different copies of one skill, or a broken link, are left alone and listed.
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
