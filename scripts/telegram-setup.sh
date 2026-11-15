#!/usr/bin/env bash
# Set up DAVE over Telegram on a Linux server (Ubuntu 24.04+). Nothing here needs root, except one
# optional command it prints at the end (loginctl enable-linger, so the service survives logout).
#
#   bash scripts/telegram-setup.sh                         first run: asks for the bot token and your Telegram user id
#   bash scripts/telegram-setup.sh --add-project NAME DIR  let the chat switch to one more folder
#   bash scripts/telegram-setup.sh --status                config summary and the service's state
#   bash scripts/telegram-setup.sh --print-unit            print the systemd unit and exit (changes nothing)
#   bash scripts/telegram-setup.sh --uninstall             stop and remove the service (keeps ~/.dave/telegram.json)
#
# Needs first: node 22.19+, pi (setup.sh --user), and a connected model provider. TELEGRAM_BOT_TOKEN and
# TELEGRAM_USER_ID in the environment answer the two questions. Reruns keep the saved config.
# A fresh install reaches ONE empty folder (~/.dave/telegram/workspace); add more only on purpose.
set -euo pipefail

DAVE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
CONF="${DAVE_HOME:-$HOME/.dave}/telegram.json"
UNIT_NAME=dave-telegram.service
UNIT_FILE="$HOME/.config/systemd/user/$UNIT_NAME"
PI_AGENT_DIR="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"
export PATH="$PI_AGENT_DIR/bin:$PATH"

ok()   { printf '  \033[32m✓\033[0m %s\n' "$1"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$1"; }
fail() { printf '  \033[31m✗\033[0m %s\n' "$1" >&2; exit 1; }
dave() { node "$DAVE_DIR/scripts/dave-telegram.mjs" "$@"; }

unit() {
  cat <<UNIT
[Unit]
Description=DAVE over Telegram
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=$(command -v node) $DAVE_DIR/scripts/dave-telegram.mjs run
Environment=PATH=$PI_AGENT_DIR/bin:$(dirname "$(command -v node)"):/usr/local/bin:/usr/bin:/bin
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
UNIT
}

need_node() {
  command -v node >/dev/null || fail "node is not installed (need 22.19+)"
  node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=19)?0:1)' || fail "node $(node -v) is too old (need 22.19+)"
  ok "node $(node -v)"
}

need_systemd() {
  [ "$(uname -s)" = Linux ] || fail "this runs on a Linux server only (v1)"
  systemctl --user show-environment >/dev/null 2>&1 || fail "systemctl --user is not available here; log in with a full session (not plain su) on a systemd machine"
}

case "${1:-install}" in
  --print-unit) need_node >&2; unit; exit 0 ;;
  --status)
    dave status || true
    systemctl --user --no-pager status "$UNIT_NAME" 2>&1 | head -12 || true
    loginctl show-user "$USER" -p Linger 2>/dev/null || true
    exit 0 ;;
  --add-project)
    [ $# -eq 3 ] || fail "usage: --add-project NAME FOLDER"
    dave add-project "$2" "$3"
    if systemctl --user restart "$UNIT_NAME" 2>/dev/null; then ok "service restarted"; else warn "service is not running; start it with: systemctl --user start $UNIT_NAME"; fi
    exit 0 ;;
  --uninstall)
    systemctl --user disable --now "$UNIT_NAME" 2>/dev/null || true
    rm -f "$UNIT_FILE"; systemctl --user daemon-reload 2>/dev/null || true
    ok "service removed; $CONF kept (delete it to forget the bot token)"
    exit 0 ;;
  install|"") ;;
  *) fail "unknown option: $1 (see the top of this file)" ;;
esac

need_node
need_systemd
command -v pi >/dev/null || fail "pi is not installed; run setup.sh --user first"
ok "pi $(pi --version 2>/dev/null | head -1)"
dave check

if [ -f "$CONF" ]; then
  ok "keeping the saved config ($CONF)"
else
  TOKEN="${TELEGRAM_BOT_TOKEN:-}"
  USER_ID="${TELEGRAM_USER_ID:-}"
  if [ -z "$TOKEN" ]; then
    [ -t 0 ] || fail "no terminal to ask on; set TELEGRAM_BOT_TOKEN and TELEGRAM_USER_ID"
    printf 'Create a bot with @BotFather in Telegram, then paste its token (hidden): '
    read -rs TOKEN; echo
  fi
  if [ -z "$USER_ID" ]; then
    [ -t 0 ] || fail "set TELEGRAM_USER_ID"
    printf 'Your numeric Telegram user id (message @userinfobot to see it): '
    read -r USER_ID
  fi
  DAVE_TG_TOKEN="$TOKEN" DAVE_TG_USER="$USER_ID" dave init
fi

mkdir -p "$(dirname "$UNIT_FILE")"
unit > "$UNIT_FILE"
systemctl --user daemon-reload
systemctl --user enable --now "$UNIT_NAME"
ok "service $UNIT_NAME installed and started"

if [ "$(loginctl show-user "$USER" -p Linger --value 2>/dev/null)" != yes ]; then
  warn "the service stops when you log out. To keep it running, run once: sudo loginctl enable-linger $USER"
fi
echo
echo "Now open your bot in Telegram and send /start. Logs: journalctl --user -u $UNIT_NAME -f"
