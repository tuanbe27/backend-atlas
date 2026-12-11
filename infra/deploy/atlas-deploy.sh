#!/usr/bin/env bash
# Forced command for the CI deploy key on the VPS.
#
# Installed by hand (CI must not be able to replace its own forced command):
#   install -m 755 infra/deploy/atlas-deploy.sh /usr/local/bin/atlas-deploy
# authorized_keys line:
#   restrict,command="/usr/local/bin/atlas-deploy" ssh-ed25519 AAAA... atlas-deploy-ci
#
# The only thing the key can do:  ssh root@vps "deploy <40-hex-sha>" < repo.tar
# Steps: unpack → back up current files + image → build & restart api →
#        wait until /info reports the new commit → on failure, roll back.
set -euo pipefail

APP_DIR=/opt/backend-atlas
PREV_DIR=/opt/backend-atlas.prev
IMAGE=backend-atlas-api
CONTAINER=atlas-api
MAX_TAR_BYTES=$((50 * 1024 * 1024))
LOG=/var/log/atlas-deploy.log

exec > >(tee -a "$LOG") 2>&1
log() { echo "[$(date -u +%FT%TZ)] $*"; }

# One deploy at a time.
exec 9>/var/lock/atlas-deploy.lock
flock -n 9 || { log "another deploy is running"; exit 1; }

# Only accept: deploy <sha>
read -r cmd sha extra <<<"${SSH_ORIGINAL_COMMAND:-}"
if [[ "${cmd:-}" != deploy || ! "${sha:-}" =~ ^[0-9a-f]{40}$ || -n "${extra:-}" ]]; then
  log "rejected command: ${SSH_ORIGINAL_COMMAND:-<none>}"
  echo "usage: deploy <40-hex-commit-sha>  (repo tar on stdin)" >&2
  exit 2
fi

prev_sha=$(cat "$APP_DIR/.deployed-commit" 2>/dev/null || echo none)
log "deploy $sha (current: $prev_sha)"

incoming=$(mktemp -d /opt/backend-atlas-incoming.XXXXXX)
trap 'rm -rf "$incoming"' EXIT
head -c "$MAX_TAR_BYTES" | tar -x --no-same-owner -C "$incoming"
[[ -f "$incoming/infra/compose.yaml" ]] || { log "tar has no infra/compose.yaml"; exit 3; }

# Back up what is running now, so a failed deploy can be undone.
mkdir -p "$APP_DIR" "$PREV_DIR"
rsync -a --delete "$APP_DIR"/ "$PREV_DIR"/
if docker image inspect "$IMAGE:latest" >/dev/null 2>&1; then
  docker tag "$IMAGE:latest" "$IMAGE:previous"
fi

rsync -a --delete --exclude=.deployed-commit "$incoming"/ "$APP_DIR"/

live_commit() {
  docker exec "$CONTAINER" wget -qO- http://127.0.0.1:3000/info 2>/dev/null \
    | sed -n 's/.*"commit":"\([^"]*\)".*/\1/p'
}

wait_for_commit() {
  local want=$1
  for _ in $(seq 1 30); do
    [[ "$(live_commit)" == "$want" ]] && return 0
    sleep 2
  done
  return 1
}

rollback() {
  log "deploy failed — rolling back to $prev_sha"
  rsync -a --delete "$PREV_DIR"/ "$APP_DIR"/
  if docker image inspect "$IMAGE:previous" >/dev/null 2>&1; then
    docker tag "$IMAGE:previous" "$IMAGE:latest"
    (cd "$APP_DIR/infra" && docker compose up -d --no-build api) || true
  fi
  if wait_for_commit "$prev_sha"; then log "rollback ok"; else log "ROLLBACK DID NOT COME UP — check by hand"; fi
  exit 1
}

cd "$APP_DIR/infra"
COMMIT_SHA="$sha" docker compose up -d --build api || rollback
wait_for_commit "$sha" || rollback

echo "$sha" > "$APP_DIR/.deployed-commit"
log "deploy ok: $sha"
