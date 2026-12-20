#!/usr/bin/env bash
# Set up DAVE on Linux or macOS, for your whole user account. Nothing here needs sudo.
#
# Setup runs like DAVE booting: a POST screen checks the machine, then each module loads in its own panel, saying what it
# lets DAVE do (ENABLES) and what it changes on this machine (WRITES), then what it has set next to its defaults (CONFIG), and
# it ends on a status screen. Only what has no saved value and no safe default is asked. On a terminal each module stays up
# for DAVE_SETUP_DWELL seconds (3.5; 0 turns it off) once it has finished: E edits it, F opens its file, P pauses.
#
#   ./setup.sh               install pi, Node.js and uv if missing, add DAVE to pi (it then loads in every project folder),
#                            place a default safety policy and AGENTS.md in ~/.pi/agent (never overwriting yours),
#                            connect a model endpoint, keep the model list accurate, install the recommended skills
#                            and offer the GitHub/Redmine integrations, DAVE Factory and manager-dave. Each change to your files asks first.
#   ./setup.sh --dev         the same, plus what you need to work on DAVE itself: commit-message checks and a DAVE profile in VS Code
#
# Later:
#   ./setup.sh --repair-files  check and restore missing DAVE package files from this checkout, without installing anything
#   ./setup.sh --update      move this folder to the newest release (DAVE_REF=<tag or branch> picks another)
#   ./setup.sh --uninstall   take DAVE out of pi again (your settings and notes stay)
#   ./setup.sh --reconfigure ask for the model endpoint again (a saved connection is otherwise kept)
#   ./setup.sh --integrations  configure GitHub, Redmine and worker limits
#   ./setup.sh --manager     install manager-dave (Mission control) and its hooks: from PyPI once released, else cloned
#                            over SSH to ~/.pi/agent/manager-dave (MDAVE_DIR=<path> uses your copy, MDAVE_URL another source).
#                            DAVE_MANAGER=1 or 0 answers the setup question unattended; DAVE_MANAGER_HOOKS=1 adds the hooks too.
#   ./setup.sh --factory     add DAVE Factory to pi (cloned to ~/.pi/agent/dave-factory; DAVE_FACTORY_DIR=<path> uses your copy,
#                            DAVE_FACTORY_URL=<git url> another source). DAVE_FACTORY=1 or 0 answers the setup question unattended.
#   ./setup.sh --forget-key  remove the saved model key (run it on shared machines afterward)
#   ./setup.sh --judge       connect the guard's judge, a separate decision model (advanced); --forget-judge removes it
#
# install.sh (the curl one-liner) only downloads DAVE and then runs this script.
# Safe to run again: anything already installed is kept. Slow commands write their output to
# ~/.local/state/dave/setup.log, which setup points to when one of them fails.
# On Windows, use setup.ps1 instead.
set -euo pipefail
cd "$(dirname "$0")"
HERE="$(pwd -P)"

# The look: boxes, status tags, spinners and the log (ok, warn, fail and note are drawn inside the open box).
# shellcheck source=scripts/panel.sh
. scripts/panel.sh

# Whatever stops setup, the box it was drawing is closed, with where to look.
PI_INSTALLER=''
on_exit() {
  local rc=$?
  [ -n "$PI_INSTALLER" ] && rm -f "$PI_INSTALLER" "$PI_INSTALLER.lib"
  if [ "$PANEL_OPEN" = 1 ]; then
    [ "$rc" -ne 0 ] && { prule; pstat FAIL "Setup stopped here. Slow commands' output: $(tilde "$LOG")"; }
    pclose
  fi
}
trap on_exit EXIT

# Where the installers come from. Override only to use a local mirror.
PI_INSTALL_URL="${PI_INSTALL_URL:-https://pi.dev/install.sh}"
UV_INSTALL_URL="${UV_INSTALL_URL:-https://astral.sh/uv/install.sh}"
VSCODE_MAC_URL="${VSCODE_MAC_URL:-https://update.code.visualstudio.com/latest/darwin-universal/stable}"

# Everything goes in your home folder, where pi's own installer puts it.
NODE_BIN="${XDG_DATA_HOME:-$HOME/.local/share}/pi-node/current/bin"
PI_BIN="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/bin"
UV_BIN="$HOME/.local/bin"
# Whether the terminal that started setup can already find pi (if not, the status screen says how).
PI_FOUND_BEFORE=0; command -v pi >/dev/null 2>&1 && PI_FOUND_BEFORE=1
export PATH="$PI_BIN:$NODE_BIN:$UV_BIN:$PATH"

node_ok() {
  command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 &&
    node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=19)?0:1)' 2>/dev/null
}

AGENT_DIR="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"

# ---------- modules: each step loads one, in its own panel ----------
# Compact, so a panel fits a laptop screen: the header names the module and counts it, with a bar (one cell per module: cyan
# when it came online, yellow when it needs a look, grey when left out, white for the one loading now); the CONFIG divider
# names the file; the bottom edge carries the countdown. Texts are about a line each, cut to one on a TIGHT screen.
STEP=0; TOTAL=0; STATES=()
# module FILE "NAME" "what it is" "ENABLES" "WRITES" ["NEEDS"] [optional]
module() {
  local file="$1" name="$2" i bar='' plain='' count='' title coloured
  EDIT_FN=''; EDIT_LABEL=''; EDIT_FILE=''
  if [ "$TOTAL" -gt 0 ]; then
    STEP=$((STEP + 1))
    for ((i = 1; i <= TOTAL; i++)); do
      plain="$plain$BAR_ON"
      if [ "$i" -lt "$STEP" ]; then
        case "${STATES[i - 1]:-ok}" in ok) bar="$bar$CYAN$BAR_ON" ;; warn) bar="$bar$YELLOW$BAR_ON" ;; *) bar="$bar$DIM$BAR_ON" ;; esac
      elif [ "$i" -eq "$STEP" ]; then bar="$bar$WHITE$BAR_ON"
      else bar="$bar$DIM$BAR_OFF"; fi
      bar="$bar$RESET"
    done
    count="$(printf '%02d/%02d ' "$STEP" "$TOTAL")"
  fi
  title="$count$name $SEP $file${7:+ $SEP optional}"
  coloured="$RESET$DIM$count$RESET$CYAN$name$RESET$DIM $SEP $file${7:+ $SEP optional}$RESET"
  popen single "$title" "$plain" "$bar" "$coloured"
  pbrief "$3"
  [ -n "$4" ] && pbrief ENABLES "$4"
  [ -n "$5" ] && pbrief WRITES "$5"
  [ -n "${6:-}" ] && pbrief NEEDS "$6"
  prule
}
# loaded ID…: the module's last sections. CONFIG (its divider names the file) shows what it has set next to the defaults;
# then a line says what it now lets DAVE do (or would have, and how to load it later). In a full run on a terminal the
# bottom edge then counts down (see below); its E and F keys edit the module and show both sections again.
loaded() {
  local state=warn choice
  while :; do
    if node_ok; then
      node scripts/module-config.mjs "$@" 2>/dev/null || prule
      node scripts/abilities.mjs online "$@" 2>/dev/null || true
      state="$(node scripts/abilities.mjs state "$@" 2>/dev/null || printf warn)"
    fi
    choice=0; countdown || choice=$?
    case "$choice" in
      1) printf '\r'; prule EDIT; "$EDIT_FN" || true ;;
      2) printf '\r'; prule FILE; edit_file "$EDIT_FILE" ;;
      *) break ;;
    esac
  done
  STATES+=("$state")
  pclose
}

# ---------- the countdown: time to read a module, and the keys to pause or edit it ----------
# After a module has done its work, its panel stays up for DAVE_SETUP_DWELL seconds (default 3.5; 0 turns it off), counted
# from then, so a slow step still gets its full time. Only in a full run, on a terminal: scripts and CI never wait.
#   E  edit the module: its own questions, the current values as defaults      P  pause, until P or Enter
#   F  open its settings file in $VISUAL / $EDITOR (backed up first)           Enter  go on now
DWELL="${DAVE_SETUP_DWELL:-3.5}"
EDIT_FN=''; EDIT_LABEL=''; EDIT_FILE=''
# editable "what E does" FUNCTION [FILE]: the keys this module's countdown offers (module resets them).
editable() { EDIT_LABEL="$1"; EDIT_FN="$2"; EDIT_FILE="${3:-}"; }
can_wait() { [ "$TOTAL" -gt 0 ] && [ "$CURSOR" = 1 ] && [ -r /dev/tty ] && (: </dev/tty) 2>/dev/null; }

# countdown: returns 0 to go on, 1 for E, 2 for F. It is drawn in the panel's bottom edge, redrawn in place; the caller then
# finishes that line (pclose, or a divider for an edit).
countdown() {
  can_wait || return 0
  local ticks tick=0 step=1 per=10 key rc paused=0 keys='' left lead text colour
  ticks="$(awk -v d="$DWELL" 'BEGIN { printf "%d", d * 10 }' 2>/dev/null)" || ticks=35
  [ "${ticks:-0}" -gt 0 ] 2>/dev/null || return 0
  # bash 4 and newer can wait a tenth of a second; macOS's bash 3.2 counts in whole seconds.
  [ "${BASH_VERSINFO[0]}" -ge 4 ] && { step=0.1; per=1; }
  # Keys pressed while the module was working don't count.
  while IFS= read -rsn1 -t 0.01 key </dev/tty 2>/dev/null; do :; done
  pmargin
  [ -n "$EDIT_FN" ] && keys="E $EDIT_LABEL $SEP "
  [ -n "$EDIT_FILE" ] && [ -e "$EDIT_FILE" ] && keys="${keys}F ${EDIT_FILE##*/} $SEP "
  while :; do
    left=$(((ticks - tick + 9) / 10))
    if [ "$paused" = 1 ]; then lead="‖ PAUSED"; text="${keys}P resume"; colour="$YELLOW"
    else lead="▸ next in ${left}s"; text="${keys}P pause $SEP Enter go on"; colour="$CYAN"; fi
    # Redrawn in place, so it must never wrap: cut to fit the edge.
    text="${text:0:$((TW - 8 - ${#lead}))}"
    pclose "$lead  $text" "$colour$lead$RESET  $text"
    key=''; rc=0
    IFS= read -rsn1 -t "$step" key </dev/tty 2>/dev/null || rc=$?
    if [ "$rc" -eq 0 ]; then
      case "$key" in
        e|E) [ -n "$EDIT_FN" ] && return 1 ;;
        f|F) [ -n "$EDIT_FILE" ] && [ -e "$EDIT_FILE" ] && return 2 ;;
        p|P) paused=$((1 - paused)) ;;
        '') if [ "$paused" = 1 ]; then paused=0; else return 0; fi ;;
      esac
    elif [ "$paused" = 0 ]; then
      tick=$((tick + per))
      [ "$tick" -ge "$ticks" ] && return 0
    fi
  done
}

# edit_file FILE: opens it in your editor, backed up first; a change that no longer parses is pointed out, with the way back.
edit_file() {
  local file="$1" editor="${VISUAL:-${EDITOR:-}}" backup
  [ -n "$editor" ] || { command -v nano >/dev/null 2>&1 && editor=nano || editor=vi; }
  backup="$file.dave-backup-$(date +%Y%m%d-%H%M%S)"
  cp -p "$file" "$backup"
  # The editor's words are split on purpose, so EDITOR="code --wait" works.
  # shellcheck disable=SC2086
  $editor "$file" </dev/tty >/dev/tty 2>&1 || warn "$editor stopped with an error."
  if cmp -s "$file" "$backup"; then rm -f "$backup"; pnote "No changes to $(tilde "$file")."
  elif node scripts/module-config.mjs check "$file"; then ok "Saved $(tilde "$file"). The old copy: $(tilde "$backup")"
  else warn "Press F to fix it, or put the old copy back: cp $(tilde "$backup") $(tilde "$file")"; fi
}

# The module panels setup.sh also opens on their own (--integrations, --reconfigure, --factory, --manager).
card_brain() { module brain.mod "THE BRAIN" "The model DAVE thinks with: Ollama, or any OpenAI-style endpoint." "reasoning, planning and writing code" "models.json, settings.json (your other providers stay)"; }
card_links() { module links.mod "LINKS + CREW" "GitHub and Redmine links, and helpers working next to DAVE." "issue lookups, draft PRs, parallel reviewers and writers" "dave.json, mcp.json; tokens are never saved" "" optional; }
card_factory() { module factory.mod "THE FACTORY" "Long-running workflows on DAVE, with your sign-off at each gate." "Dependabot merges, tool-builder projects, an 8-bit view" "a clone in ~/.pi/agent/dave-factory, added to pi" "Node.js 24+; gh for Dependabot" optional; }
card_control() { module control.mod "MISSION CONTROL" "manager-dave: every agent session in one dashboard, and on your phone." "see who waits on you; answer and start sessions remotely" "mdave (via uv); a hook per agent, if you say yes" "Linux; tmux" optional; }

# ---------- the Redmine connector's packages ----------
redmine_connector() { spin "Downloading the Redmine connector packages" npm install --prefix mcp/redmine --no-audit --no-fund --no-update-notifier --loglevel=error; }
# True when Redmine is switched on and uses DAVE's built-in connector (an external bridge needs none of these packages).
redmine_needed() {
  node -e 'try { const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).redmine; process.exit(r && r.url && !r.mcpUrl && !r.existingServer ? 0 : 1); } catch { process.exit(1); }' "$AGENT_DIR/dave.json"
}
# The connector's packages are downloaded only once Redmine is enabled through DAVE's own connector.
ensure_redmine() {
  if ! redmine_needed; then :
  elif redmine_connector; then ok "Redmine connector installed"
  elif [ -d mcp/redmine/node_modules/@modelcontextprotocol/sdk ]; then ok "Redmine connector already installed (no network, using the copy in this folder)"
  else warn "Couldn't install the Redmine connector's packages. Check the network, then run ./setup.sh --integrations again."; fi
}

# ---------- DAVE Factory (optional): a second pi package with multi-repo workflows and the tool-builder ----------
# Cloned next to DAVE unless DAVE_FACTORY_DIR names a copy you already have (that copy is never updated by setup).
FACTORY_URL="${DAVE_FACTORY_URL:-git@github.com:thesawdawg/dave-factory}"
FACTORY_DEFAULT_DIR="$AGENT_DIR/dave-factory"
FACTORY_DIR="${DAVE_FACTORY_DIR:-$FACTORY_DEFAULT_DIR}"

# The dave-factory folder pi already loads, if any (pi list prints each package's full path on an indented line).
# Always succeeds (prints nothing when absent), so set -e and pipefail never stop setup here.
factory_installed() {
  local list dir
  list="$(pi list 2>/dev/null)" || true
  while IFS= read -r dir; do
    dir="${dir#"${dir%%[![:space:]]*}"}"
    case "$dir" in /*) [ -f "$dir/bin/dave-factory-build.mjs" ] && { printf '%s' "$dir"; break; } ;; esac
  done <<< "$list"
  return 0
}

# Repair a missing or stale worker path without replacing a working custom configuration.
configure_factory_worker() {
  local result
  if result="$(node "$1/bin/dave-factory-build.mjs" configure-worker "$HERE/skill-packs/worker" --if-needed 2>&1)"; then
    ok "$result"
  else
    warn "Could not configure Factory workers: $result"
  fi
}

# Get dave-factory (clone, or use DAVE_FACTORY_DIR) and add it to pi. Problems are warnings; returns 1 when it is not in pi.
install_factory() {
  local have; have="$(factory_installed)"
  if [ -n "$have" ]; then
    ok "DAVE Factory is already in pi ($(tilde "$have"))"
    configure_factory_worker "$have"
    return 0
  fi
  if [ ! -f "$FACTORY_DIR/bin/dave-factory-build.mjs" ]; then
    if [ -e "$FACTORY_DIR" ]; then warn "$(tilde "$FACTORY_DIR") exists but isn't dave-factory; left it alone. Set DAVE_FACTORY_DIR to your copy."; return 1; fi
    command -v git >/dev/null 2>&1 || { warn "git isn't installed, so DAVE Factory can't be downloaded. Set DAVE_FACTORY_DIR to a copy you have."; return 1; }
    spin "Downloading DAVE Factory" env GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh -o BatchMode=yes}" git clone --quiet "$FACTORY_URL" "$FACTORY_DIR" ||
      { warn "Couldn't download DAVE Factory from $FACTORY_URL (check: ssh -T git@github.com). Or set DAVE_FACTORY_DIR to a copy you have, then run ./setup.sh --factory."; return 1; }
  fi
  spin "Adding DAVE Factory to pi" pi install "$FACTORY_DIR" ||
    { warn "pi couldn't add DAVE Factory. Try:  pi install $FACTORY_DIR"; return 1; }
  ok "DAVE Factory added to pi (from $(tilde "$FACTORY_DIR")). In pi: /factory"
  configure_factory_worker "$FACTORY_DIR"
  # Its foreman and world run the TypeScript with Node directly, which needs Node 24 or newer.
  node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' ||
    warn "DAVE Factory's foreman and world need Node.js 24 or newer; this is $(node --version)."
  command -v gh >/dev/null 2>&1 || pnote "The Dependabot workflows also need gh (GitHub CLI), signed in."
}

# ---------- manager-dave (optional): Mission control, one dashboard and phone workspace for every agent session ----------
# From PyPI once it is released there (1.0 and later), otherwise cloned over SSH (the repo is private until then) and installed
# from that folder. MDAVE_DIR=<path> installs from a copy you already have; MDAVE_URL=<git url> clones another source.
MDAVE_URL="${MDAVE_URL:-git@github.com:thesawdawg/manager-dave}"
MDAVE_DEFAULT_DIR="$AGENT_DIR/manager-dave"
MDAVE_DIR="${MDAVE_DIR:-$MDAVE_DEFAULT_DIR}"
MDAVE_PYPI='manager-dave[remote]>=1.0'

# mdave hooks status, drawn in the panel (its table is sized to fit).
hooks_table() {
  local line
  while IFS= read -r line; do pcode "$line"; done < <(COLUMNS="$IW" mdave hooks status 2>&1 | sed 's/\x1b\[[0-9;]*[A-Za-z]//g' | grep -v '^[[:space:]]*$')
}

# Install mdave with uv, then offer its hooks. Returns 1 when mdave is not installed.
install_manager() {
  [ "$(uname -s)" = Linux ] || { warn "manager-dave runs on Linux only; skipped."; return 1; }
  command -v uv >/dev/null 2>&1 || { warn "uv isn't installed, so manager-dave can't be. Run ./setup.sh first."; return 1; }
  command -v tmux >/dev/null 2>&1 || warn "manager-dave runs its sessions in tmux, which isn't installed (Ubuntu: sudo apt install tmux)."
  if command -v mdave >/dev/null 2>&1; then
    ok "manager-dave is already installed ($(mdave --version 2>/dev/null | head -n 1))"
  # Quiet on purpose: until the 1.0 release, not finding it on PyPI is the expected answer.
  elif spin "Looking for manager-dave on PyPI" sh -c 'uv tool install --quiet --prerelease allow "$1" >/dev/null 2>&1' sh "$MDAVE_PYPI"; then
    ok "manager-dave installed from PyPI"
  else
    pnote "manager-dave isn't on PyPI yet; installing it from its repository."
    if [ ! -f "$MDAVE_DIR/pyproject.toml" ]; then
      if [ -e "$MDAVE_DIR" ]; then warn "$(tilde "$MDAVE_DIR") exists but isn't manager-dave; left it alone. Set MDAVE_DIR to your copy."; return 1; fi
      command -v git >/dev/null 2>&1 || { warn "git isn't installed, so manager-dave can't be downloaded. Set MDAVE_DIR to a copy you have."; return 1; }
      spin "Downloading manager-dave" env GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh -o BatchMode=yes}" git clone --quiet "$MDAVE_URL" "$MDAVE_DIR" ||
        { warn "Couldn't download manager-dave from $MDAVE_URL (check: ssh -T git@github.com). Or set MDAVE_DIR to a copy you have, then run ./setup.sh --manager."; return 1; }
    fi
    spin "Installing manager-dave" uv tool install --quiet --prerelease allow "manager-dave[remote] @ $MDAVE_DIR" ||
      { warn "uv couldn't install manager-dave from $(tilde "$MDAVE_DIR")."; return 1; }
    ok "manager-dave installed from $(tilde "$MDAVE_DIR")"
  fi
  hash -r
  command -v mdave >/dev/null 2>&1 || { warn "mdave was installed but isn't on PATH. Open a new terminal."; return 1; }
  offer_hooks
}

# True when some agent has no hooks yet (or only some of them).
hooks_missing() { COLUMNS=200 mdave hooks status 2>/dev/null | grep -Eq ' (absent|partial|stale) '; }

# Hooks are how Mission control sees inside each agent session. The table shows which agent files they go in, before you answer.
offer_hooks() {
  hooks_table
  if hooks_missing; then
    pnote "A hook is one entry in that agent's settings file; every other setting stays. Remove them any time: mdave hooks remove"
    if pask DAVE_MANAGER_HOOKS "Add manager-dave's hooks to the agents above?" y; then
      if spin "Adding the hooks" mdave hooks install -y; then ok "Hooks added (the exact changes are in $(tilde "$LOG"))"; hooks_table
      else warn "Some hooks weren't added. Later: mdave hooks install"; fi
    else pnote "No hooks added. Later: mdave hooks install (it shows each change first)"; fi
  else
    ok "Its hooks are in place"
  fi
  pnote "The dashboard: mdave. The phone workspace: mdave web setup (see manager-dave's docs/remote.md)."
}

# ---------- what E does in each module's countdown ----------
edit_brain()  { node scripts/connect.mjs --reconfigure || true; }
edit_upkeep() { node scripts/connections.mjs setup --ask || true; }
edit_skills() { node scripts/skills.mjs install || true; }
edit_links()  { node scripts/configure-dave.mjs || true; ensure_redmine; }
edit_judge()  { node scripts/connect.mjs --judge || true; }
# Loading one makes E a no-op for the rest of its countdown.
load_factory() { install_factory && { pnote "Restart pi, or type /reload in it."; editable "" "" "$EDIT_FILE"; }; return 0; }
load_manager() { install_manager && editable "hooks" offer_hooks; return 0; }

# Check local package files before Pi loads them; Pi does not copy local packages.
check_package_files() { node "$HERE/scripts/ensure-package-files.mjs" "$HERE"; }

# ---------- commands that do one thing ----------
case "${1:-}" in
  --repair-files)
    node_ok || fail "Run ./setup.sh first; package repair needs Node.js."
    check_package_files; exit 0 ;;
  --factory)
    card_factory
    { node_ok && command -v pi >/dev/null 2>&1; } || fail "Run ./setup.sh first; DAVE Factory needs pi."
    check_package_files || fail "DAVE package files are incomplete."
    install_factory && pnote "Restart pi, or type /reload in it." || true
    loaded factory; exit 0 ;;
  --manager)
    card_control
    install_manager || true
    loaded control; exit 0 ;;
  --forget-key)
    popen single "brain.mod $SEP FORGET KEY"
    node_ok || fail "Node.js isn't installed, so there's no saved key to remove."
    node scripts/connect.mjs --forget-key
    pclose; exit 0 ;;
  --hub)
    popen single "hub.mod $SEP DAVE HUB"
    node_ok || fail "Run ./setup.sh first; Hub setup needs Node.js."
    node scripts/setup-hub.mjs
    pclose; exit 0 ;;
  --integrations)
    card_links
    node_ok || fail "Run ./setup.sh first; integration setup needs Node.js."
    node scripts/configure-dave.mjs
    ensure_redmine
    loaded github redmine crew; exit 0 ;;
  --reconfigure)
    card_brain
    node_ok || fail "Run ./setup.sh first; this needs Node.js."
    node scripts/connect.mjs --reconfigure
    loaded brain; exit 0 ;;
  --judge|--forget-judge)
    popen single "guard.mod $SEP THE JUDGE"
    node_ok || fail "Run ./setup.sh first; the judge setup needs its Node.js."
    node scripts/connect.mjs "$1"
    pclose; exit 0 ;;
esac

if [ "${1:-}" = "--update" ]; then
  popen single "SYSTEM UPDATE" "agent-dave"
  command -v git >/dev/null 2>&1 || fail "git isn't installed, so DAVE can't be updated here."
  git rev-parse --git-dir >/dev/null 2>&1 || fail "$HERE isn't a git copy of DAVE."
  spin "Checking for new versions" git fetch --tags --quiet || fail "Couldn't reach GitHub. Check the network."
  # Installs follow the newest release tag (DAVE_REF=<tag or branch> picks another; DAVE_REF=main follows main).
  ref="${DAVE_REF:-$(git tag --list 'v[0-9]*.[0-9]*.[0-9]*' --sort=-v:refname | head -n 1)}"
  if [ -z "$ref" ]; then git pull --ff-only --quiet || fail "Couldn't update: this folder has changes of its own or has left its branch."
  else git checkout --quiet "$ref" || fail "Couldn't switch to $ref: this folder has changes of its own, or there is no such version."
    git symbolic-ref -q HEAD >/dev/null && { git pull --ff-only --quiet || fail "Couldn't update branch $ref."; }; fi
  if node_ok; then ensure_redmine; else warn "Node.js isn't available, so the Redmine connector's packages weren't refreshed."; fi
  # Only the copy setup downloaded is updated; a DAVE_FACTORY_DIR copy is yours to manage.
  if [ -d "$FACTORY_DEFAULT_DIR/.git" ]; then
    if git -C "$FACTORY_DEFAULT_DIR" pull --ff-only --quiet; then ok "DAVE Factory is now at $(git -C "$FACTORY_DEFAULT_DIR" describe --tags --always)"
    else warn "Couldn't update DAVE Factory in $(tilde "$FACTORY_DEFAULT_DIR"): it has changes of its own or has left its branch."; fi
  fi
  # manager-dave: the copy setup cloned is pulled and reinstalled; a PyPI install is upgraded; your own checkout is left alone.
  if [ -d "$MDAVE_DEFAULT_DIR/.git" ] && command -v uv >/dev/null 2>&1; then
    if git -C "$MDAVE_DEFAULT_DIR" pull --ff-only --quiet && spin "Reinstalling manager-dave" uv tool install --quiet --reinstall --prerelease allow "manager-dave[remote] @ $MDAVE_DEFAULT_DIR"; then ok "manager-dave updated from $(tilde "$MDAVE_DEFAULT_DIR")"
    else warn "Couldn't update manager-dave in $(tilde "$MDAVE_DEFAULT_DIR")."; fi
  elif receipt="$(uv tool dir 2>/dev/null)/manager-dave/uv-receipt.toml" && [ -f "$receipt" ] && ! grep -Eq 'path|editable|git' "$receipt"; then
    spin "Upgrading manager-dave" uv tool upgrade --quiet manager-dave && ok "manager-dave upgraded from PyPI" || warn "Couldn't upgrade manager-dave."
  fi
  # A new checkout may bring a new safety template. With a terminal, offer to merge it into the
  # user's guard.jsonc; without one (/dave upgrade), just say whether an upgrade is waiting.
  if node_ok; then
    if [ -t 0 ]; then node "$HERE/scripts/policy-update.mjs" --agent-dir "$AGENT_DIR" --repo "$HERE" || warn "Policy check skipped: it didn't finish."
    else node "$HERE/scripts/policy-update.mjs" --agent-dir "$AGENT_DIR" --repo "$HERE" --check || warn "Policy check skipped: it didn't finish."; fi
  fi
  ok "DAVE is now at $(git describe --tags --always)."
  pnote "Restart pi, or type /reload in it."
  pclose; exit 0
fi

if [ "${1:-}" = "--uninstall" ]; then
  popen single "UNLOAD DAVE"
  command -v pi >/dev/null 2>&1 || fail "pi isn't installed, so there's nothing to remove."
  pi remove "$HERE" >/dev/null 2>&1 && ok "DAVE removed from pi." || warn "pi didn't list DAVE from $HERE."
  # DAVE Factory runs on DAVE, so it goes too.
  factory="$(factory_installed)"
  if [ -n "$factory" ]; then
    pi remove "$factory" >/dev/null 2>&1 && ok "DAVE Factory removed from pi." || warn "Couldn't remove DAVE Factory: pi remove $factory"
  fi
  prule
  pline "Left in place; delete them by hand if you want them gone:" "$BOLD"
  prow FILES "$(tilde "$AGENT_DIR")/ guard.jsonc, guard.base.jsonc, AGENTS.md, guard-models.json, guard-audit.jsonl, dave.json"
  prow DAVE "$(tilde "$HERE")"
  [ -n "$factory" ] && prow FACTORY "$(tilde "$factory") and its state in ~/.dave-factory"
  # manager-dave watches every agent, not just DAVE, so it stays; this is how to take it out.
  command -v mdave >/dev/null 2>&1 && prow CONTROL "manager-dave stays (it watches every agent). Remove: mdave hooks remove, then uv tool uninstall manager-dave"
  pclose; exit 0
fi

DEV=0
[ "${1:-}" = "--dev" ] && DEV=1
case "${1:-}" in ""|--dev) ;; *) popen single "SETUP"; fail "Unknown option ${1}. See the top of setup.sh for what it accepts." ;; esac

# ---------- BIOS: who DAVE is, the machine, and the power-on self test ----------
TOTAL=11; [ "$DEV" = 1 ] && TOTAL=12
{ printf '== %s  setup.sh %s\n' "$(date '+%F %T')" "${1:-}"; } > "$LOG" 2>/dev/null || true

# check NAME: "NAME ✓" when the command is here, coloured; the plain width goes to CHECK_W.
CHECKS=''; CHECKS_W=0; MISSING=''
check() { # check NAME required|optional|later
  local mark colour
  if command -v "$1" >/dev/null 2>&1; then mark="$MARK_OK"; colour="$GREEN"
  elif [ "$2" = required ]; then mark="$MARK_NO"; colour="$RED"; MISSING="$MISSING $1"
  elif [ "$2" = optional ]; then mark="$MARK_NO"; colour="$YELLOW"
  else mark="$MARK_OFF"; colour="$DIM"; fi
  CHECKS="$CHECKS$1 $colour$mark$RESET  "; CHECKS_W=$((CHECKS_W + ${#1} + 4))
}
bios() {
  local version os cpu mem i=0 line text legend="$MARK_OFF = loads below"
  local -a side
  version="$(git describe --tags --always 2>/dev/null || sed -n 's/.*"version": *"\([^"]*\)".*/v\1/p' package.json | head -n 1)"
  os="$(uname -s | tr '[:upper:]' '[:lower:]') $(uname -m)"
  cpu="$(getconf _NPROCESSORS_ONLN 2>/dev/null || printf '?')"
  case "$(uname -s)" in
    Linux) mem="$(awk '/^MemTotal/ { printf "%d GB", $2 / 1048576 + 0.5 }' /proc/meminfo 2>/dev/null)" ;;
    Darwin) mem="$(( $(sysctl -n hw.memsize 2>/dev/null || echo 0) / 1073741824 )) GB" ;;
  esac
  side=('' "Digital Assistant for" "Various Endeavors" '' "$os $SEP $cpu cpu${mem:+ $SEP $mem}")
  popen double "DAVE BIOS" "agent-dave ${version:-?}"
  while IFS= read -r line; do
    printf -v text '%-26s%s' "$line" "${side[i]:-}"
    _row "${#text}" "${TINT[i % 5]}$(printf '%-26s' "$line")$RESET$BOLD${side[i]:-}"
    i=$((i + 1))
  done < scripts/banner.txt
  prule
  check curl required; check tar required
  [ "$(uname -s)" = Linux ] && check xz required
  check git optional
  _row $((9 + CHECKS_W)) "${BOLD}POST     $RESET$CHECKS"
  CHECKS=''; CHECKS_W=0
  if node_ok; then check node later; else CHECKS="${CHECKS}node $DIM$MARK_OFF$RESET  "; CHECKS_W=$((CHECKS_W + 8)); fi
  check pi later; check uv later
  _row $((9 + CHECKS_W + ${#legend})) "${BOLD}FOUND    $RESET$CHECKS$DIM$legend"
  [ -n "$MISSING" ] && fail "This machine is missing:$MISSING. They need an administrator to install (Ubuntu: sudo apt install$MISSING)."
  command -v git >/dev/null 2>&1 || pnote "git isn't installed. This copy of DAVE still works; updating it later needs git."
  prow BOOT "$TOTAL modules. Each says what it ENABLES in DAVE and what it WRITES on this machine. No sudo, and nothing of yours changes without a yes."
  [ "$DEV" = 1 ] && prow MODE "developer: commit-message checks and a DAVE profile in VS Code too"
  prow LOG "$(tilde "$LOG")"
  pclose
}
[ "$FANCY" = 1 ] && TINT=("$CYAN" "$CYAN" "$CYAN" "$BLUE" "$BLUE") || TINT=('' '' '' '' '')
bios

# pi's installer is the source of truth for where pi and its Node.js live.
PI_INSTALLER="$(mktemp "${TMPDIR:-/tmp}/pi-install.XXXXXX")"
get_pi_installer() {
  [ -s "$PI_INSTALLER" ] && return 0
  spin "Downloading pi's installer" curl -fsSL "$PI_INSTALL_URL" -o "$PI_INSTALLER" || fail "Couldn't download pi's installer from pi.dev. Check the network, or use the offline bundle."
}

# ---------- 01 Node.js (pi's own standalone copy, no sudo) ----------
module runtime.mod "NODE RUNTIME" "Node.js runs pi and DAVE's tools; a private copy if yours is too old." "everything after this: pi, DAVE's tools, the guard" "~/.local/share/pi-node, only if needed"
if node_ok; then
  ok "Node.js $(node --version) is already here"
else
  get_pi_installer
  # Reuse the installer's own verified Node.js download, without running the rest of it.
  [ "$(tail -n 1 "$PI_INSTALLER")" = 'pi_installer_main "$@"' ] || fail "pi's installer has changed shape; install pi by hand from https://pi.dev, then run ./setup.sh again."
  sed '$d' "$PI_INSTALLER" > "$PI_INSTALLER.lib"
  spin "Installing Node.js (a private copy)" sh -c 'set -eu; . "$1"; install_node_standalone' sh "$PI_INSTALLER.lib" || fail "Couldn't install Node.js."
  hash -r
  node_ok || fail "Node.js installed, but it doesn't run. Ask for help."
  ok "Node.js $(node --version), in $(tilde "$(dirname "$NODE_BIN")")"
fi
loaded runtime

# ---------- 02 pi ----------
module kernel.mod "PI KERNEL" "pi, the coding agent DAVE runs inside." "a terminal agent in every project folder" "~/.pi/agent/bin; a PATH line in your shell profile"
if command -v pi >/dev/null 2>&1 && pi --version >/dev/null 2>&1; then
  ok "pi $(pi --version 2>/dev/null | head -n 1) is already installed"
else
  get_pi_installer
  # Run the installer with no terminal attached, so it takes its defaults:
  # install pi, and don't stop to ask whether to start it.
  spin "Installing pi" node -e '
    const { spawn } = require("child_process");
    const child = spawn("sh", [process.argv[1]], { detached: true, stdio: ["ignore", "inherit", "inherit"] });
    child.on("exit", (code) => process.exit(code ?? 1));' "$PI_INSTALLER" || fail "pi's installer stopped with an error (shown above)."
  hash -r
  command -v pi >/dev/null 2>&1 || fail "pi installed, but it can't be found in $PI_BIN."
  ok "pi $(pi --version 2>/dev/null | head -n 1)"
fi
# New terminals need to find pi and uv too.
profile="$HOME/.bashrc"
case "${SHELL:-}" in */zsh) profile="${ZDOTDIR:-$HOME}/.zshrc" ;; esac
path_line='export PATH="$HOME/.pi/agent/bin:$HOME/.local/bin:$PATH"'
if ! grep -Fqx "$path_line" "$profile" 2>/dev/null; then
  printf '\n# Added by agent-dave setup: pi and uv\n%s\n' "$path_line" >> "$profile"
  ok "Added pi and uv to your PATH in $(tilde "$profile")"
fi
loaded pi

# ---------- 03 uv (runs the fetch server) ----------
module webeyes.mod "WEB EYES" "A small fetch server, run by uv, for reading web pages." "reading docs, issues and pages by URL" "uv and uvx in ~/.local/bin"
if [ -x "$UV_BIN/uvx" ]; then
  ok "uv $("$UV_BIN/uv" --version 2>/dev/null | cut -d' ' -f2) is already installed"
else
  install_uv() { curl -LsSf "$UV_INSTALL_URL" | env UV_INSTALL_DIR="$UV_BIN" UV_NO_MODIFY_PATH=1 sh -s -- --quiet; }
  spin "Installing uv" install_uv || fail "Couldn't install uv."
  hash -r
  [ -x "$UV_BIN/uvx" ] || fail "uv installed, but uvx isn't in $UV_BIN. Ask for help."
  ok "uv $("$UV_BIN/uv" --version 2>/dev/null | cut -d' ' -f2), in $(tilde "$UV_BIN")"
fi
# pi starts the fetch server by running uvx, so put uvx right next to pi:
# wherever your terminal finds pi, pi finds uvx too.
pi_dir="$(dirname "$(command -v pi)")"
if [ "$pi_dir" != "$UV_BIN" ]; then
  if ln -sf "$UV_BIN/uv" "$pi_dir/uv" 2>/dev/null && ln -sf "$UV_BIN/uvx" "$pi_dir/uvx" 2>/dev/null; then
    ok "uvx linked next to pi, in $(tilde "$pi_dir")"
  else
    warn "Couldn't link uvx next to pi. If /mcp shows fetch as failed, open a new terminal and start pi again."
  fi
fi
if spin "Warming up the fetch server" uvx mcp-server-fetch --help; then ok "Fetch server ready"
else warn "Couldn't download the fetch server. DAVE will still work; web pages won't."; fi
loaded web

# ---------- 04 DAVE in every project ----------
module core.mod "THE CORE" "DAVE inside pi, loaded from this folder in every project." "the task board, plans and evidence; /dave everywhere" "pi's package list (~/.pi/agent/settings.json)"
check_package_files || fail "DAVE package files are incomplete."
if pi list 2>/dev/null | grep -Fq "$HERE"; then ok "DAVE is already in pi's package list"
else spin "Adding DAVE to pi" pi install "$HERE" || fail "pi couldn't add DAVE from $HERE. Try:  pi install $HERE"; ok "DAVE added to pi (extensions and skills from $(tilde "$HERE"))"; fi
editable "" "" "$AGENT_DIR/settings.json"
loaded core

# ---------- 05 the guard and DAVE's instructions ----------
module guard.mod "THE GUARD" "Risky commands wait for your yes; secrets stay out of view." "approval cards, secret redaction, house rules" "guard.jsonc, AGENTS.md in ~/.pi/agent, only if missing"
mkdir -p "$AGENT_DIR"
if [ -e "$AGENT_DIR/guard.jsonc" ]; then ok "Kept your safety policy ($(tilde "$AGENT_DIR")/guard.jsonc)"
else sed "s|\./dave/\.pi/guard\.schema\.json|$HERE/.pi/guard.schema.json|" templates/guard.jsonc > "$AGENT_DIR/guard.jsonc" &&
  cp templates/guard.jsonc "$AGENT_DIR/guard.base.jsonc" &&
  ok "Default safety policy for folders without their own: $(tilde "$AGENT_DIR")/guard.jsonc"; fi
if [ ! -e "$AGENT_DIR/AGENTS.md" ]; then cp AGENTS.md "$AGENT_DIR/AGENTS.md" && ok "DAVE's instructions: $(tilde "$AGENT_DIR")/AGENTS.md (edit it to make DAVE yours)"
elif cmp -s AGENTS.md "$AGENT_DIR/AGENTS.md"; then ok "Your AGENTS.md is already DAVE's"
else cp AGENTS.md "$AGENT_DIR/AGENTS.dave.md"; warn "You already have an AGENTS.md, so DAVE's is saved beside it as AGENTS.dave.md. Merge what you want."; fi
editable "connect a judge" edit_judge "$AGENT_DIR/guard.jsonc"
loaded guard

# ---------- 06 the model ----------
card_brain
editable "change endpoint" edit_brain "$AGENT_DIR/models.json"
node scripts/connect.mjs
loaded brain

# ---------- 07 keeping the model list accurate ----------
module repair.mod "SELF-REPAIR" "Checks your models still exist, and tags what each one can do." "the right model per job; a broken default fixed" "models.json, settings.json, backed up, only with a yes" "" optional
editable "allow / refuse" edit_upkeep
node scripts/connections.mjs setup
loaded upkeep

# ---------- 08 skills ----------
module skills.mod "SKILL LIBRARY" "Manuals DAVE opens only when a task needs one." "reviews, docs, app design and more, on demand" "~/.agents/skills (shared with your other agents)"
editable "install / tidy" edit_skills
node scripts/skills.mjs setup || warn "Skills were not installed (see above). Later: node scripts/skills.mjs install"
loaded skills

# ---------- 09 personal coding integrations ----------
card_links
editable "answer the questions" edit_links "$AGENT_DIR/dave.json"
# Saved choices are kept and unset ones take their defaults, without questions: E asks them.
DAVE_KEEP=1 node scripts/configure-dave.mjs
ensure_redmine
loaded github redmine crew

# ---------- 10 DAVE Factory (optional extension) ----------
card_factory
# Off unless you load it (E, or DAVE_FACTORY=1 unattended).
if [ -n "$(factory_installed)" ] || [ "${DAVE_FACTORY:-}" = 1 ]; then install_factory || true
else pnote "Not loaded: off is the default."; fi
[ -n "$(factory_installed)" ] || editable "load it" load_factory
[ -f "$HOME/.dave-factory/config.json" ] && EDIT_FILE="$HOME/.dave-factory/config.json"
loaded factory

# ---------- 11 Mission control: manager-dave (optional) ----------
card_control
# Off unless you load it (E, or DAVE_MANAGER=1 unattended). Once it is installed, E offers the hooks.
if command -v mdave >/dev/null 2>&1; then
  ok "manager-dave is installed ($(mdave --version 2>/dev/null | head -n 1))"
  hooks_missing && pnote "Some agents have no hooks yet, so Mission control can't see their sessions."
elif [ "${DAVE_MANAGER:-}" = 1 ]; then install_manager || true
else pnote "Not loaded: off is the default."; fi
if command -v mdave >/dev/null 2>&1; then editable "hooks" offer_hooks; else editable "load it" load_manager; fi
loaded control

# ---------- 12 VS Code (--dev: where you edit DAVE and run pi) ----------
if [ "$DEV" = 1 ]; then
  module workbench.mod "WORKBENCH" "VS Code in its own DAVE profile, for working on DAVE (--dev)." "editing DAVE, with DAVE in the terminal" "git hooksPath here; a DAVE profile in VS Code"
  # Working on DAVE itself: commit messages are checked against Conventional Commits (a normal install never commits).
  if [ -d .git ] && command -v git >/dev/null 2>&1; then
    git config core.hooksPath .githooks && ok "Commit messages here are checked (type(scope): description)"
  fi
  # On a Mac, VS Code's code command lives inside the app. Link it next to uv,
  # which is already on your PATH, so every terminal finds it.
  link_mac_code() { # link_mac_code <path to Visual Studio Code.app>
    [ -x "$1/Contents/Resources/app/bin/code" ] && mkdir -p "$UV_BIN" && ln -sf "$1/Contents/Resources/app/bin/code" "$UV_BIN/code"
  }
  if ! command -v code >/dev/null 2>&1 && [ "$(uname -s)" = Darwin ]; then
    for app in "/Applications/Visual Studio Code.app" "$HOME/Applications/Visual Studio Code.app"; do
      [ -d "$app" ] && link_mac_code "$app" && ok "Added VS Code's code command, in $UV_BIN" && break
    done
    if ! command -v code >/dev/null 2>&1; then
      # Not installed: unpack it into your own Applications folder, which needs no admin.
      vscode_zip="$(mktemp "${TMPDIR:-/tmp}/vscode.XXXXXX")"
      if spin "Downloading VS Code" curl -fsSL "$VSCODE_MAC_URL" -o "$vscode_zip" && mkdir -p "$HOME/Applications" &&
         ditto -x -k "$vscode_zip" "$HOME/Applications" && link_mac_code "$HOME/Applications/Visual Studio Code.app"; then
        ok "VS Code installed in ~/Applications"
      fi
      rm -f "$vscode_zip"
    fi
    hash -r
  fi
  # Opened from here, VS Code starts with this script's PATH, so its terminal finds pi. The DAVE profile starts empty: no
  # extensions, so nothing else competes with DAVE. Skipped without a screen (an SSH session, for example).
  has_screen() { [ "$(uname -s)" = Darwin ] || [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; }
  prule
  if command -v code >/dev/null 2>&1; then
    if has_screen && code --profile DAVE "$PWD" >/dev/null 2>&1; then pline "◆ WORKBENCH ONLINE  this folder is open in VS Code's DAVE profile; start DAVE in its terminal with pi" "$CYAN"
    else pline "◆ WORKBENCH ONLINE  open it with: code --profile DAVE $(tilde "$HERE")" "$CYAN"; fi
    STATES+=(ok)
  elif [ "$(uname -s)" = Darwin ]; then
    warn "Couldn't install VS Code. Get it from https://code.visualstudio.com, then run ./setup.sh --dev again."; STATES+=(warn)
  else
    # Linux has no way to install VS Code without sudo that keeps its security sandbox on.
    warn "VS Code isn't installed, and installing it needs an administrator: sudo snap install code --classic (Ubuntu), or the .deb or .rpm from https://code.visualstudio.com."; STATES+=(warn)
  fi
  pclose
fi

# ---------- the status screen ----------
report=(--setup --log "$LOG")
[ "$PI_FOUND_BEFORE" = 1 ] || report+=(--profile "$profile")
node scripts/setup-report.mjs "${report[@]}" || true
