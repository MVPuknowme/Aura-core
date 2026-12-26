#!/bin/sh
# Optional foreground editor for the pilot source. Run as a normal local user.
set -eu
umask 077
[ "$#" -eq 0 ] || { printf '%s\n' 'No arguments accepted.' >&2; exit 2; }
[ "$(id -u)" -ne 0 ] || { printf '%s\n' 'Use an unprivileged account.' >&2; exit 1; }
editor=$(command -v code-server || true)
case "$editor" in
  /*) ;;
  *) printf '%s\n' 'Install and verify code-server separately before use.' >&2; exit 1 ;;
esac
project=$(CDPATH= cd -P "$(dirname "$0")/.." && pwd)
tmp=${TMPDIR:-/tmp}
case "$tmp" in
  /*) ;;
  *) printf '%s\n' 'An absolute temporary directory is required.' >&2; exit 1 ;;
esac
session=$(mktemp -d "$tmp/skygrid-workbench.XXXXXXXX")
trap 'rm -rf "$session"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
config="$session/config.yaml"
printf 'Local editor at http://127.0.0.1:8080\nOpen this private file locally for the generated password.\n%s\n' "$config"
# code-server creates a random password in the missing private configuration.
# A clean environment prevents inherited auth, socket or proxy settings.
env -i HOME="$session" PATH="$PATH" "$editor" \
  --config "$config" --user-data-dir "$session/data" --extensions-dir "$session/extensions" \
  --bind-addr 127.0.0.1:8080 --auth password --disable-proxy \
  --disable-telemetry --disable-update-check "$project"
