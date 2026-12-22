# agent-dave

**DAVE** (Digital Assistant for Various Endeavors) is an AI co-worker and coding co-pilot built on the [pi coding agent](https://pi.dev).

Every part of DAVE is a plain file in this repo. Open the folder in VS Code and you can read, and change, all of him.

## Preview DAVE Core for Pi

The [standalone package](packages/dave/README.md) includes the board, handoffs and verification. The existing setup scripts still install the full DAVE environment. Guard and the integrations remain in that installation while we prepare separate packages.

Run `node scripts/pack-core.mjs` to build an offline npm archive in a new temporary directory. The script stages only the files listed in [the package manifest](packages/dave/package.json) plus the manifest itself. The adjacent `package/` folder is ready for Pi. The metadata folder in this checkout has no runtime files.

To try Core with a fresh board, open an empty scratch directory and run the following with your generated package path. This disables other extensions, including Guard, for that invocation. Use `/dave setup` to start.

```sh
pi --offline --no-mcp --no-extensions --no-skills -e /absolute/path/to/package
```

The preview stays private until the npm name, license and archive contents have been reviewed.

## Coding DAVE

The coding iteration adds `/dave` task tracking, a coding-task skill, and stricter
Guard defaults, using built-in Pi MCP. See [implementation and remaining checks](docs/dave-implementation.md).

The task board is saved to `.dave/task.json`, so a task survives a new session. `dave_check` (and `/dave check`) runs the
reviewed commands in `.pi/checks.json` and records the results as evidence tied to the files; `done` is refused while the last
check failed or files changed after it. See [Verification and the saved board](docs/dave-implementation.md#verification-and-the-saved-board).

### When priorities change

`/dave switch Fix the release blocker --next Add the parser regression test` starts the
interruption and saves the outgoing task's next action. The handoff is optional. Use
`/dave status` to see paused IDs and `/dave resume <id>` to return. A unique ID prefix is enough. Plans, decisions,
questions and check results travel with their task. Resuming calls for fresh verification.

Each session focuses on one task. The project soft limit defaults to two open tasks, including
paused work. Set it with `/dave limit 3`. Going over displays a warning and allows the switch.
Queued ideas do not count. Use `/dave handoff <next action>` to update a handoff at any time.
The same actions are available through `dave_task`. For `switch` and `resume`, pass
the goal or ID as `value` and the optional outgoing next action as `handoff`.

## The parts

| Robot part | What it is | File |
|---|---|---|
| Power supply | The model endpoint | `~/.pi/agent/models.json`, written by `setup.sh` from your endpoint's model list |
| Brain | Which model, and how hard it thinks | `.pi/settings.json` |
| ID badge | Who DAVE is and how he works | `AGENTS.md` |
| Hands | Built-in tools: read, write, edit, bash | built into pi |
| Instruction manuals | Skills DAVE opens only when a task needs one | `.pi/skills/*/SKILL.md` |
| Drone | MCP servers that live outside DAVE | `.pi/mcp.json`, `mcp/redmine/` |
| Upgrade module | Extensions that add tools and commands | `.pi/extensions/*.ts` |
| Safety interlock | Checks every tool call against your rules before it runs | `.pi/extensions/guard.ts`, rules in `.pi/guard.jsonc` |
| Black box | Every session, step by step | `/tree`, `/export` in pi |
| Fleet antenna | Worker DAVEs for a crew | `.pi/agents/*.md` (needs pi-subagents) |
| Pocket mode | DAVE on an Android phone with a local model | `.pi/extensions/android.ts`, see [docs/android.md](docs/android.md) |
| Remote mode | Moved to [manager-dave](https://github.com/thesawdawg/manager-dave): phone control of every agent session on the machine, DAVE included | manager-dave remote control (planned) |
| Repo atlas | A local browser page of a GitHub owner's repositories (`/dave repos`) | `.pi/lib/repo-atlas*.ts`, page in `repo-atlas/` |
| Model connections | Check that models exist, tag them by purpose and keep the default valid (asks first) | `scripts/connections.mjs`, see [docs/connections.md](docs/connections.md) |
| General skills | One copy in agent-skills, installed in setup (asks first); hide any from the model with `/dave skills hide` | `skills.json`, `scripts/skills.mjs`, see [docs/skills.md](docs/skills.md) |

### Skills
Every installed skill is listed in the model's prompt on every request, which a small local model pays for each time. DAVE keeps one copy of the general skills, in [thesawdawg/agent-skills](https://github.com/thesawdawg/agent-skills), installs the recommended ones in setup (after asking), and lets you hide any from the model with `/dave skills hide NAME`: see [docs/skills.md](docs/skills.md). Skills that only some projects need live in [skill-packs/](skill-packs/README.md) (the 14 AWS skills are there, off by default) and are switched on in `.pi/settings.json`.

Skills are folders in `.pi/skills/`, each with a `SKILL.md` DAVE opens only when a task needs it. To write your own, follow the [skill designer guide](docs/skill-designer.md): a folder in `.pi/skills/` with one `SKILL.md`.

### MCP servers
- **fetch** reads any web page ([mcp-server-fetch](https://pypi.org/project/mcp-server-fetch/)).
- **dave-redmine** (optional) reads Redmine issues. Setup adds it when you run `./setup.sh --integrations`. See [its README](mcp/redmine/README.md).
  Or **reuse a server you already have**: `./setup.sh --integrations` can bind an existing Redmine-capable MCP entry instead of adding DAVE's own — it lists server names only, you confirm which entry reads the intended instance/project (`DAVE_REDMINE_EXISTING_MCP=<server ID>` for unattended), setup never starts or tests it, touches nothing in the entry, and prompts for no new credential. A missing, disabled or invalid selection is refused before anything is written; the launcher's summary shows `existing MCP selected (check /mcp in Pi)` or `selected MCP entry missing, disabled, or invalid` (configuration only — live access is never probed). The binding is *session guidance*: DAVE uses only the selected server and reports the gap rather than falling back, which is not transport-level enforcement nor permission to connect or write. Reload pi (`/reload`) for it to take effect.

  Pi loads MCP servers natively. Setup does not connect to them, but Pi connects to enabled servers at session startup. Use `/mcp` to confirm the effective entry and its configuration source; a trusted project's `.pi/mcp.json` can override a user-level entry with the same name. Hiding tools limits model access, not startup connections.

### Safety interlock
`AGENTS.md` *asks* DAVE to check with you before deleting, sending or publishing. [guard.ts](.pi/extensions/guard.ts) *enforces* it, whatever the model decides. Its rules live in [.pi/guard.jsonc](.pi/guard.jsonc), a short file you edit in VS Code. It's read before every tool call, so a change works as soon as you save.

Each rule picks a **mode**: `allow` runs it, `ask` asks you first, `never` blocks it. For overlapping rules the order is `never`, `ask`, `check`, then `allow`. The first match within a mode wins. An `allow` command rule covers a command line only if every command in it is allowed, so `pip install x && rm -rf ~` isn't waved through by a rule for `pip install`. Out of the box:

- **Never:** reading or changing `.env` (and the other built-in secrets below).
- **Ask first:** `git push`, `sudo` and friends, `chmod 777`, changes to `.git/`, dependency installs, commits, deleting files, sending data to a website, `scp`/`ssh`/mail, changing files outside this folder, and MCP tools their server marks as destructive.

A rule matches a shell **command** by its words (`"rm"`, `"git push"`), a **file** by name or path (`".env"`, `"notes/private"`), or a **tool** by name (`"create_issue"`):

```jsonc
{ "command": ["npm install", "pip install"], "mode": "ask", "why": "install packages" },
```

The `"dial"` at the top of the file decides everything no rule matches, using one of these settings: `ask-before-everything`, `ask-before-changes`, `ask-before-anything-leaves` (the default), `trust-the-model` or `dave-take-the-wheel`. VS Code suggests the allowed values as you type.

When the guard asks about a shell command, you can answer **Yes, once**, **Yes, for the rest of this session**, **No**, or save your answer: **Always allow** or **Always block** adds a rule at the top of `.pi/guard.jsonc`, for that exact command or for any command starting the same way (such as `pip install`). Each saved rule gets a dated comment, so you can find and delete it in VS Code. Too many questions? **Turn the dial…** switches the dial for this session (or saves it in `.pi/guard.jsonc`) and decides the waiting call again. It says when a rule or setting asked, because then only `trust-the-model` and `dave-take-the-wheel` change it. Under those two dials a `never` rule still blocks, but you may type `RUN` to override it for that one call — no model can do that, and nothing is saved; secrets and the built-in protection stay blocked outright, and the last look still needs `RUN`. `/guard dial` lists the settings, `/guard dial <setting>` sets one for the session, and `/guard dial <setting> save` keeps it.

A command with several steps (`a && b`, or `if …; then …; fi`) is decided step by step: each step by its strongest matching rule, and the strictest step decides. The card lists the steps. **Always allow** and patterns save a rule for the risky step, such as `rm -r -- tests`, so the rule works the next time that step turns up in another command. Allow rules never cover a step that writes a file through `>`, or that runs `$(…)` inside double quotes. In the follow-up cards, **Back** returns to the question.

Each question is a card. Nothing on it is cut off: long commands, paths and labels wrap in full, and a card taller than your terminal scrolls (**PgUp**/**PgDn**) with the choices always pinned at the bottom; it opens on the highlighted line that triggered the rule. It shows the command with the words that triggered the rule highlighted, and the rule itself as written in `.pi/guard.jsonc`, with its line number. For a command no rule covers, it highlights the parts no allow rule covers. **Explain command** asks a model what the command will actually do, in a clean session that sees only the command, not DAVE's chat. Its answer opens in a reading view — ↑↓ scroll it a line at a time, **PgUp**/**PgDn** a page, **Esc** or Enter goes back to the card — and it never answers the question; after it, the button reads *Read explanation* and reopens the same answer without asking the model again. It uses DAVE's current model, or the one named in `"explainer": "provider/model"` in `.pi/guard.jsonc`. When the guard blocks something on its own (a `never` rule, the judge, or nobody there to ask), a read-only red card in the chat says what was blocked and why. `/guard explain` explains the last blocked call, and `/guard explain <command>` explains any command. While the guard waits on the judge or the explainer, a spinner above the editor shows how long it has taken so far.

#### Trust a model for reads

Read trust starts **off**, including for localhost and LAN addresses. Run `/guard models trust` in interactive Pi, select a model, check the provider, ID and endpoint, and confirm. The list shows the endpoint's scope — this machine, private network or public — and a public address asks a second time, typed `TRUST`, because everything DAVE reads then goes to whoever runs that server. Run the same command to revoke. Esc cancels. `/guard models` shows the active model’s status. You do not need a second model.

A grant lets verified native reads and plain Bash file reads skip ordinary read prompts across projects. Explicit rules, built-in protections and outside-read prohibitions still apply. Writes, redirects, execution and network calls keep their normal policy. Untrusted models follow the existing policy, which already permits many reads. To see the difference safely, compare the decision source in `/guard test-read ../notes.md` before and after granting trust.

Pi saves the per-user `modelTrust` list in `~/.pi/agent/guard-models.json`. Only an exact provider, model ID and normalized HTTP(S) base URL with `trustedModel: true` qualifies. Endpoints with credentials, query strings or fragments are ineligible. Revocation affects subsequent calls. Previously read data remains in the conversation. **Start a fresh session before switching providers.** The guard checks the configured endpoint and cannot detect forwarding inside the server.

Read trust is also per model. A result one model read under its grant stays out of every other model's context — the guard swaps it for a note — until you share it: switching models asks, and `/guard share` asks again on demand. Sharing is per session and recorded with the session, so a resumed conversation stays isolated too. Revoking a grant does not recall data already sent to that model.

#### Legacy reviewer dials

`trust-the-model` can route eligible checks to a configured reviewer. `dave-take-the-wheel` can allow unmatched operations without a review, so use it only for supervised work. Neither dial lets a model answer an explicit `ask` or override `never` — `never` rules still block, but under these two dials you may type `RUN` to override one for a single call (no model can, and nothing is saved). Secrets and the built-in protection stay blocked either way. The guard blocks unanswered questions when nobody is available.

Some protection is built in and can't be switched off from `.pi/guard.jsonc`. It keeps working if the file is broken or rewritten, and even with the guard off:
- **Secrets** are never read or changed, by any tool or command: `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.config/gh`, `~/.netrc`, pi's key files in `~/.pi/agent`, `.env` files (not `.env.example`) and private keys (`*.pem`, `*.key`, `id_rsa`). A path is judged by where it really leads, so a symlink can't hide one, and a glob such as `cat .e*` counts when it would match one.
- **Pi's own extension code** (everything under `~/.pi/agent/extensions` and the active agent dir's — the folder `PI_CODING_AGENT_DIR` points at) can be read but is **never written by a tool or a command** — a hard block with no `RUN` card, even with the guard off.
- **The guard's own files** (`.pi/guard.jsonc`, `.pi/extensions`, `.pi/lib`, `.pi/mcp.json`, `.pi/settings.json`, `.pi/checks.json`, the agent dir at `~/.pi/agent` or `PI_CODING_AGENT_DIR`, `~/.agents/skills`) and shell startup files such as `~/.bashrc` change only after the red card, when you type `RUN`. With nobody there, they're blocked.
- **Project `AGENTS.md`, `CLAUDE.md`, `.vscode` and CI workflows** always ask before they change. (The named top-level notes inside the agent dir are the scoped exception below.)

Inside the active agent dir, native `read`, `edit`, and `write` may access ordinary files under `skills/` and the top-level notes `AGENTS.md`, `AGENTS.dave.md`, `AGENTS.override.md`, `CLAUDE.md`, `MEMORY.md`, and `README.md`. Native `read` may also inspect ordinary extension files, and `ls` and `find` may list the skill and extension trees. These scoped permissions don't follow symlinks or grant access to hard-linked files, prompts, sessions, or config. Shell edits still require approval, and your own rules can be stricter. An older `guard.jsonc` that names `~/.pi/agent` in an `ask` rule keeps asking for native writes too; the installer never rewrites that policy.

DAVE can look the rules up itself with the read-only `guard_rules` tool (allowed by default): `command` shows what the guard would do with a shell command, `search` finds rules by word, and with neither it lists the whole rulebook. It's built from the parsed rules, so it never shows the judge's key, and it can't change anything. A blocked call's message points DAVE at it, which helps smaller models that don't understand why a call stopped. `/guard` lists these lists too. Reading files outside the project folder, `.pi` and `~/.pi/agent` included, is allowed by default (`"readOutsideThisFolder": "allow"`; `"ask"` asks first); secrets never are. The built-in secret list covers SSH, GPG and cloud logins (AWS, Google Cloud, Azure, 1Password, Terraform, crates.io, the keyring), `.env` files and private keys, pi's saved keys, shell and REPL history, and browser profiles. `ls`, `stat` or `find` given a pattern that could match one (`ls ~/.pi/agent/*.json`) only lists names, so it isn't blocked; `cat` with the same pattern is.

**Installed skills are open to read and run.** Your skills in `~/.agents/skills` (the D.A.V.E. orchestrator among them) are how DAVE does specialist work, so by default DAVE can read their files and run their scripts without asking: `"installedSkills": "allow"` in `.pi/guard.jsonc`, or `"ask"` to treat them like anything else. Only that folder qualifies, never a skill inside a project, because a model can write a project file and then run it. **Changing a skill in `~/.agents/skills` needs you to type RUN** — the scoped exception above applies only to the active agent dir's `skills/`, not to this shared one. Skills in pi's own agent dir (`~/.pi/agent/skills` or `PI_CODING_AGENT_DIR`) don't auto-run: their files are tool-editable, so their scripts are never pretrusted — running one there needs `RUN` like any other protected change. A rule you wrote still wins (an `ask` or `never` rule for a skill's script holds), the strict `ask-before-everything` dial still asks, and secrets stay blocked. **Changing a skill still needs you to type RUN**, with the same red card as the guard's own files. Running means the script as the command (`dave.sh config`, `bash dave.sh config`, `python3 x.py`); `bash -c '…'` around it, or a command that merely names a skill file (`sed -n … SKILL.md`), is decided as an ordinary command.

**Commands that only look run without asking.** `cat`, `ls`, `grep`, `rg`, `head`, `tail`, `wc`, `find`, `jq`, `diff` and a few more, plus `git status`, `diff`, `log`, `show`, `ls-files`, `blame`, `grep`, `rev-parse` and `describe`, run unasked when they name nothing real outside the project folder (`"readOnlyCommands": "allow"`, or `"ask"`). The list is short on purpose: `git add`, `commit`, `branch` and `remote` are not on it, and neither are flags that write or run another program (`git diff --output=f`, `git grep -O`, `rg --pre=cmd`), `./cat` (a file in the project, not `cat`), anything after `sudo` or `VAR=x`, redirects, and commands built at run time. Your rules still win, secrets stay blocked, and the strict `ask-before-everything` dial still asks.

**Plain fetches run without asking too.** Under the default and trusting dials, `git fetch`, `git ls-remote` and a `curl` that only reads a public host — no send flags, no `-X` beyond GET/HEAD, no output file, credentials, config file or auth/cookie headers — are allowed by their effect; private and loopback addresses, sends, and fetches that touch local files still check first. Other commands no rule matches are decided by what they do (their effect) and the dial — the shipped policy leaves `"otherCommands"` unset; restoring `"otherCommands": "check"` sends them all to the judge.

**The project's own code runs without asking** (`"projectCode": "allow"`): its tests, builds and scripts (`pytest`, `.venv/bin/pytest`, `node --test`, `npm test`, `make`, `python3 tools/x.py`) and inline scripts the guard reads in full — a code heredoc with a quoted delimiter (`node --input-type=module <<'JS'`, `python3 - <<'PY'`, `bash <<'SH'`, also after a plain `cd dir &&`) or literal code after `-c`/`-e` (`python3 -c 'print(1)'`). That holds only when what runs, and the folder it runs in, are inside the project, it writes nothing outside but temp files, and neither its command line nor its inline code names a website. Inline code that names a place in your home folder outside the project (`~/notes.md`, another project) is decided by the dial, because the guard can't tell whether the code reads or writes it. Still asked: `npx`, `uvx` and `npm exec` (they download what they run), `pip install` and `python -m pip install`, anything your rules ask about (commit, push, delete …), and anything outside the project. Inline code that reads environment values (`os.environ`, `process.env.API_TOKEN`) or is built from `$VARS` goes to you, and inline code is never saved as an approval: it is a new script each time. The guard can't see inside a script file, so `allow` trusts this project's own code; set `"ask"` or `"check"` to stop that, and the `ask-before-changes` and `ask-before-everything` dials keep asking.

In pi, `/guard` lists the rules as the guard understands them, `/guard test rm notes.md` shows which rule decides a command, `/guard test-read ~/notes.txt` and `/guard test-file .env` do the same for reading and changing a file, `/guard off` pauses the rules and the judge for the rest of the session, and `/guard on` turns your existing rules back on (a new session also starts with the guard on). The built-in protection and the catastrophic-command last look below keep running even while the guard is off. If the file has a mistake, the guard says which line and asks before every change until it's fixed.

#### Super-advanced: a model as the judge
Rules catch what you expected. For everything else, the guard can ask a **decision model**: [Clef](https://ollama.com/library/clef:27b), Cloudflare's open (Apache 2.0) model, or any endpoint that speaks the System One API. It reads a command against your policy (a few plain sentences in `.pi/guard.jsonc`) and returns a probability for `allow`, `ask` and `never`.

The judge has **its own connection**, separate from the model DAVE chats with. Connect it either way:

- **In pi:** `/guard judge setup` asks for the address (default `http://localhost:11434`), an optional API key (none, an environment variable, or typed), and the model; it lists the decision models it finds there. It tests the judge, saves the connection to `~/.pi/agent/guard-judge.json` (outside the repo, readable only by you), and offers to send commands no rule matches to it (`"otherCommands": "check"`).
- **From a terminal:** `./setup.sh --judge` (Windows: `setup.ps1 -Judge`) asks the same questions and hides the key as you type.

Then `/guard judge` checks that it answers, `/guard test python3 -c "import os; os.remove('notes.md')"` shows its verdict and probabilities, and `/guard judge off` (or `./setup.sh --forget-judge`) disconnects it.

- **Needs** a System One endpoint, such as Ollama 0.35.1 or newer with `ollama pull clef:27b` (or the smaller `clef-flash`). The guard calls `POST <address>/v1/systemone`; Open WebUI and plain chat endpoints don't serve it. Give the model 16384 tokens of context (Ollama's default is 4096, and the call can't change it); [TROUBLESHOOTING.md](TROUBLESHOOTING.md#the-judges-context-is-too-small) shows the two-line Modelfile.
- **Fails safe:** an `allow` under `allowAt` (80% by default) becomes ask, and if the judge is down or slow, `ifUnavailable` (ask by default) decides. A loaded judge gets `timeoutMs` (8 s) to answer; when its model has to load first (the first call, or the first after 30 idle minutes), it gets `coldStartMs` (30 s). The guard also starts loading it in the background when a session starts, and lets that load run up to 5 minutes, since Ollama throws away a load that's cut short. With no judge connected, `check` just asks you.
- **The judge flags, you decide:** `"maxVerdict": "ask"` (as shipped) turns the judge's `never` into a question, marked *the judge flagged it as dangerous*, without an *Always allow* option. The guard applies this after the answer, so it doesn't depend on the model following instructions. Set it to `"never"` to let the judge block. Your own `never` rules always block either way.
- **Per user, not per project:** the judge's address, model and key are saved in `~/.pi/agent/guard-judge.json`. A `"url"` in a project's `.pi/guard.jsonc` is ignored (and reported), so a cloned repo can't point the guard at a judge.

#### Reviewer model, judge and audit (per user)
Which models look at your calls is your choice, kept in `~/.pi/agent/guard-models.json` (mode 600; the guard's own files need you to type `RUN` to change). A project's `.pi/guard.jsonc` cannot set it. `/guard models` shows it and changes it:

| Setting | Values | Default |
|---|---|---|
| `modelTrust` | `/guard models trust` to edit per-model read grants | none |
| `modelCheck` | `off`, or `provider/model` | `off` |
| `judge` | `off`, `check-rules-only` (only where a rule says `"check"`), `on` (legacy alias for check-rules-only) | `check-rules-only` |
| `first` | `model` or `judge`: who is asked first | `model` |
| `audit` | `on` or `off` | `on` |
| `explainer` | `provider/model`, for the Explain button and *Suggest one for me (AI)* | this session's model |

- **Every checker must allow.** The stricter answer wins, a checker that can't answer counts as ask, and the first to refuse ends it so the second isn't called for nothing.
- **A model never reviews its own session.** The reviewer may not be the model this session is using at the same address; that's refused, and so is a name pi doesn't know. A different model on the *same* server is allowed with a warning (the server may have to swap models or serve two requests at once). With only one model address connected, `modelCheck` stays `off` and `/guard dial` tells you why and how to choose one.
- **Warnings climb with the risk.** A reviewer on another address is a notice. The same server, or a model that is the only gate because the judge is off, is a caution that needs a typed `yes`. `dave-take-the-wheel` adds one more level, and the top level needs `RUN`. Making a setting riskier prints what it gives away and waits for the word; making it safer needs nothing.
- **Audit.** Every decision a model or the judge makes, and every change to these settings or the dial, is a line in `~/.pi/agent/guard-audit.jsonl`: time, tool, the command cut to 200 characters with secret-looking values masked, who checked, each verdict and the final answer. On top of those, every tool call leaves one `call` line saying which layer settled it (built-in protection, a rule, a pattern, the reviewer model, the judge, you, or no one there) and what each layer said, so `/dave world` can replay it. `/guard audit [n]` shows the last ones. It rotates at 2 MB.

#### The last look: catastrophic commands
Rules, the judge and your own "yes" can all be wrong, especially about a command you don't recognize. So right before any command runs, however it was allowed (a rule, **Yes**, **Always allow**, a permissive dial such as `trust-the-model`), the guard checks it against a short, fixed list of commands that can wreck a computer: `rm -rf` on `/`, `~` or a system folder, deleting `C:\Windows` or all of `C:`, formatting or overwriting a disk (`format`, `diskpart`, `mkfs`, `dd of=/dev/…`), a fork bomb, `chmod -R` on `/`, deleting Windows restore points or system registry keys, `git push --force` to `main`, and changes to the operating system's own folders (by the write tools, or by shell commands that redirect into them or run `tee`, `rm`, `mv`, `touch`, `cp`… there; `/tmp` is fine). A match stops with a plain explanation of what it would do and runs only if you type `RUN`. With nobody there to type it, it's blocked.

The list is at the top of the "last look" section in [guard.ts](.pi/extensions/guard.ts). It's a seat belt, not a complete list, and it errs on the side of stopping (even `echo rm -rf /` gets a second look). `/guard test rm -rf ~` shows it.

#### Bypass: let asks run without a card
When one prompt or one session keeps hitting approval cards you already trust, **Bypass…** on the ask card (or `/guard bypass`) turns on a temporary bypass. It lives only in memory — it is never a saved setting and no file holds it.

Pick a level, then a scope. A covered call skips the card *and* the model check entirely — the judge and reviewer are never called; the rules alone decide what a bypass may cover. `routine` runs rule/effect asks and checks; your own `ask` rules, the floor and protected files still ask. `asks` runs your ask rules too; the floor and protected files still ask. `all` runs everything that would ask or check. **This prompt** ends when the current agent run does (turned on while idle, it covers the next run); **this session** needs `BYPASS` typed and ends on `/reload`, a model switch, or `/guard bypass off`. Whatever the level, `never` rules still block, built-in protection (secrets, read-only code, guard files needing `RUN`) still holds, and the last-look `RUN` check still runs — a bypass never answers those. A compound command runs only when every asking step is covered; a bypassed call lands in the audit log marked with its level. The footer and `/guard` show `bypass: <level> · <scope>` while it's on.

#### Updating your safety policy
Setup writes `~/.pi/agent/guard.jsonc` once and never rewrites it, so a new DAVE release can bring a newer [template](templates/guard.jsonc) than the one your policy came from. `/guard policy update` merges them three ways — your file, the shipped template, and the version yours started from (remembered in `~/.pi/agent/guard.base.jsonc`, or matched from the template's history when it's missing). Template changes apply cleanly; rules and settings you changed are kept; where both sides changed the same thing it asks you one at a time, or you can accept all upgrades or keep all yours from the summary card. Your own rules are kept in a marked block, your comments travel with them, and a backup (`guard.jsonc.bak-<time>`) is saved before anything is written — nothing changes without a final **Write it**. `setup.sh --update` runs the same merge in the terminal, or just reports what's waiting when there's no terminal (after `/dave upgrade`); a session that opens with an upgrade waiting says so once, and `/guard` shows it.

Want it tighter? Each of these is enforced by pi, not by the model:

| Control | Where | Example |
|---|---|---|
| Fewer hands | `.pi/settings.json` | `"defaultTools": ["read", "grep", "find", "ls"]` makes a read-only DAVE. For one run: `pi --tools read,grep,find,ls` |
| Fewer drone tools | `.pi/mcp.json` | `"toolExposure": { "create_issue": "hidden" }` on a server hides one tool; `"exposure": "hidden"` hides them all. `pi --no-mcp` turns MCP off for one run. |
| Scoped workers | `.pi/agents/*.md` | `tools: read, write` gives a worker only what its job needs. |
| The cage | outside pi | A container or VM, a separate account, short-lived keys, and git as the undo button. pi's own security guide calls this the only real boundary. |

### DAVE World (`/dave-world`)

A dark, pixel-art workshop for picking up where you left off. The current project's save point shows the task, latest decision, recorded plan and questions, and evidence receipts. Use **Refresh** to read a new snapshot.

| Command | What it does |
| --- | --- |
| `/dave-world soft-open` | Open the workshop on this machine only. Bare `/dave-world` and `/dave world` also do this. |
| `/dave-world open` or `/dave-world start` | Open the browser and print private links for devices on the same private IPv4 subnet. |
| `/dave-world close` | Stop serving the workshop and revoke its links. Pi also closes it when the session ends or reloads. |

The session journal shows up to 24 recent project sessions, including the current one, and up to 80 available Guard decisions per session. In **The Gatehouse**, choose a call and step through each decision or play the replay. Guard results describe permission to proceed. Verification receipts come from the DAVE task board. All details and controls are available in readable HTML, and playback is hidden when reduced motion is enabled.

The workshop serves recent records for the working directory. LAN links grant read access to anyone on the subnet who has the link. They travel over HTTP, so use them on a trusted network. The page shows session names, board notes, and masked audit excerpts. Transcript messages stay in Pi. Switch to `soft-open` to close LAN access and create a new local link.

The workshop uses DAVE's bundled sprites and Press Start 2P font. See `world/assets/ATTRIBUTION.md`.

### Repo Atlas (`/dave repos`)

A local, browser-rendered field guide to a GitHub owner's repositories. `/dave repos thesawdawg` (or another owner) lists up to 100 repositories through `gh`, enriches the 12 most recently pushed with a README excerpt and a top-level file map, writes one snapshot page to `~/.pi/agent/repo-atlas/OWNER/` (owner-only files), and opens it in your browser. Nothing keeps running and nothing is sent anywhere except the GitHub reads themselves.

- **The page** (local files only, strict CSP, no CDN) lets you search and filter by purpose cluster or language, sort by last push versus last updated, and click a card for the README excerpt, top-level entries and badges for private, archived and forked repositories. Purpose clusters are a fixed word-boundary classification over topics and description — no model is involved. Cards that weren't enriched carry a copyable `/dave repos map OWNER/REPO` command that republishes the snapshot with that repository included; more than 100 repositories is reported as truncated, never implied complete.
- **`/dave repos explain OWNER/REPO [DIR]`** gathers the same bounded evidence (README excerpt ≤ 4,000 characters, ≤ 60 entries) and prefills it into the editor behind a fixed safe prompt that treats the JSON as untrusted data — you review and send; nothing is sent on its own. Public lookups are anonymous reads only and never fall back to authenticated ones; anonymous GitHub API reads are rate-limited (60/hour per address), so README excerpts may occasionally come back partial.
- **Private is off by default and per owner:** `/dave repos private OWNER on` asks you first, then includes private repositories in that owner's snapshot — nothing reaches a model without a per-call confirmation naming the current provider and model, and only ever through the terminal's editor prefill (a private README is never printed into a notice). *It is recommended to use a private model for use with private repos and restrict access to the model.* `/dave repos private OWNER off` replaces the managed snapshot with a public placeholder, but already-open tabs, copies or exports of an older page are not revoked. The consent gate covers only this feature's explain flow — the snapshot files and the private flag are ordinary files under `~/.pi/agent/repo-atlas/` (owner-only permissions, not encryption): local users and tools with account-level access, including model tools the guard allows to read that folder, can still read them.
- **`/dave repos lab`** lists five fixed examples you can paste through `/guard test` to see the active policy decide them; the same list is on the page. They are simulations only — nothing executes, and no account is queried. A dry run follows the same decision path as a real call, so if a judge model is configured it may be consulted.

### CVE tracker (`/dave cve`)

A daily, local list of the CVEs that affect your watched repositories, kept separately for a **personal** and a **work** GitHub account. Design and decisions: [docs/cve-review/spec.md](docs/cve-review/spec.md). Phase 1 (track and report) is in; snooze buttons, Plan Remediation and Apply arrive with the local server in phase 2.

- **Turn an account on:** `/dave cve account enable personal LOGIN` (local TUI, asks first). That is the one-time consent for background refreshes; `/dave cve account disable personal` turns it off and keeps the saved data. Each account is independent: a missing or expired credential on one never stops the other.
- **Choose repositories:** `/dave cve watch add personal OWNER/REPO, OWNER/REPO` (up to 200 per account), `/dave cve watch list`.
- **Refresh:** automatic at pi start when an account's data is over a day old, in the background; or `/dave cve refresh [personal|work]`. Sources: open Dependabot alerts (that account's `gh` credential, `gh auth token --user LOGIN --no-refresh`), enriched with the public CISA KEV catalog and FIRST EPSS scores, both downloaded whole so no lookup reveals which CVEs you have. DAVE never signs in for you: if a credential is missing, expired or belongs to a different login, the pi banner and the report say so and give the `gh auth login` command to run. The last good data stays visible, marked stale.
- **Report:** `/dave cve report [personal|work]` opens a self-contained page (strict nonce CSP, nothing loaded from outside) with grouping by app, package, severity or patch status, filters (severity, KEV, patch, exposure, direct/transitive, new, snoozed, resolved) and search. Each CVE carries its **affected apps** and **patch availability** (fix listed / partly fixed / no fix / unknown, per app). KEV-listed items sort first, then severity, EPSS, and exposure.
- **Snooze:** `/dave cve snooze personal CVE-ID DAYS [reason]` for 1–30 days; it comes back sooner if its severity rises, it is added to KEV, a fix appears, an affected app's exposure rises, or it starts affecting another app. `/dave cve unsnooze personal CVE-ID`.
- **Exposure tags:** `/dave cve app personal OWNER/REPO [path=DIR] exposure=public|internal env=prod|staging|dev`. Untagged apps are ranked as public production — unknown is never treated as safe. Dev and internal apps rank lower but are never hidden.
- **Files:** `<agent dir>/cve/personal/` and `/work/` (mode `0700`; files `0600`): `state.json`, `report.html`, `watch.json`, `consent.json`, `inventory.json`. Public feeds are cached in `<agent dir>/cve/feeds/`. Nothing is sent to a model and no repository is changed.

### Dependabot review (`/dave cve-reporter`, `/dave cve-patcher`) — deprecated

Deprecated in favour of `/dave cve`; removed in the next version. Human-run commands that read open Dependabot alerts for an explicit comma-separated list of **one to five** `OWNER/REPO` repositories, using the active `gh` credential for github.com. `/dave cve-reporter OWNER/REPO` saves a local severity dashboard and patch plan and opens the dashboard; `/dave cve-patcher` saves the same pair and shows the plan path, opening nothing.

- **Permission is proven, not assumed:** a repository is reviewed only when GitHub returns that repo's protected Dependabot alerts route to the credential. A 403/404/401 is reported as unavailable — never read as "no alerts" — and a truncated or malformed listing is marked incomplete, so unavailable or partial coverage is never a clean bill of health. A fine-grained token must cover the named repositories and have **Dependabot alerts: read**; the GitHub account also needs access to the alerts.
- **What is saved:** a fresh `review-*` directory under `cve-reports/` in the agent dir (`~/.pi/agent/` or `PI_CODING_AGENT_DIR`; mode `0700` on POSIX) containing `index.html` (a static page — strict CSP, no JavaScript, no external assets) and `patch-plan.md` (planning steps only, mode `0600`). These are ordinary local files — permissions, not encryption — and nothing about them revokes a copy you already made.
- **Limits:** GitHub's *open* Dependabot alerts only — not a full vulnerability scan, and only what the credential may see. A GHSA without a CVE is valid data. Listed fixed versions are as GitHub reports them, not a guarantee a release exists or is compatible with the project; validate before updating. Nothing falls back to public or unauthenticated lookups, nothing is sent to a model, and no repository is ever changed — applying the plan is a separate decision (and its own approval path).

### Crew workers
`repo-reporter` and `writer`. Each worker lists only the tools it needs. They run when [pi-subagents](https://pi.dev/packages/pi-subagents) is installed: `pi install npm:pi-subagents`.

### When something goes wrong
**[TROUBLESHOOTING.md](TROUBLESHOOTING.md)** has quick fixes for setup, keys, MCP servers and the guard.

## You'll need

- **Linux or macOS:** `git` and `curl` (and `xz` on Linux). Most machines have them.
- **VS Code.** On macOS and Windows, setup installs it for you if it's missing, with no admin password. On Linux it needs an administrator (`sudo snap install code --classic` on Ubuntu), so setup tells you if it's missing.
- **Windows:** PowerShell (built in). `git` helps for cloning; without it, download the repo as a ZIP from GitHub.
- **A model for DAVE to think with:** a model on your own computer through Ollama, or any OpenAI-compatible endpoint and its API key. [Build your own DAVE](docs/build-your-own.md) covers both.

Setup installs everything else in your home folder, with no sudo or administrator password: [pi](https://pi.dev) (with its own Node.js), [uv](https://docs.astral.sh/uv/) for the fetch server, and, on Windows, a private copy of Git Bash for pi.

## Install (Linux and macOS)

`setup.sh` is the one installer. It puts DAVE in your user-level pi, so it works in **every** project folder. Two ways to start it, same result:

- **Already cloned?** `git clone git@github.com:thesawdawg/agent-dave && cd agent-dave && ./setup.sh`
- **Nothing yet?** One command downloads DAVE and runs that same `setup.sh` (`install.sh` only does the download):

```bash
curl -fsSL https://raw.githubusercontent.com/thesawdawg/agent-dave/main/install.sh | sh
```

To read the script before it runs (a good habit with any `curl | sh`):

```bash
curl -fsSL https://raw.githubusercontent.com/thesawdawg/agent-dave/main/install.sh -o install.sh
less install.sh && sh install.sh
```

The one-liner tells you what it will do and asks to continue (`DAVE_YES=1` skips the question). It downloads DAVE into `~/.pi/agent/dave` (`DAVE_REF=<tag>` picks a version, `DAVE_DIR` another folder; it needs `git` and `curl`) and runs `setup.sh` there.

`setup.sh` runs like DAVE booting, and everything it prints sits in a box. A **BIOS** screen comes first: the machine, a power-on self test of the tools setup needs, and where the log goes. Then each **module** loads in its own panel. The panel says what the module lets DAVE do (**ENABLES**), what it changes on your machine (**WRITES**) and what else it needs (**NEEDS**), and its questions are asked inside it. Then a **CONFIG** table shows what the module has set on this machine next to its default (cyan where they differ), and a line says what came online, or what was left out and how to load it later.

Setup asks only for what has no saved value and no safe default (the model endpoint on a first install, whether to install the skills); everything else keeps what you saved, or takes the default. Panels are compact, so each fits a laptop screen: the header names and counts the module, the CONFIG divider names its file, and the countdown runs in the bottom edge (under 32 rows, descriptions are cut to one line). On a terminal, each module stays on screen for 3.5 seconds, counted from when it has finished, with keys to take control:

| Key | What it does |
|---|---|
| **E** | edit the module: its own questions, with the current values as defaults (the endpoint, a judge, model upkeep, skills, the GitHub/Redmine questions, loading the factory or Mission control, manager-dave's hooks) |
| **F** | open its settings file in `$VISUAL` / `$EDITOR` (nano or vi otherwise). It is backed up first, and a change that no longer parses is pointed out with the command to put the old copy back |
| **P** | pause, until P or Enter |
| **Enter** | go on now |

After an edit the CONFIG table is shown again and the countdown starts over. `DAVE_SETUP_DWELL=<seconds>` changes the time (`0` turns it off), and without a terminal setup never waits. The header counts the modules and shows a bar that lights up cyan as they come online (yellow when one needs a look, grey when one was left out). Slow commands run behind a spinner, and their full output goes to `~/.local/state/dave/setup.log`, which setup shows from when one fails.

1. **runtime.mod, kernel.mod, webeyes.mod:** install Node.js, pi and uv into your home folder if they're missing (no sudo).
2. **core.mod:** adds this folder to pi as a package, which loads DAVE's extensions and its `dave`, `coding-task` and `android-files` skills in every project.
3. **guard.mod:** puts a default safety policy in `~/.pi/agent/guard.jsonc` and DAVE's instructions in `~/.pi/agent/AGENTS.md`, **only if you don't already have them** (if you have an `AGENTS.md`, DAVE's is saved beside it as `AGENTS.dave.md`).
4. **brain.mod:** asks for your model endpoint and sets a default model.
5. **repair.mod:** whether DAVE may keep your model list accurate and tagged (default no; **E** asks).
6. **skills.mod:** checks the skill folders pi reads for clashes, then offers the recommended skills once (a no is remembered), installed as plain folders in the shared `~/.agents/skills` ([details](docs/skills.md)).
7. **links.mod:** the optional GitHub and Redmine integrations and helper limits, kept as saved or off by default (**E** asks the questions) (the Redmine connector's packages are downloaded only if you turn Redmine on).
8. **factory.mod** (off by default; **E** loads it): [DAVE Factory](https://github.com/thesawdawg/dave-factory), a second pi package with Dependabot review and merge, tool-builder projects and an 8-bit view of the work. It is cloned into `~/.pi/agent/dave-factory`, or `DAVE_FACTORY_DIR=<path>` uses a copy you already have. Its foreman and world need Node.js 24 or newer.
9. **control.mod** (off by default, **E** loads it; Linux only, needs tmux): [manager-dave](https://github.com/thesawdawg/manager-dave), one dashboard and phone workspace for every agent session on the machine. It installs from PyPI once manager-dave 1.0 is released there; until then it is cloned over SSH into `~/.pi/agent/manager-dave` (`MDAVE_DIR=<path>` uses your copy) and installed with `uv tool install`. It then shows which agent files its hooks would go in (`mdave hooks status`) and asks before adding them; once it is installed, **E** offers the hooks again.
10. ends on the **SYSTEM READY** status screen: every module, its state, what it does, and how it is set up or how to load it. Print it again any time with `node scripts/setup-report.mjs` (`--long` adds what each module does).

Load a module later with `./setup.sh --integrations`, `--factory` or `--manager`. Unattended, `DAVE_FACTORY=1`, `DAVE_MANAGER=1` and `DAVE_MANAGER_HOOKS=1` (or `0`) answer the questions. `--update` also updates the copies setup downloaded, and `--uninstall` removes DAVE Factory from pi too (manager-dave stays, since it watches every agent; it says how to remove it).

Then `cd` into any project and run `pi`. A project's own `.pi/guard.jsonc` replaces the default policy entirely (they are never merged); copy `~/.pi/agent/guard.jsonc` into the project to start from it. Update with `~/.pi/agent/dave/setup.sh --update`, remove with `~/.pi/agent/dave/setup.sh --uninstall` (your policy, instructions, notes and model settings stay). GitHub, Redmine, the judge, DAVE Factory and manager-dave are optional: `~/.pi/agent/dave/setup.sh --integrations`, `--judge`, `--factory` and `--manager`.

### Versions and updates

DAVE has [real versions](docs/versioning.md): every release is a `vX.Y.Z` tag, and [CHANGELOG.md](CHANGELOG.md) says what changed and why it matters. In pi, `/dave version` shows what you have and whether GitHub has something newer, with what is new; `/dave upgrade` asks, then updates. Nothing checks in the background. Commit messages follow Conventional Commits, and a hook checks them in a clone.

Running setup again keeps the model connection you already saved (`./setup.sh --reconfigure` asks again).

## Working on DAVE itself

Linux or macOS: `./setup.sh --dev` does everything above, plus commit-message checks and a DAVE profile in VS Code (it opens this folder there at the end).

## Windows

Windows (PowerShell) has its own script, which still works inside this folder only and does not yet have the account-wide steps above:

```powershell
git clone git@github.com:thesawdawg/agent-dave
cd agent-dave
powershell -ExecutionPolicy Bypass -File setup.ps1
```

Setup asks for the model endpoint's address (press Enter for a local Ollama, `http://localhost:11434`) and your key (press Enter for a local endpoint), checks them, reads the list of models the endpoint offers, and saves the connection in `~/.pi/agent/models.json` (readable only by you; other providers in that file are kept). It never starts pi. As its last step, it opens this folder in VS Code, in its own profile called DAVE: no extensions, and VS Code's built-in AI chat turned off, so DAVE is the only AI in the window. Your usual VS Code setup isn't touched; switch profiles from the gear icon at the bottom left. Then run this in VS Code's terminal (Ctrl + `):

```bash
pi
```

Say yes when pi asks to trust the folder; that lets it load `.pi/`. If VS Code didn't open, open it yourself with `code ~/agent-dave` (or File > Open Folder).

Setup is safe to run again. On a shared machine, remove your key when you're done: `./setup.sh --forget-key` (Windows: `powershell -ExecutionPolicy Bypass -File setup.ps1 -ForgetKey`).

## Docs

**[docs/build-your-own.md](docs/build-your-own.md)** takes you from a fresh computer to your own DAVE: with a model on your own computer through Ollama, or with any OpenAI-compatible endpoint. Then it walks through making each part yours.

Also in `docs/`:

- **[master-dave-candidates.md](docs/master-dave-candidates.md):** proposed coding-agent extensions, MCP servers, skills, and custom builds for review; includes [intent questions](docs/master-dave-questions.md). No additions have been installed.
- **[master-dave-update.md](docs/master-dave-update.md):** proposed `/dave-update` review, verification, and source-PR workflow.
- **[example-project/](docs/example-project/README.md):** a small project with a complete `.pi/` folder, project `AGENTS.md`, `.dave/` notes and a worked `dave_task` walkthrough. Read it to see what a finished setup looks like; DAVE can read it as a reference.
- **[dave-roadmap.md](docs/dave-roadmap.md)** and **[acceptance-checklist.md](docs/acceptance-checklist.md):** planned improvements with to-do markers, and the hand-test list for what is already built.
- **[skill-designer.md](docs/skill-designer.md):** a 20-minute fill-in guide for writing a skill.
- **[resources.md](docs/resources.md):** pi's docs, the Agent Skills spec and related tools.
- **[pi-cli-reference.md](docs/pi-cli-reference.md):** every `pi` command and option.


Configure coding integrations with `./setup.sh --integrations` (also included in
normal setup). It asks for GitHub and Redmine settings and writes personal native
Pi MCP configuration without saving tokens. See the
[setup variables and current limitations](docs/dave-implementation.md#personal-integration-setup).

DAVE also provides `dave_review`, `dave_implement` (isolated Git worktrees), and
`dave_publish_update` (approved draft PRs via GitHub API). Hub installation is
opt-in with `DAVE_HUB_VERSION=<reviewed-version> ./setup.sh --hub`. See the
[completion notes](docs/dave-implementation.md#completion-pass--user-testing-deferred)
for scope and user-testing requirements. These latest additions are untested.

### Guard pattern approvals

When Guard asks, choose **Allow a pattern…** or **Deny a pattern…** for Bash, read, edit, or write. You never have to write a wildcard:

1. **Pick how wide**, from choices written in plain words, narrowest first, climbing the folders of the path in the command one rung at a time. For `ls -la /home/some-other-user/project/project-1/`: *Only this exact command*, *Anything directly in `/home/some-other-user/project`*, *Anything under `/home/some-other-user`, in every folder below it*. For `cat docs/guide.md`: *Only this exact command*, *Any .md file in `docs`* (recommended for a command that only reads), *Anything directly in `docs`*, *Anything under this folder*. The ladder stops before anything too broad (the root, `/home`, your home folder) and, inside your project, at the project itself; a path outside your project gets a heads-up. For a command that changes files (`rm`, `mv`, `cp`…) or for edit and write, the recommended choice is the exact call, the ladder stops at the first folder, and wider ones come with a warning. Shell commands are widened only for familiar file tools and only in their last file argument, which must exist.
2. **Or ask for a suggestion.** *Suggest one for me (AI)…* asks a model, in a clean session that sees only this call and its folder (the `explainer` model, or the session's), to propose a pattern. It is only a proposal: Guard checks that it is a valid pattern that really matches this call, shows it in its own words, and nothing is saved without your yes. Or choose *Type my own…* to write it yourself, with examples in the editor.
3. **Review, then save.** One card shows what the pattern means in words, the pattern itself, and which real files it would cover right now (with examples), plus a heads-up when it is broad. Then choose **Save for this session**, **Save in this project** or **Save everywhere**, or **Change the pattern**.

Secrets, Guard's own files and explicit never-rules stay protected whatever you save. A pattern covers one simple command. **A command with several steps (`a && b`, `a | b`, `a; b`) gets one card for the whole line** (setting `compoundCommands`, default `whole`): the card lists each step that isn't already allowed, steps covered by a rule or pattern pass silently, and the command runs only if every step is approved. To answer each step on its own card (*Allow this step once*, *for the rest of this session*, *Allow a pattern…*, *Always allow*, *Always block*), choose **More… → Answer each step separately**, or set `"compoundCommands": "each-step"` to make that the default — it asks more at first, and what you save fits single commands, so the agent's permissions get tuned as it works. A step with special characters of its own (a redirect, `$(…)`) can't be a pattern; use **Always allow** or answer once. An inline heredoc is read as one unit — `python3 <<'EOF'` shows as *Run inline Python · N lines* (Node, Ruby, Perl, PHP and shell heredocs too, with plain flags such as `--input-type=module`) and a literal `cat <<'EOF' > file` as *Write file · N lines* — with the header and the first few body lines on the card and the rest of the command after it never hidden; press **v** to see the full source. A bare (unquoted) delimiter expands at run time, so those always ask a person and can't be saved. In the review card, **Save in this project** is offered when the folder has its own `.pi/guard.jsonc`, and **Save everywhere** when you have a `~/.pi/agent/guard.jsonc`. Each pattern applies only to its selected tool and working folder.

**Which policy applies, and where saves go.** A folder's own `.pi/guard.jsonc` replaces your `~/.pi/agent/guard.jsonc` in that folder; they are never merged. With neither, the guard asks before every change. A rule or pattern is saved to the file that applies in the folder you are in; when both files exist, **Always allow** asks which one (and says that a rule saved to your user file does not apply in a folder that has its own). Saving never creates a project policy, because a new one would replace your user policy and drop its rules.
Read, edit, write, and Bash permissions are independent.

The rules behind it: `*` matches within one directory; `**` includes subdirectories; `?` matches one
character within a directory. Shell patterns require the same program, flags,
and argument count. Compound commands, shell expansions, and symlink paths
retain normal approval handling. Existing explicit deny rules take precedence.
Patterns must match the pending call before they can be saved; canceling blocks
that call. Every approval step explains that Esc closes the entire approval flow
and blocks the pending call; it does not return to the previous question, and
no new rule is saved. Judge-flagged dangerous calls retain the existing restriction against
saving reusable allow rules.

Use `/guard` to view patterns and `/guard clear-patterns` to clear session
patterns. Session patterns also clear on session start and `/guard on`.
Project patterns live in `.pi/guard.jsonc`, where they can be edited or removed.
PowerShell and other tools retain their existing approval flow.

Pattern approval changes have not been tested; user testing is deferred as requested.
