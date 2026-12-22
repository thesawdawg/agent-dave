# Troubleshooting

Quick fixes for the things that most often go wrong with setup and with DAVE.

## Getting started

| What you see | Fix |
|---|---|
| Pi cannot find DAVE | Run `pi list` and check the unpacked package path. See [Pi packages](README.md#pi-packages). |
| Guard asks about every change | Run `/dave guard setup` to create a user policy or fix the policy shown by `/dave guard`. |
| setup says *the endpoint didn't accept that key* | Type it again; it's easy to miss a character. Still failing? Make a new key in your model service. |
| setup says *no model list found there* | Check the model address, including `https://`. |
| Pi is missing | Install Pi separately and reopen the terminal. |
| Model authentication fails | See `/dave setup config` for the endpoint helper and run it with `--reconfigure`. |
| Answers are very slow | A shared or large model can be slow. Give it a moment. If it stalls, press Esc and ask again, or try another model with `/model`. |
| DAVE seems confused after a long session | Start fresh with `/new`, or shrink the conversation with `/compact`. |

### `Tool "dave_task" conflicts with …` when pi starts (or pi exits right away)

Check `pi list` for duplicate installations. Core already includes Guard. Keep one package source or try a single unpacked package with `pi --no-extensions -e /path/to/package`.

## Skills, drones and upgrades

| What you see | Fix |
|---|---|
| Your skill never fires | The description needs to say *when* to use it. Fix it, then start a new session (`/new`). To force it: `/skill:my-skill`. |
| Your skill doesn't show up at all, or pi says *description is required* | The `description` is empty, or `name` doesn't match the folder name. Both are in the `---` block at the top of SKILL.md. |
| `/mcp` shows **dave-redmine** as failed | Check the bridge dependencies in [the connector guide](mcp/redmine/README.md). Check that `DAVE_REDMINE_API_KEY` is set in the shell that started pi. |
| *fetch: failed: spawn uvx ENOENT* | pi can't find uv. Check your uv installation and PATH, then restart Pi. |
| `/mcp` shows **fetch** as failed for another reason | Usually there's no internet. Skip the web step. |
| `pi install` fails | The network may be down. Check it, run the install again, then restart pi. |
| pi asks *guard · DAVE wants to …* | That's the safety interlock doing its job. Pick **Yes, once**, **Yes, for the rest of this session**, or **No**. To pause it: `/dave guard off`. |
| pi shows a red *guard · STOP* card about `.pi/guard.jsonc`, `.pi/extensions` or `~/.pi/agent` | Those are the guard's own files, so they change only when you type `RUN`. Do that only if you asked DAVE for the change. The protection is built in, so `/dave guard off` doesn't skip it. |
| The guard blocks reading `~/.ssh`, `.env` or a `.pem` file, even with the guard off | Secrets are on a built-in list that DAVE can never read or change, so it can't send them to a model. Copy what DAVE needs into an ordinary file yourself. |
| DAVE says *guard: DAVE may not …* | A `never` rule in `.pi/guard.jsonc` blocked it; the message says which rule. Do that step yourself, or change the rule. |
| pi warns *.pi/guard.jsonc has a mistake* | It names the line. Usually a missing comma or quote; VS Code underlines it in red. Until it's fixed, the guard asks before every change. |
| The guard says *longer than the judge's context*, or setup warns about the judge's context | <a id="the-judges-context-is-too-small"></a>**The judge's context is too small.** Ollama loads models with 4096 tokens unless the model sets `num_ctx`, and the judge's API can't change it per call. Make a copy with more room: save `FROM clef:27b` and `PARAMETER num_ctx 16384` (two lines) as `Modelfile.judge`, run `ollama create clef-16k -f Modelfile.judge`, then pick `clef-16k` in `/dave guard judge setup`. It reuses the same weights, so it takes almost no extra disk; it does use a little more memory. `ollama ps` shows the context it loaded with. |
| The guard says *couldn't reach the judge* or *took longer than* | The judge is optional. Run `/dave guard judge` to see its address and test it; `/dave guard judge setup` changes it. Check that Ollama is running and `ollama list` shows the model. If it says *to load*, the model is still loading: raise `judge.coldStartMs` in `.pi/guard.jsonc` (30000 by default). Until it answers, `ifUnavailable` decides (ask by default). `/dave guard judge off` disconnects it. |
| pi says *guard · STOP. This could …* after you said yes | That's the last look: the command is on the guard's short list of catastrophic commands. Read what it would do. To run it anyway, choose *I understand the risk* and type `RUN`. |
| A rule you added doesn't seem to work | In pi, run `/dave guard test <the command>` to see which rule decides it. An earlier rule may match first: move yours above it. |
| pi shows an error after you edit an extension | Undo in VS Code (Ctrl + Z) and save, then `/reload`. Or restore the file with `git checkout -- <file>`. |
