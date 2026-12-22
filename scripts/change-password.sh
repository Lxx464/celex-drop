#!/usr/bin/env bash
# Store the password in the private data directory (not .env or Git).
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
# Match the deployment helper on NAS systems without a writable home directory.
if [ ! -d "${HOME:-/nonexistent}" ]; then
  export HOME="$(dirname "$PWD")/.celex-drop-home"
  mkdir -p "$HOME/.docker"
  chmod 700 "$HOME" "$HOME/.docker"
  export DOCKER_CONFIG="$HOME/.docker"
fi
min=16
case "${1:-}" in
  '') ;;
  --allow-short) min=8; printf '%s\n' 'Warning: a shorter password weakens protection of the admin dashboard.' ;;
  *) echo 'Usage: bash scripts/change-password.sh [--allow-short]' >&2; exit 1 ;;
esac
[ -f .env ] && [ -d data ] && [ -w data ] || { echo 'Missing local .env or writable data directory.' >&2; exit 1; }
[ -O data ] || { echo 'Run as the owner of the data directory (matching PUID).' >&2; exit 1; }
docker compose config --quiet
IFS= read -rsp "New admin password ($min–256 characters): " password; echo
IFS= read -rsp 'Confirm password: ' confirmation; echo
[ "$password" = "$confirmation" ] || { echo 'Passwords differ. Nothing changed.' >&2; exit 1; }
unset confirmation
[ "${#password}" -ge "$min" ] && [ "${#password}" -le 256 ] || { echo "Choose $min–256 characters. Nothing changed." >&2; exit 1; }
env_tmp=$(mktemp .env.XXXXXX)
secret_tmp=$(mktemp data/.admin-password.XXXXXX)
trap 'rm -f -- "$env_tmp" "$secret_tmp"' EXIT
printf '%s' "$password" > "$secret_tmp"
unset password
while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in
    ADMIN_PASSWORD=*|ADMIN_PASSWORD_FILE=*|ADMIN_PASSWORD_MIN_LENGTH=*) ;;
    *) printf '%s\n' "$line" ;;
  esac
done < .env > "$env_tmp"
printf '\nADMIN_PASSWORD_FILE=/data/.admin-password\nADMIN_PASSWORD_MIN_LENGTH=%s\n' "$min" >> "$env_tmp"
chmod 600 "$env_tmp" "$secret_tmp"
# The file is inside the existing private bind mount, not served by HTTP.
mv "$secret_tmp" data/.admin-password
mv "$env_tmp" .env
docker compose config --quiet
if docker compose up -d --force-recreate --wait --wait-timeout 90; then
  echo 'Password changed and service healthy.'
else
  echo 'The new password is saved locally, but the service did not become healthy. Inspect Compose logs; data was not deleted.' >&2
  exit 1
fi
