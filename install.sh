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

# Everything it prints sits in one box, like setup.sh's panels.
W=68
OPEN=0
rule() { i=0; r=''; while [ "$i" -lt "$1" ]; do r="$r─"; i=$((i + 1)); done; printf '%s' "$r"; }
row()  { printf '  │ %-*.*s │\n' "$W" "$W" "$*"; }
# wrap INDENT TEXT: TEXT folded to fit, continuation lines indented by INDENT spaces.
wrap() { n=$1; shift; printf '%s\n' "$*" | fold -s -w $((W - n)) | { IFS= read -r l; row "$l"; while IFS= read -r l; do row "$(printf '%*s' "$n" '')$l"; done; }; }
say()  { wrap 0 "$*"; }
open() { printf '\n  ┌─ %s %s┐\n' "$1" "$(rule $((W - ${#1} - 1)))"; OPEN=1; }
close() { [ "$OPEN" = 1 ] && printf '  └%s┘\n' "$(rule $((W + 2)))"; OPEN=0; }
die()  { wrap 9 "[ FAIL ] $*" >&2; close >&2; exit 1; }
# quiet COMMAND…: runs git without letting its own messages out of the box; they are kept in $OUT for the error.
quiet() { OUT="$("$@" 2>&1)" && return 0; OUT="$(printf '%s' "$OUT" | tail -n 1)"; return 1; }

open "INSTALL DAVE"

command -v git  >/dev/null 2>&1 || die "git isn't installed. It needs an administrator to install (Ubuntu: sudo apt install git; macOS: xcode-select --install). Then run this again."
command -v curl >/dev/null 2>&1 || die "curl isn't installed (Ubuntu: sudo apt install curl)."

# Unless DAVE_REF says otherwise, install the newest release tag (vX.Y.Z). git never prompts for a password here.
if [ -z "$REF" ]; then
  tags="$(GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh -o BatchMode=yes}" git ls-remote --tags --refs "$REPO" 2>&1)" || die "Couldn't read $REPO: $(printf '%s' "$tags" | head -n 1). Does your GitHub SSH key have access (ssh -T git@github.com), and are you online? (Set DAVE_REF=main to try the main branch.)"
  REF="$(printf '%s\n' "$tags" | sed 's#.*refs/tags/##' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -t. -k1.2,1n -k2,2n -k3,3n | tail -n 1)"
  [ -n "$REF" ] || REF=main
fi

say "DAVE will be installed for your user account:"
wrap 4 "  - download $REPO ($REF) into $DEST"
wrap 4 "  - then run its setup.sh, which boots DAVE module by module: pi, Node.js and uv into your home folder if missing (no sudo), a safety policy, a model endpoint. Each module asks before it changes a file of yours."

# When this script is piped from curl, its standard input is the script itself, so questions go to the terminal.
if [ -r /dev/tty ] && (: </dev/tty) 2>/dev/null; then TTY=/dev/tty; else TTY=; fi
if [ "${DAVE_YES:-}" != 1 ]; then
  [ -n "$TTY" ] || die "No terminal to ask on. Run it from a terminal, or set DAVE_YES=1 to go ahead without asking."
  row "? Continue? [Y/n]"
  printf '  │ › '
  read -r answer <"$TTY" || answer=n
  case "$answer" in ''|y|Y|yes|YES|Yes) shown=yes ;; *) shown=no ;; esac
  # The terminal echoed the answer: redraw that line inside the box.
  [ -t 1 ] && printf '\033[1A\r\033[2K'
  row "› $shown"
  [ "$shown" = yes ] || { say "Stopped. Nothing was changed."; close; exit 0; }
fi

if [ -d "$DEST/.git" ]; then
  say "[  ..  ] Updating the copy in $DEST"
  quiet git -C "$DEST" fetch --tags --quiet || die "Couldn't reach $REPO: $OUT"
  quiet git -C "$DEST" checkout --quiet "$REF" || die "No version called $REF in $DEST: $OUT"
  # On a branch, also move to its newest commit; a tag stays where it is.
  git -C "$DEST" symbolic-ref -q HEAD >/dev/null && { quiet git -C "$DEST" pull --ff-only --quiet || die "$DEST has changes of its own. Fix that, or set DAVE_DIR to another folder."; }
elif [ -e "$DEST" ]; then
  die "$DEST already exists and isn't a copy of DAVE. Move it, or set DAVE_DIR to another folder."
else
  say "[  ..  ] Downloading DAVE"
  mkdir -p "$(dirname "$DEST")"
  quiet git clone --quiet --branch "$REF" "$REPO" "$DEST" || die "Couldn't download $REPO ($REF): $OUT"
fi

say "[  OK  ] DAVE is at $REF. Booting it now."
close
# The setup's own questions (model address, key) read from the terminal too.
if [ -n "$TTY" ]; then exec "$DEST/setup.sh" <"$TTY"; fi
exec "$DEST/setup.sh" </dev/null
