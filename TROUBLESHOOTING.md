# Troubleshooting

Quick fixes for the things that most often go wrong with setup and with DAVE.

## Getting started

| What you see | Fix |
|---|---|
| `git clone` fails or hangs | The network may be down. Check it, or download the repo as a ZIP from GitHub, extract it, open a terminal in that folder, and run setup. |
| `./setup.sh: Permission denied` | Run `bash setup.sh` instead. |
| Windows: *running scripts is disabled on this system* | Start setup with `powershell -ExecutionPolicy Bypass -File setup.ps1`. That changes nothing permanently. |
| setup says this machine is missing `curl`, `tar` or `xz` | Those need an administrator to install (Ubuntu: `sudo apt install curl tar xz-utils`). |
| setup says *the endpoint didn't accept that key* | Type it again; it's easy to miss a character. Still failing? Make a new key in your model service. |
| setup says *no model list found there* | Check the model address, including `https://`. |
| `pi: command not found` right after setup | That terminal was open before pi was installed. Open a new terminal (VS Code's is fine), or run `source ~/.bashrc`. On Windows, if VS Code was already open during setup, close every VS Code window and open the folder again. |
| setup says *VS Code isn't installed* (Linux) | Installing it needs an administrator: `sudo snap install code --classic` on Ubuntu, or the .deb or .rpm from code.visualstudio.com. Then run setup again, or open the folder with `code ~/agent-dave`. |
| VS Code looks different, or your extensions are gone | Setup opens this folder in its own VS Code profile, DAVE, which has no extensions. Your own profile is untouched: switch with the gear icon (bottom left) > Profiles. |
| VS Code's chat or Copilot is missing in this folder | On purpose: `.vscode/settings.json` turns them off so DAVE is the only AI here. Delete its two chat lines to bring them back. |
| setup didn't open VS Code | Open it yourself: `code ~/agent-dave`, or File > Open Folder in VS Code. Over SSH, setup doesn't try. |

## Starting DAVE

| What you see | Fix |
|---|---|
| DAVE doesn't know he's DAVE, or `/mcp` shows nothing | You started pi outside the `agent-dave` folder (not needed if you used `install.sh`, which loads DAVE in every folder), or said no to trust. Quit (Ctrl + C twice), `cd` into `agent-dave`, run `pi` again and say yes. Already said no? Type `/trust` in pi, then restart it. |
| *No API key* or *401* errors in pi | The saved key is wrong or was removed. Quit pi, run `./setup.sh` again and re-enter the key. |
| Answers are very slow | A shared or large model can be slow. Give it a moment. If it stalls, press Esc and ask again, or try another model with `/model`. |
| DAVE seems confused after a long session | Start fresh with `/new`, or shrink the conversation with `/compact`. |

### `Tool "dave_task" conflicts with …` when pi starts (or pi exits right away)

Two copies of DAVE are in reach: the one installed for your account (`install.sh`, in `~/.pi/agent/dave`, or a clone you ran `setup.sh --user` in) and a folder with its own `.pi/extensions/` (a clone of this repo, the example project). pi refuses a second extension that registers the same tool name, prints one error per tool, and in `pi -p` or RPC runs it exits with code 1. DAVE's commands then don't show up.

**From the release after v0.2.0 on, this no longer happens:** the first copy pi loads (the folder's own) runs, and the other stands aside with one line, "DAVE (dave) is already loaded from …". An **older installed copy** doesn't have that yet, so it still collides until you update it:

- **Update the installed copy:** `/dave upgrade`, or `./setup.sh --update` in `~/.pi/agent/dave`, once a release newer than v0.2.0 exists. Until then, `cd ~/.pi/agent/dave && git pull` on the branch you want.
- **Or use one copy only:** run `./setup.sh --user` from the clone you work in (it installs that clone, so there is one copy), or `pi list` and then `pi remove <the other path>`.
- **Or skip DAVE for one run:** `pi -ne` starts without extensions.

## Skills, drones and upgrades

| What you see | Fix |
|---|---|
| Your skill never fires | The description needs to say *when* to use it. Fix it, then start a new session (`/new`). To force it: `/skill:my-skill`. |
| Your skill doesn't show up at all, or pi says *description is required* | The `description` is empty, or `name` doesn't match the folder name. Both are in the `---` block at the top of SKILL.md. |
| `/mcp` shows **dave-redmine** as failed | Run `./setup.sh` again; it installs the connector's packages. Check that `DAVE_REDMINE_API_KEY` is set in the shell that started pi. |
| *fetch: failed: spawn uvx ENOENT* | pi can't find uv. Quit pi, run `./setup.sh` again (it puts `uvx` next to pi), then start pi. |
| `/mcp` shows **fetch** as failed for another reason | Usually there's no internet. Skip the web step. |
| `pi install` fails | The network may be down. Check it, run the install again, then restart pi. |
| pi asks *guard · DAVE wants to …* | That's the safety interlock doing its job. Pick **Yes, once**, **Yes, for the rest of this session**, or **No**. To pause it: `/guard off`. |
| pi shows a red *guard · STOP* card about `.pi/guard.jsonc`, `.pi/extensions` or `~/.pi/agent` | Those are the guard's own files, so they change only when you type `RUN`. Do that only if you asked DAVE for the change. The protection is built in, so `/guard off` doesn't skip it. |
| The guard blocks reading `~/.ssh`, `.env` or a `.pem` file, even with the guard off | Secrets are on a built-in list that DAVE can never read or change, so it can't send them to a model. Copy what DAVE needs into an ordinary file yourself. |
| DAVE says *guard: DAVE may not …* | A `never` rule in `.pi/guard.jsonc` blocked it; the message says which rule. Do that step yourself, or change the rule. |
| pi warns *.pi/guard.jsonc has a mistake* | It names the line. Usually a missing comma or quote; VS Code underlines it in red. Until it's fixed, the guard asks before every change. |
| The guard says *longer than the judge's context*, or setup warns about the judge's context | <a id="the-judges-context-is-too-small"></a>**The judge's context is too small.** Ollama loads models with 4096 tokens unless the model sets `num_ctx`, and the judge's API can't change it per call. Make a copy with more room: save `FROM clef:27b` and `PARAMETER num_ctx 16384` (two lines) as `Modelfile.judge`, run `ollama create clef-16k -f Modelfile.judge`, then pick `clef-16k` in `/guard judge setup`. It reuses the same weights, so it takes almost no extra disk; it does use a little more memory. `ollama ps` shows the context it loaded with. |
| The guard says *couldn't reach the judge* or *took longer than* | The judge is optional. Run `/guard judge` to see its address and test it; `/guard judge setup` changes it. Check that Ollama is running and `ollama list` shows the model. If it says *to load*, the model is still loading: raise `judge.coldStartMs` in `.pi/guard.jsonc` (30000 by default). Until it answers, `ifUnavailable` decides (ask by default). `/guard judge off` disconnects it. |
| pi says *guard · STOP. This could …* after you said yes | That's the last look: the command is on the guard's short list of catastrophic commands. Read what it would do. To run it anyway, choose *I understand the risk* and type `RUN`. |
| A rule you added doesn't seem to work | In pi, run `/guard test <the command>` to see which rule decides it. An earlier rule may match first: move yours above it. |
| pi shows an error after you edit an extension | Undo in VS Code (Ctrl + Z) and save, then `/reload`. Or restore the file with `git checkout -- <file>`. |
