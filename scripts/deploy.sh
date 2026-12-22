#!/bin/sh
# Pull the main branch and rebuild only this Compose project. No scheduled jobs.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT"
if [ ! -d "${HOME:-/nonexistent}" ]; then
  HOME="$(dirname "$ROOT")/.celex-drop-home"
  export HOME
  mkdir -p "$HOME/.docker"
  chmod 700 "$HOME" "$HOME/.docker"
  DOCKER_CONFIG="$HOME/.docker"
  export DOCKER_CONFIG
fi
if [ ! -d .git ] || [ ! -f .env ] || [ ! -d data ]; then
  echo 'Abort: a Git checkout, local .env and data directory are required.' >&2
  exit 1
fi
git_cmd() {
  if command -v git >/dev/null 2>&1; then
    git "$@"
  else
    docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp \
      -v "$ROOT:/git" -w /git alpine/git "$@"
  fi
}
LOCK=.git/celex-drop-deploy.lock
mkdir "$LOCK" || { echo 'Abort: another deployment holds the lock.' >&2; exit 1; }
trap 'rmdir "$LOCK"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
[ "$(git_cmd symbolic-ref --short HEAD)" = main ] || { echo 'Abort: expected main branch.' >&2; exit 1; }
[ -z "$(git_cmd status --porcelain --untracked-files=no)" ] || { echo 'Abort: tracked local changes.' >&2; exit 1; }
git_cmd check-ignore -q .env || { echo 'Abort: .env is not ignored.' >&2; exit 1; }
git_cmd check-ignore -q data/ || { echo 'Abort: data is not ignored.' >&2; exit 1; }
PREVIOUS=$(git_cmd rev-parse HEAD)
git_cmd fetch origin main
TARGET=$(git_cmd rev-parse origin/main)
PATHS=$(git_cmd ls-tree -r --name-only "$TARGET")
if printf '%s\n' "$PATHS" | grep -Eq '^(\.env($|/)|data($|/))'; then
  echo 'Abort: target commit tracks deployment configuration or data.' >&2
  exit 1
fi
printf 'Previous commit: %s\nTarget commit: %s\n' "$PREVIOUS" "$TARGET"
git_cmd merge --ff-only "$TARGET"
docker compose config --quiet
if docker compose up -d --build --wait --wait-timeout 90; then
  docker compose ps
  printf 'Deployed commit: %s\n' "$TARGET"
else
  echo "Deployment failed. Previous commit: $PREVIOUS. Local data was not deleted; inspect logs before making further changes." >&2
  exit 1
fi
