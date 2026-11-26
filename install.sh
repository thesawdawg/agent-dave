#!/bin/sh
# Install DAVE for your user account, in one command. This only downloads DAVE; the work is done by setup.sh in the download:
#
#   curl -fsSL https://raw.githubusercontent.com/thesawdawg/agent-dave/main/install.sh | sh
#
# Safer, in two steps (read it before it runs):
#
#   curl -fsSL https://raw.githubusercontent.com/thesawdawg/agent-dave/main/install.sh -o install.sh
#   less install.sh && sh install.sh
#
# What it does, and nothing else:
#   1. downloads DAVE (git clone) into ~/.pi/agent/dave
#   2. runs that copy's  setup.sh : installs pi, Node.js and uv into your home folder if they are missing,
#      adds DAVE to pi, places a default safety policy and AGENTS.md in ~/.pi/agent if you have none,
#      and asks which model endpoint to use
# Nothing here needs sudo. It never overwrites a file of yours.
#
# Settings (environment variables):
#   DAVE_REF=v0.2.0   which tag or branch to install (default: the newest release tag)
#   DAVE_DIR=...      where to put DAVE (default: ~/.pi/agent/dave)
#   DAVE_REPO=...     where to download it from (default: the thesawdawg/agent-dave GitHub repo, over SSH)
#   DAVE_YES=1        don't ask "Continue?" (for scripts)
set -eu

REPO="${DAVE_REPO:-git@github.com:thesawdawg/agent-dave}"
REF="${DAVE_REF:-}"
DEST="${DAVE_DIR:-${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/dave}"

say()  { printf '%s\n' "$*"; }
die()  { printf '\033[31m✗\033[0m %s\n' "$*" >&2; exit 1; }

command -v git  >/dev/null 2>&1 || die "git isn't installed. It needs an administrator to install (Ubuntu: sudo apt install git; macOS: xcode-select --install). Then run this again."
command -v curl >/dev/null 2>&1 || die "curl isn't installed (Ubuntu: sudo apt install curl)."

# Unless DAVE_REF says otherwise, install the newest release tag (vX.Y.Z). git never prompts for a password here.
if [ -z "$REF" ]; then
  tags="$(GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh -o BatchMode=yes}" git ls-remote --tags --refs "$REPO" 2>&1)" || die "Couldn't read $REPO: $(printf '%s' "$tags" | head -n 1). Does your GitHub SSH key have access (ssh -T git@github.com), and are you online? (Set DAVE_REF=main to try the main branch.)"
  REF="$(printf '%s\n' "$tags" | sed 's#.*refs/tags/##' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -t. -k1.2,1n -k2,2n -k3,3n | tail -n 1)"
  [ -n "$REF" ] || REF=main
fi

say "DAVE will be installed for your user account:"
say "  - download $REPO ($REF) into $DEST"
say "  - install pi, Node.js and uv into your home folder if they are missing (no sudo)"
say "  - add DAVE to pi, and place a default safety policy and AGENTS.md in ~/.pi/agent if you have none"
say "  - ask which model endpoint to use"

# When this script is piped from curl, its standard input is the script itself, so questions go to the terminal.
if [ -r /dev/tty ] && (: </dev/tty) 2>/dev/null; then TTY=/dev/tty; else TTY=; fi
if [ "${DAVE_YES:-}" != 1 ]; then
  [ -n "$TTY" ] || die "No terminal to ask on. Run it from a terminal, or set DAVE_YES=1 to go ahead without asking."
  printf 'Continue? [Y/n] '
  read -r answer <"$TTY" || answer=n
  case "$answer" in ''|y|Y|yes|YES|Yes) ;; *) say "Stopped. Nothing was changed."; exit 0 ;; esac
fi

if [ -d "$DEST/.git" ]; then
  say "Updating the copy in $DEST"
  git -C "$DEST" fetch --tags --quiet || die "Couldn't reach $REPO."
  git -C "$DEST" checkout --quiet "$REF" || die "No version called $REF in $DEST."
  # On a branch, also move to its newest commit; a tag stays where it is.
  git -C "$DEST" symbolic-ref -q HEAD >/dev/null && { git -C "$DEST" pull --ff-only --quiet || die "$DEST has changes of its own. Fix that, or set DAVE_DIR to another folder."; }
elif [ -e "$DEST" ]; then
  die "$DEST already exists and isn't a copy of DAVE. Move it, or set DAVE_DIR to another folder."
else
  say "Downloading DAVE"
  mkdir -p "$(dirname "$DEST")"
  git clone --quiet --branch "$REF" "$REPO" "$DEST" || die "Couldn't download $REPO ($REF)."
fi

# The setup's own questions (model address, key) read from the terminal too.
if [ -n "$TTY" ]; then exec "$DEST/setup.sh" <"$TTY"; fi
exec "$DEST/setup.sh" </dev/null
