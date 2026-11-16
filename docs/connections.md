# Model connections: check, tag and keep them accurate

DAVE can check every model connection in `~/.pi/agent/models.json`: does each model still exist on its server, what can it do, and what
is it for. With your permission it also fixes the lists and the default model. **It never edits those files without being allowed,
and it backs both up first.**

## The permission

Setup asks once (setup step 7): *May I edit those two files (settings.json and models.json)?* The default is **No**. Without a terminal setup asks
nothing and records nothing; `DAVE_ALLOW_CONFIG_EDITS=yes` answers it for scripts. The answer lives in
`~/.pi/agent/dave-connections.json`, with the list of providers DAVE created (`managed`, always including `endpoint`).

```bash
node scripts/connections.mjs allow     # give the permission later
node scripts/connections.mjs revoke    # take it back
```

## Commands

| Where | What |
|---|---|
| `node scripts/connections.mjs check [--probe]` | Read-only report on every provider. Writes nothing, needs no permission |
| `node scripts/connections.mjs update [--probe] [--dry-run] [--yes]` | Shows the changes, asks, backs up, then writes |
| `/dave models check`, `update`, `allow`, `revoke` | The same inside pi (`update` asks with a confirm card) |

`--probe` also sends every model a one-token chat request and tests decision models against `/v1/systemone`. It is slower and sends real
requests, so it is off by default. Without it, capabilities come from the server's model list and, on Ollama-style servers, `/api/show`.

## Tags

pi sends a model's `id` to the API exactly as written, so **ids are never changed**. The tag goes at the front of the display `name`
(pi also matches `name` in `--model` patterns):

| Tag | Meaning | How DAVE knows |
|---|---|---|
| `[agent]` | Chat model that can call tools | The server reports a tools capability |
| `[chat]` | Chat only | Anything else that chats; a server that reports nothing gets this, never `[agent]` |
| `[vision]`, `[reasoning]` | Reads images, thinks | Reported capability; joined with a dot, such as `[agent·vision·reasoning]` |
| `[decision-s1]` | A System One decision model (Clef) | The `decision` capability, a `clef` name, or a passing `--probe` |
| `[decision]` | Any other decision or classifier model | A `jev` or `decision` name |

A decision model is never also a chat model, and **never becomes the default**. Embedding models are removed from the chat list.
A name you wrote yourself is kept as it is; only names DAVE tagged before are re-tagged.

## What an update changes

- **Providers DAVE created** (`managed`): models gone from the server are removed, new ones are added, tags and capabilities
  (`reasoning`, image input, context size) are filled in. Keys DAVE doesn't know are kept, and it never sets `reasoning` back to false.
- **Other providers** (for example `ollama` written by another tool): reported on only. `scripts/connections.mjs update` asks per
  provider, for that run only; `/dave models update` never edits them.
- **`settings.json`**: if the default model is missing from its provider's list or is a decision model, it moves to a chat model
  (an `[agent]` on the same provider first). With no default and a decision model present, one is set so pi can't pick the decision model.
  A default on a provider that isn't in `models.json` (a built-in one) is left alone. `enabledModels` is never touched.
- Every write first copies the file to `<file>.dave-backup-<time>` (mode 600; the newest five are kept). A second run changes nothing.

A provider whose key is a `!command` is not checked (DAVE doesn't run commands from your config); one that can't be reached is
reported and left alone.

## Limits

- `[agent]` needs the server to report tools. Open WebUI and Ollama usually do; a plain OpenAI-compatible list does not, so those models show as `[chat]`.
- Purposes such as `[fast]` or `[code]` can't be detected and aren't offered. Name those models yourself.
- Pi's own classifier types (`typesafe-system-one`, `llama-cpp-classify`) are not used here; the tags only mark decision models so they aren't chosen as chat models.
