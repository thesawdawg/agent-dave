# DAVE's boot-screen look for setup.sh: everything it prints sits inside a box (a "panel").
# Sourced by setup.sh, never run on its own. Node scripts started while a panel is open draw into it as well:
# scripts/style.mjs reads DAVE_PANEL, DAVE_PANEL_WIDTH and DAVE_PANEL_ASCII, which this file exports.
#
#   popen single|double "TITLE" ["RIGHT" ["RIGHT, coloured"]]   top edge, with a title and an optional right-hand label
#   pline TEXT [COLOUR]      wrapped text            prow LABEL TEXT    a labelled row (hanging indent)
#   pstat OK|WARN|FAIL|SKIP TEXT   a status row       pnote TEXT         dim text under the status column
#   pcode TEXT               one line of another tool's output, cut (never wrapped) to fit
#   prule [TITLE]            a divider (├─ TITLE ──┤) pclose [TEXT]     bottom edge, with TEXT in it (no newline: redrawn)
#   pask VAR "question" [y|n]   a yes/no question inside the panel      spin "message" command…   a quiet slow command

# ---------- colour: only on a real terminal, never with NO_COLOR ----------
FANCY=0
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ] && [ "${TERM:-dumb}" != dumb ]; then FANCY=1; fi
# Redrawing a line (spinners, answered questions) needs a terminal, with or without colour.
CURSOR=0
if [ -t 1 ] && [ "${TERM:-dumb}" != dumb ]; then CURSOR=1; fi
if [ "$FANCY" = 1 ]; then
  RESET=$'\033[0m'; BOLD=$'\033[1m'; DIM=$'\033[2m'; RED=$'\033[1;31m'; GREEN=$'\033[1;32m'; YELLOW=$'\033[1;33m'
  CYAN=$'\033[1;96m'; BLUE=$'\033[1;94m'; WHITE=$'\033[1;97m'
else
  RESET=''; BOLD=''; DIM=''; RED=''; GREEN=''; YELLOW=''; CYAN=''; BLUE=''; WHITE=''
fi

# ---------- characters: box drawing needs a UTF-8 locale for ${#text} to count characters, not bytes ----------
_utf8() { local s='│'; [ "${#s}" = 1 ]; }
if ! _utf8; then
  for _locale in C.UTF-8 en_US.UTF-8 C.utf8 en_US.utf8; do
    # Tried in a subshell first: a missing locale only prints a warning and leaves the old one in place.
    if (LC_ALL=$_locale; _utf8) 2>/dev/null; then LC_ALL=$_locale; break; fi
  done
fi
if _utf8; then
  _SINGLE=(─ │ ┌ ┐ └ ┘ ├ ┤); _DOUBLE=(═ ║ ╔ ╗ ╚ ╝ ╠ ╣)
  BAR_ON='▰'; BAR_OFF='▱'; MARK_OK='✓'; MARK_NO='✗'; MARK_OFF='·'; ARROW='›'; SEP='·'
  FRAMES=(⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏)
else
  _SINGLE=(- '|' + + + + + +); _DOUBLE=(= '|' + + + + + +)
  BAR_ON='#'; BAR_OFF='.'; MARK_OK='+'; MARK_NO='x'; MARK_OFF='-'; ARROW='>'; SEP='-'
  FRAMES=('-' '\' '|' '/')
  export DAVE_PANEL_ASCII=1
fi

# ---------- width: 76 columns at most, narrower to fit the terminal ----------
_cols=80
if [ -t 1 ]; then _cols="$(tput cols 2>/dev/null || printf '%s' "${COLUMNS:-80}")"; fi
case "$_cols" in ''|*[!0-9]*) _cols=80 ;; esac
TW=$((_cols - 2)); [ "$TW" -gt 76 ] && TW=76; [ "$TW" -lt 48 ] && TW=48
IW=$((TW - 4))   # text width inside "│ " and " │"
export DAVE_PANEL_WIDTH="$IW"
# height: under 32 rows a panel is TIGHT, and its description and labelled rows are cut to one line each.
ROWS=40
if [ -t 1 ]; then ROWS="$(tput lines 2>/dev/null || printf '%s' "${LINES:-40}")"; fi
case "$ROWS" in ''|*[!0-9]*) ROWS=40 ;; esac
TIGHT=0; [ "$ROWS" -lt 32 ] && TIGHT=1
# pmargin: keeps a blank line between the line being drawn (a countdown, spinner or question) and the terminal's bottom
# edge. It scrolls the screen up one line if needed and puts the cursor back, so the line can still be redrawn with \r.
pmargin() { [ "$CURSOR" = 1 ] && printf '\n\033[1A'; return 0; }

# The current box: its characters (horizontal, vertical, corners, tees) and its border colour.
PANEL_OPEN=0
_style() {
  if [ "$1" = double ]; then B=("${_DOUBLE[@]}"); BC="$CYAN"; else B=("${_SINGLE[@]}"); BC="$DIM"; fi
}
_style single

# _rep CHAR N: CHAR repeated N times.
_rep() { local s; printf -v s '%*s' "$2" ''; printf '%s' "${s// /$1}"; }

# _wrap WIDTH TEXT: TEXT in lines of at most WIDTH characters, broken at spaces (a longer word is cut).
_wrap() {
  local width="$1" line='' word
  local -a words=()
  read -r -d '' -a words <<< "$2" || true
  for word in "${words[@]}"; do
    while [ "${#word}" -gt "$width" ]; do
      [ -n "$line" ] && { printf '%s\n' "$line"; line=''; }
      printf '%s\n' "${word:0:width}"; word="${word:width}"
    done
    if [ -z "$line" ]; then line="$word"
    elif [ $((${#line} + 1 + ${#word})) -le "$width" ]; then line="$line $word"
    else printf '%s\n' "$line"; line="$word"; fi
  done
  printf '%s\n' "$line"
}

# _row VISIBLE_WIDTH TEXT: one line between the box edges. TEXT may carry colour; VISIBLE_WIDTH is its width without it.
_row() {
  local pad=$((IW - $1)); [ "$pad" -lt 0 ] && pad=0
  printf '  %s%s%s %s%s%*s %s%s%s\n' "$BC" "${B[1]}" "$RESET" "$2" "$RESET" "$pad" '' "$BC" "${B[1]}" "$RESET"
}

# _hang PREFIX_WIDTH PREFIX COLOUR TEXT: TEXT wrapped after PREFIX, continuation lines indented to line up under it.
_hang() {
  local pw="$1" prefix="$2" colour="$3" line first=1 indent
  printf -v indent '%*s' "$pw" ''
  while IFS= read -r line; do
    if [ "$first" = 1 ]; then _row $((pw + ${#line})) "$prefix$colour$line"; first=0
    else _row $((pw + ${#line})) "$indent$colour$line"; fi
  done < <(_wrap $((IW - pw)) "$4")
}

popen() { # popen STYLE TITLE [RIGHT [RIGHT, coloured [TITLE, coloured]]]
  _style "$1"
  # ┌─ TITLE ───────── RIGHT ─┐ : the rule takes whatever width the title and the label leave.
  local left=" $2 " right="${3:-}" coloured="${4:-${3:-}}" n tail
  # On a narrow screen the right-hand label goes first, so the title still fits.
  [ -n "$right" ] && [ $((TW - 6 - ${#left} - ${#right})) -lt 1 ] && right=''
  if [ -n "$right" ]; then n=$((TW - 6 - ${#left} - ${#right})); tail="$RESET $coloured $BC${B[0]}"
  else n=$((TW - 3 - ${#left})); tail=''; fi
  [ "$n" -lt 0 ] && n=0
  # The title as shown: the coloured one when given (its plain twin sets the width).
  local shown="$left"; [ -n "${5:-}" ] && shown=" $5 "
  printf '\n  %s%s%s%s%s%s%s%s%s%s%s\n' "$BC" "${B[2]}" "${B[0]}" "$RESET" "$BOLD" "$shown" "$RESET" "$BC" "$(_rep "${B[0]}" "$n")" "$tail" "$BC${B[3]}$RESET"
  PANEL_OPEN=1
  export DAVE_PANEL=1
}
pclose() {
  if [ -n "${1:-}" ]; then
    # └─ TEXT ───┘ with no newline, so the caller can redraw it (\r) and finish it with pclose.
    local text="${1:0:$((TW - 6))}"
    printf '\r  %s%s%s%s %s %s%s%s%s' "$BC" "${B[4]}" "${B[0]}" "$RESET" "${2:-$text}" "$BC" "$(_rep "${B[0]}" $((TW - 5 - ${#text})))" "${B[5]}" "$RESET"
    return 0
  fi
  printf '\r  %s%s%s%s%s\n' "$BC" "${B[4]}" "$(_rep "${B[0]}" $((TW - 2)))" "${B[5]}" "$RESET"
  PANEL_OPEN=0
  unset DAVE_PANEL
}
prule() {
  if [ -n "${1:-}" ]; then
    printf '  %s%s%s%s %s%s %s%s%s\n' "$BC" "${B[6]}" "${B[0]}" "$RESET$BOLD" "$1" "$RESET$BC" "$(_rep "${B[0]}" $((TW - 5 - ${#1})))" "${B[7]}" "$RESET"
  else
    printf '  %s%s%s%s%s\n' "$BC" "${B[6]}" "$(_rep "${B[0]}" $((TW - 2)))" "${B[7]}" "$RESET"
  fi
}
pline() { _hang 0 '' "${2:-}" "$1"; }
# _clip WIDTH TEXT: TEXT cut to WIDTH characters, with … when it was longer.
_clip() { if [ "${#2}" -gt "$1" ]; then printf '%s…' "${2:0:$(($1 - 1))}"; else printf '%s' "$2"; fi; }
# pbrief [LABEL] TEXT: like pline / prow, but on a TIGHT screen cut to one line.
pbrief() {
  if [ "$#" -eq 1 ]; then if [ "$TIGHT" = 1 ]; then pline "$(_clip "$IW" "$1")"; else pline "$1"; fi
  elif [ "$TIGHT" = 1 ]; then prow "$1" "$(_clip $((IW - 9)) "$2")"
  else prow "$1" "$2"; fi
}
pblank() { _row 0 ''; }
prow() { local label; printf -v label '%-9s' "$1"; _hang 9 "$BOLD$label$RESET" '' "$2"; }
pnote() { _hang 9 '         ' "$DIM" "$1"; }
pcode() { local line="${1//$'\t'/  }"; line="${line//$HOME/\~}"; _row "${#line}" "$DIM${line:0:IW}"; }
pstat() {
  local tag colour
  case "$1" in
    OK) tag='  OK  '; colour="$GREEN" ;; WARN) tag=' WARN '; colour="$YELLOW" ;;
    FAIL) tag=' FAIL '; colour="$RED" ;; *) tag=' SKIP '; colour="$DIM" ;;
  esac
  _hang 9 "$colour[$tag]$RESET " '' "$2"
}
# The names setup.sh has always used, now drawn inside the panel.
ok()   { pstat OK "$1"; }
warn() { pstat WARN "$1"; }
fail() { pstat FAIL "$1"; exit 1; }
note() { pnote "$1"; }
tilde() { printf '%s' "${1/#$HOME/\~}"; }

# pask VAR "question" [y|n]: a yes/no question inside the panel. VAR=1 or 0 answers it without asking. Enter takes the
# default (no, unless the third argument is y); without a terminal to ask on, the answer is always no.
pask() {
  local default="${3:-n}" answer shown hint='[y/N]'
  [ "$default" = y ] && hint='[Y/n]'
  case "${!1:-}" in
    1) pnote "$2 Yes ($1=1)."; return 0 ;;
    0) pnote "$2 No ($1=0)."; return 1 ;;
  esac
  if ! { [ -r /dev/tty ] && (: </dev/tty) 2>/dev/null; }; then pnote "Not asked: there is no terminal to ask on. $1=1 answers yes."; return 1; fi
  _hang 2 "$CYAN?$RESET " "$BOLD" "$2 $hint"
  pmargin
  printf '  %s%s%s %s%s%s ' "$BC" "${B[1]}" "$RESET" "$CYAN" "$ARROW" "$RESET"
  read -r answer </dev/tty || answer=''
  [ -z "$answer" ] && answer="$default"
  case "$answer" in [yY]*) shown=yes ;; *) shown=no ;; esac
  # The terminal echoed the answer and a newline: go back up and redraw the line inside the box.
  [ "$CURSOR" = 1 ] && printf '\033[1A\r\033[2K'
  _row $((2 + ${#shown})) "$CYAN$ARROW$RESET $shown"
  [ "$shown" = yes ]
}

# ---------- the log: every slow command's output, for when something goes wrong ----------
LOG="${XDG_STATE_HOME:-$HOME/.local/state}/dave/setup.log"
mkdir -p "$(dirname "$LOG")" 2>/dev/null || LOG=/dev/null

# spin "message" command args…: runs a slow command quietly, with a spinner row in the panel on a terminal. Its output goes
# to the log; when it fails, the last lines are shown in the panel. The caller prints the result.
spin() {
  local message="$1" i=0 pid rc=0 out line frame
  shift
  out="$(mktemp "${TMPDIR:-/tmp}/dave-setup.XXXXXX")"
  [ "$FANCY" = 1 ] || pnote "… $message"
  [ "$FANCY" = 1 ] && pmargin
  "$@" >"$out" 2>&1 & pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    if [ "$FANCY" = 1 ]; then
      frame="[  ${FRAMES[i % ${#FRAMES[@]}]}   ] ${message:0:$((IW - 11))} …"
      printf '\r%s' "$(_row "${#frame}" "$CYAN${frame:0:8}$RESET${frame:8}")"
    fi
    i=$((i + 1)); sleep 0.1
  done
  wait "$pid" || rc=$?
  [ "$CURSOR" = 1 ] && [ "$FANCY" = 1 ] && printf '\r\033[2K'
  { printf '== %s  %s (exit %s)\n' "$(date '+%F %T')" "$message" "$rc"; cat "$out"; } >> "$LOG" 2>/dev/null || true
  # A command whose failure is expected (and silenced) leaves nothing to show.
  if [ "$rc" -ne 0 ] && [ -s "$out" ]; then
    while IFS= read -r line; do pcode "  $line"; done < <(sed 's/\x1b\[[0-9;]*[A-Za-z]//g' "$out" | grep -v '^[[:space:]]*$' | tail -n 6)
    pnote "Full output: $(tilde "$LOG")"
  fi
  rm -f "$out"
  return "$rc"
}
