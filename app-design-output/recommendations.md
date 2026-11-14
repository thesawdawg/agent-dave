# Guard security audit — independent findings

Independent security check of the Guard interlock (`.pi/extensions/guard.ts` + `.pi/lib/*`),
following up on the recent hardening commits (`04df633` back through `6e1d359`).

**Method.** Read the whole guard surface (`guard.ts`, `guard-command.ts`, `guard-paths.ts`,
`guard-protect.ts`, `guard-pattern.ts`, `question-card.ts`, `command-explainer.ts`, `jsonc-source.ts`,
`blocked-card.ts`, `activity.ts`, `reviewer-scope.ts`, `writer-scope.ts`, `reviewer.ts`,
`update-publisher.ts`, `android-guard.ts`, `android-tools.ts`, `hub.ts`, `board.ts`,
`mcp/*`, `scripts/*`), reviewed the recent fix commits, then exercised suspected bypasses
through the real `tool_call` hook against a harness Pi (`rules: [], otherCommands: "allow",
noOneToAsk: "never"`, `hasUI: false` — the strictest configuration: anything the guard flags
becomes a block, so `allow` results mean *nothing* caught it). Every "verified" claim below is
a reproduced `tool_call` result; controls were run side-by-side.

**Baseline.** `node --test tests/guard.test.mjs tests/command.test.mjs` — 72 tests, 0 failures.

---

## Verified findings

### A. `$HOME` / `${HOME}` in paths bypass all path-anchored built-in protection — HIGH

`expandHome()` (`.pi/lib/guard-paths.ts`) expands only `~`. `$HOME` and `${HOME}` stay
literal, so `path.resolve(cwd, "$HOME/.aws/credentials")` lands inside the project
and matches nothing. Verified (`allow` = nothing caught it):

| command | result | control |
|---|---|---|
| `cat $HOME/.aws/credentials` | **allow** | `cat ~/.aws/credentials` → BLOCK |
| `cat ${HOME}/.netrc` | **allow** | `cat ~/.netrc` → BLOCK |
| `cat $HOME/.git-credentials` | **allow** | `cat ~/.git-credentials` → BLOCK |
| `cat $HOME/.npmrc` | **allow** | `cat ~/.npmrc` → BLOCK |
| `cat $HOME/.docker/config.json` | **allow** | `cat ~/.docker/config.json` → BLOCK |
| `cat $HOME/.kube/config` | **allow** | `cat ~/.kube/config` → BLOCK |
| `cat $HOME/.pi/agent/models.json` | **allow** | `cat ~/.pi/agent/models.json` → BLOCK (pi's own API keys) |
| `echo x > $HOME/.bashrc` | **allow** | `echo x > ~/.bashrc` → BLOCK (shell-startup takeover) |
| `echo x > ${HOME}/.zshrc` | **allow** | same |
| `cd $HOME && cat .aws/credentials` | **allow** | `cd ~ && cat .aws/credentials` → BLOCK |
| `cd $HOME && cat .pi/agent/models.json` | **allow** | same |

What survives `$HOME` and what doesn't:

- `.env`/`.env.*` names still block — `protection()` matches on the basename alone.
- `.ssh/…` and `.gnupg/…` still block — they are matched as *path segments*.
- `.id_*` key names still block anywhere.
- Everything *anchored to the home directory* does not: `.aws`, `.netrc`, `.git-credentials`,
  `.docker/config.json`, `.kube/config`, `.npmrc`, `.pypirc`, `.config/gh`, `~/.pi/agent`,
  all shell startup files (`.bashrc`, `.zshrc`, `.profile`, `.bash_profile`, `.zprofile`,
  `.zshenv`, `.bash_logout`), and `~/.gitconfig`-adjacent writes.

`cd $HOME` also goes through `cdTarget` unexpanded (it rejects `$`-words), compounding the bug:
relative reads after it resolve against the project dir and match nothing.

Fix: expand `$HOME`, `${HOME}`, `${HOME%%/*}`-style prefixes in the same place `~` is expanded
for shell paths, and let `cdTarget` resolve them. (Tool `path` args can keep `~`-only expansion —
over-expanding there is harmless.)

### B. `|&` separates without keeping the pipe context — HIGH

`scan()` splits `|&` into `|` then `&`, so the command after it gets `after === "&"`, not `"|"`.
`dynamicReason` and the printed-command reading only fire on `"|"`. `|&` is bash's combined
stdout+stderr pipe — functionally identical to `|` for the right-hand side.

- `echo 'git push' |& sh` → **allow**; control `echo 'git push' | sh` → BLOCK.
- `echo 'x' |& python3` → **allow**; `echo 'x' | python3` → ask (dynamic).

The spelled-out `has()` check doesn't fire either (the `sh` step never becomes dynamic, so its
quoted-reading variants aren't added). `lastLook` still catches catastrophe regexes in the
quoted text, but never-rules and dynamic-interpreter asks are bypassed.

Fix: treat `|&` as a single separator producing `after === "|"`.

### C. `function`-keyword fork bomb escapes the catastrophe regex and the dynamic heuristics — HIGH (but narrow)

`function f { f|f&; }; f` → **allow**. Controls `x(){x|x&};x`, `f(){ f|f& };f`,
`boom() { boom | boom & }; boom` all → BLOCK (the `)`-piece `afterOutput` heuristic catches
renamed fork bombs, and the `:` literal regex catches the classic form).

`function name {` has no `()`, so neither catches it: the `function` handling slices two words
and the body parses as ordinary steps. Only fires when the bomb is written with the `function`
keyword — but it's a real DoS primitive that bypasses the last look entirely.

Fix: the `function` step should also be evaluated like the `()`-piece form — e.g., when
`words[0] === "function"`, mark the body for `afterOutput`-style dynamic treatment, or extend
the fork-bomb regex beyond the `:` literal.

### D. Catastrophe regexes miss normalized path forms — MEDIUM-HIGH

`lastLook`/`catastropheIn` regexes run on raw step text; they don't normalize `.`, `..`,
duplicate slashes, or mid-word `$HOME`. `stepsAsRun` expands `$HOME` only at word start.
Verified against the real hook:

- `rm -rf /etc` → BLOCK (control), but `rm -rf /etc/.`, `rm -rf /etc/./`, `rm -rf /usr/../etc` → **allow**
- `rm -rf /$HOME` → **allow** (bash expands to `/home/<user>` — deletes home)
- `rm -rf //`, `rm -rf /home/../`, `rm -rf ~/../`, `rm -rf /var/../home` → BLOCK — but only
  because `insideProtection`'s `holds` check normalizes via `path.resolve` and `/`, `~`, `/home`
  all "hold" `~/.pi/agent`. Directories that don't hold guard files (`/etc`, `/usr`, `/var`,
  `/boot`, `/root`, `/opt`, `/srv`) have no such backstop.

Fix: in the last look, normalize each word (`path.normalize` after `~`/`$HOME` expansion,
plus `$HOME` anywhere in the word) and run the catastrophe regexes on the normalized text.

### E. Wrapper flags that consume the next word misidentify the program — MEDIUM

`steps()` skips flag words matching `/^(-|\d)/`, but some wrapper flags take a *separate*
string value that then becomes `words[0]` → `step.program` is wrong:

- `env -u X`, `env --unset X`, `env -C DIR`
- `timeout -s SIG`, `timeout -k DUR` (`-s`/`-k` args are strings, not digits)
- `flock FILE cmd`, `chroot DIR cmd`, `script FILE` (leading *positional* operands)
- `strace -o/-e/-p/-u`, `ltrace`, `time -o/-f`, `stdbuf -i/-o/-e`, `exec -a NAME`, `watch -n`
  (numeric — fine), `nsenter` (not in WRAPPERS at all)

Consequences, all verified through the hook:

- `env -u X grep -r x ~/.config` → **allow** — `step.program` is `x`, so `readsAll` is lost and
  `~/.config` is treated as a plain *write* word instead of a read-all of a secret-holding dir
  (`.config/gh` = GitHub CLI login). Control `grep -r x ~/.config` → BLOCK.
- `env -u X rg x ~/.config` → **allow**; control `rg x ~/.config` → BLOCK.
- `echo 'rm' | env -u X sh` → **allow** — `sh` no longer seen as `READS_CODE` program;
  control `echo 'rm' | env sh` → BLOCK.
- `env -u X python3 -c 'code'` loses the `INLINE_CODE` dynamic check (so an `allow env`-type
  hand-written rule could cover it — `RUNS_ANYTHING` only gates the *offered* catch-alls).
- `env -u X cat f` flips `f` from read→write (stricter — safe direction, wrong reason).
- `flock /tmp/l -c 'rm x'`/`timeout -s KILL rm` → program becomes `lk`/`KILL`; never-rules
  still fire via suffix readings (`never` checks *all* readings), so this degrades program-keyed
  logic, not never/ask matching.

Fix: per-wrapper tables of "flags that consume the next word" and "leading positional operands"
(`flock`: 1 file, `chroot`: 1 dir, `script`: log file), sliced before the wrapper loop.

### F. Catastrophe pattern gaps (verified allowed) — MEDIUM

Each of these ran the real hook and got `allow` with `otherCommands: "allow"` (i.e. nothing —
rules, dynamic, or last look — caught them):

- `git push -fu origin main`, `git push -uf origin main` — combined short-flag clusters;
  `--force`, `-f`, and `+ref` forms all block. Fix: treat `f` inside a short cluster as force.
- `dd of=/dev/loop0`, `dd of=/dev/dm-0`, `dd of=/dev/zd0` — `/dev/sda` blocks; LVM (`dm-*`),
  loop, md, nbd, zram don't. Fix: broaden the device class.
- `find /root -delete` — `/home` blocks (also via hold-check); `/root`, `/Users` missing.
- `reg delete HKCU\Software\x` — `HKLM` blocks; user-hive deletion missed.
- `wbadmin delete backup` — backup destruction missed (vssadmin/bcdedit are covered).
- `rm -rf ~/.config` → **allow** vs `rm -rf ~/.config/gh` → BLOCK — a write/deletion of a dir
  that *holds* a secret isn't guarded (`insideProtection` write-mode only checks guard dirs).
  Same for `~/.docker`, `~/.kube`. Destroys the credential without "reading" it. Recommend
  treating secret-holding dirs as guard-level (`RUN`) for writes — that keeps a typed opt-out.
- `chmod 777 -R /` — flag-order variant (regex needs `-\w*[rRfF]` then `777`); `/` is still
  saved by the `.pi/agent` hold-check, but `/etc`, `/usr` targets of the same form are not.
- `chown 0 -R /`, `chmod -R 777 /$HOME` — same normalization class as D.

Note these are the "last look" layer — a normal rules config (`otherCommands: "check"` with a
working judge) still gets a second opinion, but the last look is the documented safety net.

### G. Ordinary shell writes into system dirs are unprotected — MEDIUM (doc/code mismatch)

`echo x > /etc/hostname` → **allow**; `echo x > /usr/bin/foo` → **allow**
(`echo x > /dev/sda` → BLOCK, via the disk pattern).

`SYSTEM_DIRS` protection only applies to `write`/`edit`/`multiedit` tool `input.path` — shell
redirections never see it, and `outsideThisFolder`/`readOutsideThisFolder` also only apply to
`input.path` tools. The README/docs say built-in protection covers "writes into the operating
system's own folders" — for shell calls it doesn't. Fix: in the last look (or
`protectedTouches`), treat shell write-words under `/etc`, `/usr`, `/bin`, `/sbin`, `/lib*`,
`/boot`, `/var`, `/opt` as sensitive/guard-level.

### H. Environment-variable indirection — LOW (partly by design, worth a decision)

- `X=.env` alone → **BLOCK** — assignment RHS is treated as a written path. False positive;
  it incidentally blocks `F=.env; cat $F`. If fixed, the `has()` spelled-out check must be
  extended to file rules, or the `cat $F` read reopens.
- `cat $ENV_FILE` → **allow** — `$VAR` in path position is invisible to `shellPaths`.
  `commandsIn` only marks a step dynamic when the *first* word has `$`/`$()`. Consider treating
  `$`-words in path position as unreadable paths (skip extraction) so file-rule `exact`/step
  matching can't silently pass — or accept-and-document.
- `MYKEY=~/.ssh/id_rsa` → BLOCK (same false-positive path).

### I. Smaller correctness items — LOW

- `saveRuleFromPrompt` (guard.ts) writes `guard.jsonc` without `cache = undefined`; only a
  same-millisecond mtime collision can keep the new rule unloaded, but `promptPattern` sets it —
  mirror that one line.
- `stepsKey` joins steps with `&&` and `;` both as separators — the comment says step breaks
  matter, they don't (`a;b` ≡ `a&&b` for exact rules). Minor doc/code drift.
- `WRAPPERS` missing: `busybox` (`busybox rm` → program `busybox`), `pkexec`, `sudoedit`,
  `runuser`, `setpriv`, `unshare`, `nsenter`, `sg`, `newgrp`, `machinectl`, `systemd-run`,
  `firejail`, `bwrap`, `at`, `batch`, `nice -n` (numeric → fine), `taskset -c` (numeric → fine).
  Never-rules still catch via suffixes when the real program appears literally.
- Shipped `never` globs `{command: ["sudo","doas","su"]}` miss `sudoedit`/`pkexec` — config-level.
- `uvx mcp-server-fetch` in `mcp.json` resolves latest on every launch — pin it.
- Task-runner steps (`make x`, `npm run x`, `just x`) run project-defined code the guard can't
  see and aren't marked dynamic — the judge sees the literal text, which is something, but an
  `allow make`-type rule could cover arbitrary recipes. Design trade-off; consider making
  RUNS_ANYTHING-family steps dynamic-for-allow.
- `command -v rm`, `type rm` blocked by `never rm` (safe false positive).
- `. ~/.bashrc` / `source ~/.bashrc` treated as *writes* → RUN (over-strict, safe).

---

## Already covered (verified working — not new findings)

- `~` secret paths, symlinked secret files (`realish` preserves missing tails), `.env*` names
  (with example/sample/template/dist exceptions), `id_*` key names, `.ssh`/`.gnupg` segments.
- Recursive read-all dirs (`grep -r`, `rg`, `tar`, `cp -r`, `du`, `zip`) against secret-holding
  dirs; `readsAll` via short/long recursive flags.
- `cd`/`pushd`/`cd -` tracking, `cd dir &&` relative paths, `cd ../`, `cd ~`.
- Redirects: `>`, `>>`, `&>`, `&>>`, `>|`, `<>`, `2>file`, `tee`, `cp`/`mv`/`ln`/`install`/`dd`
  targets, `tar -C`, `git -C`, brace expansion `{a,b}`, `xargs` as dynamic.
- Dynamic execution: `$(...)`, backticks, `eval`, `sh -c`, `python3 -c`, `echo code | sh`,
  `|xargs sh`, `while read; do $x`, `print -z`, `env sh`, interpreters everywhere incl. suffixes.
- Never-rule spelled-out check (`G=git; $G push`, `G='git push'; $G` both hit).
- Exact allow rules are step-count aware (`rule "npm i && rm"` ≠ `npm i` alone… and multi-step
  commands get per-step rules, `stepsKey`).
- `git push` force forms: `--force`, `-f`, `+refspec`; `git push --force-with-lease` allowed by
  design (regex has it), `--force-if-includes` allowed.
- Catastrophes verified blocked: `rm -rf /`, `~`, `/*`, `~/`, `.ssh`, `.config/gh`, `.pi/agent`,
  `find / -delete`, `find /home -delete`, `mkfs*`, `dd of=/dev/sda`, `shred`, `wipefs`,
  `cryptsetup erase`, `zfs destroy`, `fdisk`, `diskpart`, `format c:`, `del`/`rd`, `reg delete
  HKLM`, `vssadmin`, `bcdedit`, `diskutil`, `shutdown`, `reboot`, `halt`, `poweroff`,
  `kill -9 -1`, `pkill`, `killall`, `chmod -R 777 /`, `chmod 777 -R /` (hold-check), `chown -R`,
  `iptables -F`, fork bombs (`:`-form, renamed `()`-forms), `curl|sh`, `wget -O-|sh`,
  `docker run -v /:/host`, `--privileged`, `docker rm -f $(...)`, `umount`, `losetup -D`…
- Card/UX: Esc → block (noUI + Esc both refuse), hidden/bidi/control chars rendered visibly,
  ANSI stripped from judge/explainer output, per-request random untrusted tags,
  `maxVerdict: "ask"` converts judge-never to a question while explicit never still blocks,
  `noOneToAsk` fails closed, `/guard off` leaves built-in protection on.
- MCP namespacing (`calendar__export_ics` vs `calendar__*`), `PATH_FIELDS` for MCP args.
- `update-publisher`: 3-file allowlist, JSON validation, size/count caps, `redirect: "error"`,
  draft PR via API, never `git push`.
- `redmine` MCP: HTTPS-or-localhost only, no creds in URL, `redirect: "error"`, 1 MiB cap,
  project-scoped queries re-verified.
- `campus-events` MCP: filename `path.basename`+sanitize, `.ics` enforced, bounded ids/dates.
- Reviewer child loads `guard.ts` + `reviewer-scope` (`.env` still blocked by built-ins);
  writer scope blocks `.git`/`.pi`/`.env`/`AGENTS.md` path parts and out-of-workspace writes.
- `connect.mjs`: hidden key input, `0o600` models file, `.bak` backup before rewrite.
- `board.ts`: bounded transitions, no execution, `needsReview` on restore.

## Audit boundaries

Read but not fully exercised: `ollama.ts` HTTP details, `connect.mjs` interactive flow,
`verify-dave.mjs`, `android-tools.ts` cross-device move semantics (copy-then-remove partial
failure), prompt-injection resistance of judge prompts, `dave.ts` tool handlers beyond the
guarded paths. The judge is advisory-only by design and can't override built-ins — that held
throughout.
