# Build your own DAVE

## 1. Get DAVE

Follow [the Pi package instructions](../README.md#pi-packages). Core uses your existing Pi models. To add an endpoint, run `/dave setup config` and use the printed model configuration command in your terminal. From a development checkout the equivalent is `node scripts/connect.mjs --reconfigure`.

## 2. Pick a brain

### Option A: a model on your own computer, with Ollama

Nothing leaves your computer, and there's no key to manage. You need a computer with a recent graphics card or plenty of memory, and a model that supports tool calling (DAVE needs tools to do anything).

1. Install [Ollama](https://docs.ollama.com/quickstart):
   - Windows (PowerShell): `irm https://ollama.com/install.ps1 | iex`
   - macOS and Linux: see [ollama.com/download](https://ollama.com/download)
2. Download a model:
   ```bash
   ollama pull lfm3:latest
   ```
3. Run setup. When it asks:
   - **Model endpoint address:** press Enter to accept `http://localhost:11434`
   - **Key:** press Enter (Ollama doesn't check it; setup fills in a placeholder)
4. Point DAVE at that model. In VS Code, open `.pi/settings.json` and change `defaultModel` to the model you pulled:
   ```json
   {
     "defaultProvider": "endpoint",
     "defaultModel": "lfm3:latest",
     "defaultThinkingLevel": "low"
   }
   ```
   Setup warns you when `defaultModel` isn't one of the models it found. Inside pi, `/model` lists them too.

Ollama can also start pi with a model directly: `ollama launch pi --model lfm3:latest` (see [Pi on Ollama](https://docs.ollama.com/integrations/pi)). Inside this repo, setup plus `.pi/settings.json` does the same job and keeps DAVE's settings.

### Option B: any OpenAI-compatible endpoint

Setup works with any OpenAI-compatible endpoint: Open WebUI, LiteLLM, vLLM, or a hosted provider. Give it the address and key; it looks for the model list at `/api/models`, then `/v1/models`, and saves the connection in `~/.pi/agent/models.json`, readable only by you. Then set `defaultModel` as in option A.

To skip the questions, set `DAVE_MODEL_URL` and `DAVE_MODEL_API_KEY` before running setup.

pi also supports many hosted providers directly. See [pi's provider docs](https://pi.dev/docs/latest).

## 3. Start DAVE

Start Pi in a trusted project. Run `/model` to choose your model, `/guard setup` to configure approvals and `/dave setup` to start your first task.

Something not working? See [TROUBLESHOOTING.md](../TROUBLESHOOTING.md).

## 4. Make DAVE yours

Change him one part at a time:

| Part | What to change | File |
|---|---|---|
| ID badge | Rename him, give him a role from your work, add your rules | `AGENTS.md` |
| Instruction manuals | Write a skill for a task you repeat. [skill-designer.md](skill-designer.md) walks you through it in about 20 minutes | `.pi/skills/<name>/SKILL.md` |
| Drone | Connect the MCP servers you need, and remove the ones you don't | `.pi/mcp.json` |
| Upgrade module | Ask DAVE to write an extension, then `/reload` | `.pi/extensions/*.ts` |
| Safety interlock | Set how much he does without asking, and add your own rules | `.pi/guard.jsonc` |
| Fleet antenna | Add worker DAVEs for jobs that split into parts (`pi install npm:pi-subagents`) | `.pi/agents/*.md` |

More to read:

- [resources.md](resources.md): pi's docs, the Agent Skills spec.
- [pi-cli-reference.md](pi-cli-reference.md): every `pi` command and option.

## 5. Keep it safe

- Only install skills, extensions and packages you've read. They can tell DAVE to run commands or change files.
- Keep student, patron and other private records out of any AI tool your institution hasn't approved for them.
- Use git as your undo button: commit before you let DAVE change a lot of files.
- On a shared computer, remove your key when you're done: use the printed `connect.mjs` path with `--forget-key`.
