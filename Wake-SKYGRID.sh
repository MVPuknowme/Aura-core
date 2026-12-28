#!/usr/bin/env bash
# One local Wi-Fi check. Never wake hardware or change radio settings.
set -euo pipefail

usage() {
  printf '%s\n' 'Usage: ./Wake-SKYGRID.sh now [--samples 10] [--interval 2] [--threshold 70]' \
    'Requires Node.js 24.x. Check the current Wi-Fi link on Linux or Windows (Git Bash).'
}

case "${1-}" in
  now|--now) shift ;;
  -h|--help) usage; exit 0 ;;
  *) usage >&2; exit 2 ;;
esac

root="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
case "$OSTYPE" in
  linux*) entry="$root/network-integrity/wake-linux.mjs" ;;
  msys*|cygwin*) entry="$root/wake.mjs" ;;
  *) printf '%s\n' 'UNKNOWN  Unsupported platform for local Wi-Fi readings.' >&2; exit 2 ;;
esac

if [[ ! -r "$root/wake.mjs" || ! -r "$entry" ]]; then
  printf '%s\n' 'UNKNOWN  Missing wake reader. Keep the launcher in the Aura-core checkout.' >&2
  exit 2
fi
if [[ "$(node --version 2>/dev/null || true)" != v24.* ]]; then
  printf '%s\n' 'UNKNOWN  Node.js 24.x is required.' >&2
  exit 2
fi
exec node "$entry" --now "$@"
