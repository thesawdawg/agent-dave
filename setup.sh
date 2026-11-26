#!/usr/bin/env bash
# Set up DAVE on Linux or macOS, for your whole user account. Nothing here needs sudo.
#
#   ./setup.sh               install pi, Node.js and uv if missing, add DAVE to pi (it then loads in every project folder),
#                            place a default safety policy and AGENTS.md in ~/.pi/agent (never overwriting yours),
#                            connect a model endpoint, keep the model list accurate, install the recommended skills
#                            and offer the GitHub/Redmine integrations and DAVE Factory. Each change to your files asks first.
#   ./setup.sh --dev         the same, plus what you need to work on DAVE itself: commit-message checks and a DAVE profile in VS Code
#
# Later:
#   ./setup.sh --update      move this folder to the newest release (DAVE_REF=<tag or branch> picks another)
#   ./setup.sh --uninstall   take DAVE out of pi again (your settings and notes stay)
#   ./setup.sh --reconfigure ask for the model endpoint again (a saved connection is otherwise kept)
#   ./setup.sh --integrations  configure GitHub, Redmine and worker limits
#   ./setup.sh --factory     add DAVE Factory to pi (cloned to ~/.pi/agent/dave-factory; DAVE_FACTORY_DIR=<path> uses your copy,
#                            DAVE_FACTORY_URL=<git url> another source). DAVE_FACTORY=1 or 0 answers the setup question unattended.
#   ./setup.sh --forget-key  remove the saved model key (run it on shared machines afterward)
#   ./setup.sh --judge       connect the guard's judge, a separate decision model (advanced); --forget-judge removes it
#
# install.sh (the curl one-liner) only downloads DAVE and then runs this script.
# Safe to run again: anything already installed is kept.
# On Windows, use setup.ps1 instead.
set -euo pipefail
cd "$(dirname "$0")"

# ---------- look and feel: colour, spinners and a progress bar only on a real terminal (never with NO_COLOR) ----------
FANCY=0
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ] && [ "${TERM:-dumb}" != dumb ]; then FANCY=1; fi
if [ "$FANCY" = 1 ]; then
  RESET=$'\033[0m'; BOLD=$'\033[1m'; DIM=$'\033[2m'; RED=$'\033[31m'; GREEN=$'\033[32m'; YELLOW=$'\033[33m'; CYAN=$'\033[1;36m'
  TINT=($'\033[1;36m' $'\033[1;36m' $'\033[1;96m' $'\033[1;96m' $'\033[1;94m')
else
  RESET=''; BOLD=''; DIM=''; RED=''; GREEN=''; YELLOW=''; CYAN=''; TINT=('' '' '' '' '')
fi
ok()   { printf '  %s✓%s %s\n' "$GREEN" "$RESET" "$1"; }
warn() { printf '  %s!%s %s\n' "$YELLOW" "$RESET" "$1"; }
fail() { printf '  %s✗%s %s\n' "$RED" "$RESET" "$1"; exit 1; }
tilde() { printf '%s' "${1/#$HOME/\~}"; }
note() { printf '  %s%s%s\n' "$DIM" "$1" "$RESET"; }

# A step header with a progress bar and a line saying why the step exists: step "Title" "why".
STEP=0; TOTAL=9
step() {
  STEP=$((STEP + 1))
  local bar='' i
  for ((i = 1; i <= TOTAL; i++)); do if [ "$i" -le "$STEP" ]; then bar="$bar▰"; else bar="$bar▱"; fi; done
  printf '\n  %s%s%s  %sStep %d of %d%s · %s%s%s\n' "$CYAN" "$bar" "$RESET" "$DIM" "$STEP" "$TOTAL" "$RESET" "$BOLD" "$1" "$RESET"
  if [ -n "${2:-}" ]; then printf '  %s%s%s\n' "$DIM" "$2" "$RESET"; fi
  return 0
}

# spin "message" command args...: runs a slow command quietly, with a spinner on a terminal (a plain line otherwise).
# Its output is kept; if the command fails, the end of it is shown.
spin() {
  local message="$1"; shift
  local frames=(⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏) i=0 pid rc=0 log
  log="$(mktemp "${TMPDIR:-/tmp}/dave-setup.XXXXXX")"
  if [ "$FANCY" != 1 ]; then printf '  … %s\n' "$message"; fi
  "$@" >"$log" 2>&1 & pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    if [ "$FANCY" = 1 ]; then printf '\r  %s%s%s %s' "$CYAN" "${frames[i % 10]}" "$RESET" "$message"; fi
    i=$((i + 1)); sleep 0.1
  done
  wait "$pid" || rc=$?
  if [ "$FANCY" = 1 ]; then printf '\r\033[K'; fi
  if [ "$rc" -ne 0 ]; then tail -n 8 "$log" | sed 's/^/    /'; fi
  rm -f "$log"
  return "$rc"
}

# The DAVE banner, from the same file the closing report uses.
banner() {
  local i=0 line
  while IFS= read -r line; do printf '  %s%s%s\n' "${TINT[i % 5]}" "$line" "$RESET"; i=$((i + 1)); done < "$HERE/scripts/banner.txt"
}

# Where the installers come from. Override only to use a local mirror.
PI_INSTALL_URL="${PI_INSTALL_URL:-https://pi.dev/install.sh}"
UV_INSTALL_URL="${UV_INSTALL_URL:-https://astral.sh/uv/install.sh}"
VSCODE_MAC_URL="${VSCODE_MAC_URL:-https://update.code.visualstudio.com/latest/darwin-universal/stable}"

# Everything goes in your home folder, where pi's own installer puts it.
NODE_BIN="${XDG_DATA_HOME:-$HOME/.local/share}/pi-node/current/bin"
PI_BIN="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/bin"
UV_BIN="$HOME/.local/bin"
export PATH="$PI_BIN:$NODE_BIN:$UV_BIN:$PATH"

node_ok() {
  command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 &&
    node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=19)?0:1)' 2>/dev/null
}

AGENT_DIR="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"
HERE="$(pwd -P)"
redmine_connector() { spin "Downloading the Redmine connector packages" npm install --prefix mcp/redmine --no-audit --no-fund --no-update-notifier --loglevel=error; }
# True when Redmine is switched on and uses DAVE's built-in connector (an external bridge needs none of these packages).
redmine_needed() {
  node -e 'try { const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).redmine; process.exit(r && r.url && !r.mcpUrl && !r.existingServer ? 0 : 1); } catch { process.exit(1); }' "$AGENT_DIR/dave.json"
}
# The connector's packages are downloaded only once Redmine is enabled through DAVE's own connector.
ensure_redmine() {
  if ! redmine_needed; then printf "  DAVE's bundled Redmine connector is not selected; its packages were not downloaded.\n"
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

# y/N on the terminal; without one (or with DAVE_FACTORY=0/1 set) the answer is that variable, default no.
ask_factory() {
  case "${DAVE_FACTORY:-}" in 1) return 0 ;; 0) return 1 ;; esac
  [ -r /dev/tty ] && (: </dev/tty) 2>/dev/null || return 1
  local answer
  printf '  Add DAVE Factory (Dependabot review and merge, tool-builder projects, the 8-bit factory view)? [y/N] '
  read -r answer </dev/tty || answer=n
  case "$answer" in [yY]*) return 0 ;; *) return 1 ;; esac
}

# Get dave-factory (clone, or use DAVE_FACTORY_DIR) and add it to pi. Problems are warnings; returns 1 when it is not in pi.
install_factory() {
  local have; have="$(factory_installed)"
  if [ -n "$have" ]; then ok "DAVE Factory is already in pi ($(tilde "$have"))"; return 0; fi
  if [ ! -f "$FACTORY_DIR/bin/dave-factory-build.mjs" ]; then
    if [ -e "$FACTORY_DIR" ]; then warn "$(tilde "$FACTORY_DIR") exists but isn't dave-factory; left it alone. Set DAVE_FACTORY_DIR to your copy."; return 1; fi
    command -v git >/dev/null 2>&1 || { warn "git isn't installed, so DAVE Factory can't be downloaded. Set DAVE_FACTORY_DIR to a copy you have."; return 1; }
    spin "Downloading DAVE Factory" env GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh -o BatchMode=yes}" git clone --quiet "$FACTORY_URL" "$FACTORY_DIR" ||
      { warn "Couldn't download DAVE Factory from $FACTORY_URL (check: ssh -T git@github.com). Or set DAVE_FACTORY_DIR to a copy you have, then run ./setup.sh --factory."; return 1; }
  fi
  spin "Adding DAVE Factory to pi" pi install "$FACTORY_DIR" ||
    { warn "pi couldn't add DAVE Factory. Try:  pi install $FACTORY_DIR"; return 1; }
  ok "DAVE Factory added to pi (from $(tilde "$FACTORY_DIR")). In pi: /factory"
  # Its foreman and world run the TypeScript with Node directly, which needs Node 24 or newer.
  node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' ||
    warn "DAVE Factory's foreman and world need Node.js 24 or newer; this is $(node --version)."
  command -v gh >/dev/null 2>&1 || note "The Dependabot workflows also need gh (GitHub CLI), signed in."
}

if [ "${1:-}" = "--factory" ]; then
  node_ok && command -v pi >/dev/null 2>&1 || fail "Run ./setup.sh first; DAVE Factory needs pi."
  install_factory && printf '  Restart pi, or type /reload in it.\n'
  exit 0
fi

if [ "${1:-}" = "--forget-key" ]; then
  node_ok || fail "Node.js isn't installed, so there's no saved key to remove."
  exec node scripts/connect.mjs --forget-key
fi
if [ "${1:-}" = "--hub" ]; then
  node_ok || fail "Run ./setup.sh first; Hub setup needs Node.js."
  exec node scripts/setup-hub.mjs
fi
if [ "${1:-}" = "--integrations" ]; then
  node_ok || fail "Run ./setup.sh first; integration setup needs Node.js."
  node scripts/configure-dave.mjs
  ensure_redmine
  exit 0
fi
if [ "${1:-}" = "--reconfigure" ]; then
  node_ok || fail "Run ./setup.sh first; this needs Node.js."
  exec node scripts/connect.mjs --reconfigure
fi
case "${1:-}" in --judge|--forget-judge)
  node_ok || fail "Run ./setup.sh first; the judge setup needs its Node.js."
  exec node scripts/connect.mjs "$1"
esac


if [ "${1:-}" = "--update" ]; then
  command -v git >/dev/null 2>&1 || fail "git isn't installed, so DAVE can't be updated here."
  git rev-parse --git-dir >/dev/null 2>&1 || fail "$HERE isn't a git copy of DAVE."
  git fetch --tags --quiet || fail "Couldn't reach GitHub. Check the network."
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
  ok "DAVE is now at $(git describe --tags --always). Restart pi, or type /reload in it."
  exit 0
fi
if [ "${1:-}" = "--uninstall" ]; then
  command -v pi >/dev/null 2>&1 || fail "pi isn't installed, so there's nothing to remove."
  pi remove "$HERE" >/dev/null 2>&1 && ok "DAVE removed from pi." || warn "pi didn't list DAVE from $HERE."
  # DAVE Factory runs on DAVE, so it goes too.
  factory="$(factory_installed)"
  if [ -n "$factory" ]; then
    pi remove "$factory" >/dev/null 2>&1 && ok "DAVE Factory removed from pi." || warn "Couldn't remove DAVE Factory: pi remove $factory"
  fi
  printf '  Left in place (delete by hand if you want them gone):\n    %s/guard.jsonc  %s/AGENTS.md  %s/guard-models.json  %s/guard-audit.jsonl  %s/dave.json\n    this folder: %s\n' "$AGENT_DIR" "$AGENT_DIR" "$AGENT_DIR" "$AGENT_DIR" "$AGENT_DIR" "$HERE"
  [ -n "$factory" ] && printf '    DAVE Factory: %s and its state in ~/.dave-factory\n' "$factory"
  exit 0
fi
DEV=0
[ "${1:-}" = "--dev" ] && DEV=1
case "${1:-}" in ""|--dev) ;; *) fail "Unknown option ${1}. See the top of this file for what setup.sh accepts." ;; esac

TOTAL=10; [ "$DEV" = 1 ] && TOTAL=11
printf '\n'
banner
printf '  %sDigital Assistant for Various Endeavors%s\n\n' "$DIM" "$RESET"
printf '  %sHi, I am DAVE.%s Let us get me set up. It takes a few minutes, nothing needs sudo,\n' "$BOLD" "$RESET"
printf '  and I will ask before I change any of your files.\n'
if [ "$DEV" = 1 ]; then note "Plan: this machine → Node.js → pi → uv → DAVE in pi → your model → model upkeep → skills → integrations → DAVE Factory → VS Code"
else note "Plan: this machine → Node.js → pi → uv → DAVE in pi → your model → model upkeep → skills → integrations → DAVE Factory"; fi

# ---------- 1. What setup can't install without sudo ----------
step "Checking this machine" "Making sure the basics are here. Nothing is installed in this step."
missing=""
for tool in curl tar; do command -v "$tool" >/dev/null 2>&1 || missing="$missing $tool"; done
[ "$(uname -s)" = Linux ] && ! command -v xz >/dev/null 2>&1 && missing="$missing xz"
if [ -n "$missing" ]; then
  fail "This machine is missing:$missing. They need an administrator to install (Ubuntu: sudo apt install$missing)."
fi
ok "curl and tar are here"
command -v git >/dev/null 2>&1 && ok "git is here" || warn "git isn't installed. You can still use this copy of the repo."
# Working on DAVE itself: commit messages are checked against Conventional Commits (a normal install never commits).
if [ "$DEV" = 1 ] && [ -d .git ] && command -v git >/dev/null 2>&1; then
  git config core.hooksPath .githooks && ok "Commit messages here are checked (type(scope): description)"
fi

# pi's installer is the source of truth for where pi and its Node.js live.
PI_INSTALLER="$(mktemp "${TMPDIR:-/tmp}/pi-install.XXXXXX")"
trap 'rm -f "$PI_INSTALLER" "$PI_INSTALLER.lib"' EXIT
get_pi_installer() {
  [ -s "$PI_INSTALLER" ] && return 0
  curl -fsSL "$PI_INSTALL_URL" -o "$PI_INSTALLER" || fail "Couldn't download pi's installer from pi.dev. Check the network, or use the offline bundle."
}

# ---------- 2. Node.js (pi's own standalone copy, no sudo) ----------
step "Node.js" "pi runs on it. If yours is missing or older than 22.19, I install a private copy in your home folder."
if node_ok; then
  ok "Node.js $(node --version)"
else
  get_pi_installer
  # Reuse the installer's own verified Node.js download, without running the rest of it.
  [ "$(tail -n 1 "$PI_INSTALLER")" = 'pi_installer_main "$@"' ] || fail "pi's installer has changed shape; install pi by hand from https://pi.dev, then run ./setup.sh again."
  sed '$d' "$PI_INSTALLER" > "$PI_INSTALLER.lib"
  spin "Installing Node.js (a private copy)" sh -c 'set -eu; . "$1"; install_node_standalone' sh "$PI_INSTALLER.lib" || fail "Couldn't install Node.js."
  hash -r
  node_ok || fail "Node.js installed, but it doesn't run. Ask for help."
  ok "Node.js $(node --version), in $(dirname "$NODE_BIN")"
fi

# ---------- 3. pi ----------
step "pi" "The coding agent I live inside."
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
  ok "Added pi and uv to your PATH in $profile"
fi

# ---------- 4. uv (runs the fetch server) ----------
step "uv" "Runs the web-page fetch server, so I can read pages you point me at."
if [ -x "$UV_BIN/uvx" ]; then
  ok "uv $("$UV_BIN/uv" --version 2>/dev/null | cut -d' ' -f2) is already installed"
else
  install_uv() { curl -LsSf "$UV_INSTALL_URL" | env UV_INSTALL_DIR="$UV_BIN" UV_NO_MODIFY_PATH=1 sh -s -- --quiet; }
  spin "Installing uv" install_uv || fail "Couldn't install uv."
  hash -r
  [ -x "$UV_BIN/uvx" ] || fail "uv installed, but uvx isn't in $UV_BIN. Ask for help."
  ok "uv $("$UV_BIN/uv" --version 2>/dev/null | cut -d' ' -f2), in $UV_BIN"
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
if spin "Warming up the fetch server" uvx mcp-server-fetch --help; then ok "fetch server ready"
else warn "Couldn't download the fetch server. DAVE will still work; web pages won't."; fi

# ---------- 5. DAVE in every project ----------
step "Adding DAVE to pi" "So I show up in every project folder, with a default safety policy and my instructions (yours are never overwritten)."
# pi loads the package from this folder without copying it, so updating this folder updates DAVE.
if pi list 2>/dev/null | grep -Fq "$HERE"; then ok "DAVE is already in pi's package list"
else spin "Adding DAVE to pi" pi install "$HERE" || fail "pi couldn't add DAVE from $HERE. Try:  pi install $HERE"; ok "DAVE added to pi (extensions and skills from $HERE)"; fi
mkdir -p "$AGENT_DIR"
# Your own files are never overwritten.
if [ -e "$AGENT_DIR/guard.jsonc" ]; then ok "Kept your safety policy ($(tilde "$AGENT_DIR")/guard.jsonc)"
else sed "s|\./dave/\.pi/guard\.schema\.json|$HERE/.pi/guard.schema.json|" templates/guard.jsonc > "$AGENT_DIR/guard.jsonc" &&
  ok "Default safety policy for folders without their own: $(tilde "$AGENT_DIR")/guard.jsonc"; fi
if [ ! -e "$AGENT_DIR/AGENTS.md" ]; then cp AGENTS.md "$AGENT_DIR/AGENTS.md" && ok "DAVE's instructions: $(tilde "$AGENT_DIR")/AGENTS.md (edit it to make DAVE yours)"
elif cmp -s AGENTS.md "$AGENT_DIR/AGENTS.md"; then ok "Your AGENTS.md is already DAVE's"
else cp AGENTS.md "$AGENT_DIR/AGENTS.dave.md"; warn "You already have an AGENTS.md, so DAVE's is saved beside it as AGENTS.dave.md. Merge what you want."; fi

# ---------- 6. The model ----------
step "Your model" "The brain I think with: a model on your computer (Ollama) or any OpenAI-compatible endpoint."
node scripts/connect.mjs

step "Model upkeep" "Optional: I can check your models still exist and tag them by purpose. I only edit your model files if you say yes."
node scripts/connections.mjs setup

# ---------- 8. Skills ----------
step "Skills" "Instruction manuals I open only when a task needs one, kept in the shared ~/.agents/skills folder."
node scripts/skills.mjs setup || warn "Skills were not installed (see above). Later: node scripts/skills.mjs install"

# ---------- 9. Personal coding integrations ----------
step "Integrations" "Optional: GitHub, Redmine and how many helpers I may run."
note "Press Enter to skip anything. Only names, addresses and limits are saved here; tokens never are (you export them when you start pi)."
note "Change any of it later with: $HERE/setup.sh --integrations"
node scripts/configure-dave.mjs
ensure_redmine

# ---------- 10. DAVE Factory (optional extension) ----------
step "DAVE Factory" "Optional: a second package of workflows on top of me: Dependabot review and merge, tool-builder projects and an 8-bit view of the work."
if [ -n "$(factory_installed)" ] || ask_factory; then install_factory || true
else note "Skipped. Add it later with: $HERE/setup.sh --factory"; fi

# ---------- 11. VS Code (--dev: where you edit DAVE and run pi) ----------
if [ "$DEV" = 1 ]; then
  step "VS Code" "Where you edit DAVE and run pi (only with --dev)."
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
      if curl -fsSL "$VSCODE_MAC_URL" -o "$vscode_zip" && mkdir -p "$HOME/Applications" &&
         ditto -x -k "$vscode_zip" "$HOME/Applications" && link_mac_code "$HOME/Applications/Visual Studio Code.app"; then
        ok "VS Code installed in ~/Applications"
      fi
      rm -f "$vscode_zip"
    fi
    hash -r
  fi
  if command -v code >/dev/null 2>&1; then
    ok "VS Code is here"
  elif [ "$(uname -s)" = Darwin ]; then
    warn "Couldn't install VS Code. Get it from https://code.visualstudio.com, then run ./setup.sh --dev again."
  else
    # Linux has no way to install VS Code without sudo that keeps its security sandbox on.
    warn "VS Code isn't installed, and installing it needs an administrator: sudo snap install code --classic (Ubuntu), or the .deb or .rpm from https://code.visualstudio.com."
  fi
fi

# ---------- Done ----------
printf '\n  %s━━ All done ━━%s\n'  "$CYAN" "$RESET"
# Opened from here, VS Code starts with this script's PATH, so its terminal finds pi.
# The DAVE profile starts empty: no extensions, so nothing else competes with DAVE. Skipped without a screen (an SSH session, for example).
has_screen() { [ "$(uname -s)" = Darwin ] || [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; }
if [ "$DEV" = 1 ] && command -v code >/dev/null 2>&1 && has_screen && code --profile DAVE "$PWD" >/dev/null 2>&1; then
  ok "Opened this folder in VS Code, in its own DAVE profile (start DAVE in its terminal with pi)"
fi
node scripts/setup-report.mjs || true
printf 'Say yes when pi asks to trust a folder. The first change DAVE wants to make shows you a card.\n'
printf 'More:  %s/setup.sh --integrations (GitHub, Redmine) · --judge · --update · --uninstall\n' "$HERE"
printf 'Using this terminal instead? Run  source %s  first, so it can find pi.\n\n' "$profile"
