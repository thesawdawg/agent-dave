# Skill packs

Skills that are useful on some projects but not on all of them. Every installed skill is listed in DAVE's system
prompt on every request (name, description and path, about 250 characters each), and a small local model reads all of
it every time. These packs live outside `.pi/skills/` so they cost nothing until you ask for them.

| Pack | Skills | Prompt cost when on |
|---|---|---|
| `aws/` | 14: Bedrock, CDK, compute, containers, database, deployment, IAM, observability, serverless, storage, SDK usage, sign-in | about 12,000 characters (roughly 3,000 tokens) |
| `worker/` | 1: `worker-task`, for running DAVE as a sub-agent on a small model. See [worker/README.md](worker/README.md) | about 250 characters |
| `docs-search/` | 1: `docs-search-audit`, for "the agent could not find the docs": corpus, search ranking and coverage checks. See [docs-search/README.md](docs-search/README.md) | about 210 characters |
| `docs-search/` | 1: `docs-search-audit`, for "the agent could not find the docs": corpus, search ranking and coverage checks | about 230 characters |

## Turn a pack on

For one project, add it to that project's `.pi/settings.json` (paths resolve from the `.pi` folder, so `../skill-packs/aws`
from this repository; use the full path from another project):

```json
{ "skills": ["../skill-packs/aws"] }
```

Changes to `.pi/settings.json` need you to type `RUN` (DAVE protects it), then `/reload` in pi. For every project, add the
same line to `~/.pi/agent/settings.json` with the absolute path.

## Turn a pack off, or add your own

Remove the line. To make a pack, put skill folders (each with a `SKILL.md`) in a new folder here and list it the same way.
Roughly: keep in `.pi/skills/` only what the project needs on most requests.
