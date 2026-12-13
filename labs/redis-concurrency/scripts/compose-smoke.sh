#!/usr/bin/env bash
set -euo pipefail
base=${BASE_URL:-http://127.0.0.1:3003}
get() { curl -fsS --max-time 10 "$1"; }
post() { curl -fsS --max-time 10 -X POST "$@"; }
jq_assert() { jq -e "$1" >/dev/null; }
for ((i=0; i<30; i++)); do
  if get "$base/health" | jq_assert '.status == "ok"'; then break; fi
  sleep 1
done
get "$base/health" | jq_assert '.status == "ok"'
run=$(post "$base/runs" | jq -er '.runId')
root="$base/runs/$run"
shop="$root/shops/demo-shop"
get "$shop/summary" | jq_assert '.source == "db" and .orderCount == 0'
get "$shop/summary" | jq_assert '.source == "cache" and .orderCount == 0'
post "$shop/orders" -H 'content-type: application/json' -d '{"totalCents":1200}' | jq_assert '.totalCents == 1200'
export base shop
seq 1 8 | xargs -P 8 -I '{}' bash -c '
  set -o pipefail
  curl -fsS --max-time 10 "$shop/summary?mode=lock" | jq -e ".orderCount == 1 and .totalCents == 1200" >/dev/null
'
post "$shop/sync" | jq_assert '.status == "applied"'
post "$shop/admin-calls" >/dev/null
get "$root/metrics" | jq_assert '
  .db_queries == 2 and .cache_hit >= 1 and .invalidated == 1 and .rebuild_lock_acquired == 2
  and .lock_acquired == 1 and .rate_allowed == 1'
printf 'Redis lab compose smoke passed for A–D (%s)\n' "$run"
