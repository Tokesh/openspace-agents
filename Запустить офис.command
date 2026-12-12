#!/bin/bash
# Двойной клик — запускает офис и открывает его в браузере.
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  [ -s "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh"
fi
if ! command -v node >/dev/null 2>&1; then
  echo "Не нашёл Node.js. Установи его с https://nodejs.org и запусти ещё раз."; read -n1; exit 1
fi
(sleep 1 && open "http://localhost:4777") &
node server.js "$@"
