---
name: plan-with-questions
description: Keep one live HTML page per task with the current plan, findings, decisions and open questions as clickable options that build an answer to paste back; update it after every reply. Use when a task has several decisions, or the user asks for a visual or interactive plan. Not for small fixes or a single question.
---

# Plan with questions

One page per task, updated in rounds: you write the plan and questions, the user picks options and pastes one block of answers, you update the same page.
You can read the page's file but not what the user clicked. Their choices reach you only through the pasted answers.

## Start or resume

1. Look for a page for this task: the task board, then `.dave/plans/`. If there is one, read its JSON and continue from its round. The task board is the record; if the two disagree, tell the user.
2. Otherwise read the code, docs and notes the request touches. Find what exists, what is new, and what could go wrong.
3. Copy `templates/plan-page.html` from this skill's folder to `.dave/plans/<short-name>.html` in the project, and note its path on the task with `dave_task`.

Do not change project code until the user's answers say to start.

## Fill in the page

Change only the JSON inside `<script type="application/json" id="plan">`. Leave the HTML, CSS and code alone.
Write `<` as `\u003c`. All values are shown as plain text, so HTML and Markdown do not work.
Leave out secrets and private data. Mark assumptions and invented examples as such.

| Key | What goes in it |
|---|---|
| `id` | A short unique name for the task. Never change it: saved choices belong to it. |
| `round` | 1 at first. Add 1 every time you update the page after an answer. |
| `title`, `summary` | The proposal in one line, then two or three plain sentences. |
| `news` | What changed this round, as short sentences. Replace it each round. |
| `info` | Findings the user should know and need not answer: `title`, `text`. |
| `steps` | The walkthrough, one entry per stage: `name`, `see` (what the user sees), `behind` (what happens), `today` (what already exists), `risk` (what it can affect). |
| `changes` | What gets built or changed: `title`, `text`. |
| `limits` | What may be touched and on what terms: `kind`, `covers`, `rule`. |
| `gaps` | Problems to fix first, each found in the code: `title`, `text`. |
| `order` | Stages of work, each usable alone: `title`, `text`. |
| `questions` | What is still open, see below. May be empty (`[]`). |
| `decided` | What is settled: `id`, `ask`, `answer`, `round`. The user can tick one to reopen it. |

Only `id`, `title` and `questions` are required. A missing section is not shown.

## Write good questions

- Answer from the code whatever the code can answer. Only real choices become questions, and each answer must change what you build.
- Keep seven or fewer open at once, most important first.
- Give each an `id`, a short word that stays the same for the whole task. Never use an old `id` for a different question.
- Give two to four `options`, each with a `label` that makes sense alone in the pasted answer and a `note` with the trade-off.
- `type` is `one` (default), `many` or `text`. A `text` question has no options.
- Set `recommended` to the exact label you would pick (a list for `many`). It starts selected. Leave it out when you have no honest preference, or when the choice is risky or hard to undo: it then shows as not answered.
- While planning, end with a question on what to do next, such as start on the first stage or revise the plan.

## Hand over a round

Open the page yourself if you can and check that it shows the plan and not an error. Say so if you could not.
Reply briefly: the file's full path, what changed, the choices that matter most and what you recommend.
Ask the user to press **Copy my answers** and paste the result, or to say "go with your recommendations". Then wait.
The page refreshes when the user returns to its tab. If it is beside the chat, they press **Check for updates**.

## When answers come back

1. Match each line by the `[id]` at its start. If the pasted round is older than the page's, say so and check anything that no longer fits.
2. Read the page again before editing it. Move each answered question from `questions` to `decided`, in the user's words, with the round.
3. Leave `not answered yet` questions open. Never fill one in yourself. "Go with your recommendations" does not cover a question that has none.
4. For `Reopen` lines, move the question back to `questions` with the same `id` and fresh options, and say what depends on it.
5. Update the plan to match, add questions the answers raised, and remove those that no longer matter, saying so in `news`. Raise a conflict between answers before building.
6. Add 1 to `round`, record the decisions with `dave_task`, and hand over again if anything is open. Then do what the answers say.

Answers given in plain chat count too: put them on the page the same way.
While building, update the page when a stage finishes or a new decision comes up, not for every small step.
The answers settle the design only. Commits, pushes, deployments and other guarded actions still need their own approval.
