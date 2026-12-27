#!/usr/bin/env bash
# Runs the REAL Mnemex CLI, typing each command character-by-character (human feel).
cd /home/diogo/Documentos/mnemex-contextcon
export FORCE_COLOR=1
clear

# type a shell command char-by-char after a green prompt, then run it
typecmd() {
  local s="$1" i ch
  printf '\033[1;32m$ \033[0m'
  for (( i=0; i<${#s}; i++ )); do
    ch="${s:$i:1}"
    printf '\033[1m%s\033[0m' "$ch"
    # jittered keystroke delay 30–95ms; small extra pause after spaces
    if [ "$ch" = " " ]; then sleep 0.0$((RANDOM % 4 + 6)); else sleep 0.0$((RANDOM % 7 + 3)); fi
  done
  printf '\n'
  sleep 0.45
}

printf '\033[2m# Mnemex — the real MCP engine: shared memory + decision traces over Meko\033[0m\n\n'
sleep 1.0

typecmd "npm run demo"
npm run demo
sleep 2.8

printf '\n\033[2m# one Meko datapack (remote) — recorded, recalled by a cold agent, auditable.\033[0m\n'
sleep 1.6
touch /tmp/claude-0/reel/termdone
sleep 1.0
