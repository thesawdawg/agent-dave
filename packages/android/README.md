# DAVE on Android for Pi

Run Pi on an Android phone in [Termux](https://termux.dev/), with a model on the phone or any OpenAI-compatible endpoint. DAVE's file tools reach Termux home and one shared folder you choose. On a computer this package does nothing.

This is an early alpha.

## Set up

1. Install Termux from [F-Droid or GitHub](https://github.com/termux/termux-app#installation), not Google Play.
2. In Termux, install Node 22.19 or newer and curl with `pkg install nodejs curl`, then install [Pi](https://pi.dev).
3. Install the packages, then start Pi.

   ```sh
   pi install npm:pi-dave
   pi install npm:pi-dave-android
   pi
   ```

4. In Pi, run `/dave android setup`. It takes over the terminal, asks which model to use, installs what is missing with `pkg`, asks for files access and returns to Pi.

`pi-dave` adds the task board and Guard, which asks before risky actions. This package also works without it, but then nothing asks before a delete once you turn deleting on.

## Use

| In Pi | What it does |
|---|---|
| `/dave android setup` | Choose or change the model. Accepts `--provider local` or `--provider custom`, and `--model`, `--ctx`, `--threads` and `--port` for a local model. |
| `/dave android` | Show the mounted folder and whether deleting is on. |
| `/dave android permissions` | List what Android, Termux and DAVE need, with live checks. |
| `/dave android mount <folder>` / `unmount` | Open or close one shared-storage folder. |
| `/dave android delete on` / `off` | Allow or stop the delete tool. |
| `/dave android model start` / `stop` / `status` | Control the local model server. |

Setup also adds a `dave-android` command to Termux. `dave-android start` starts the local model and opens Pi on it. `dave-android stop` stops the model and releases the wake lock.

## What it changes

- Installs `ripgrep`, `file` and, for a local model, `llama-cpp` with `pkg` when missing. The first model start downloads the model from Hugging Face.
- Saves its choices in `~/.dave/android`, and an endpoint you enter, with its key, in Pi's `models.json`.
- Adds `dave-android` to Termux's `bin` folder. Delete that file if you remove the package.
- With an endpoint, every request goes to that address. With a local model, requests stay on the phone.

The limits on Pi's `bash` tool are a text check, which a shell command can get around. Android may stop the model server in the background. See the [full guide](https://github.com/thesawdawg/agent-dave/blob/main/docs/android.md) for battery and process settings, permissions and troubleshooting.

## License

[MIT](LICENSE). DAVE is provided as is.
