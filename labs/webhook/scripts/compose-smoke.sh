#!/usr/bin/env bash
set -euo pipefail

# Runs against the compose stack started by .github/workflows/lab-webhook.yml:
#   docker compose -f labs/webhook/compose.yaml --profile webhook up -d --build
API_URL="${API_URL:-http://localhost:3002}"
WEBHOOK_SECRET="${WEBHOOK_SECRET_CURRENT:-lab2-secret-current}"
ORDER_ID=101

fail() {
  echo "compose smoke failed: $*" >&2
  exit 1
}

wait_for_health() {
  local code
  for _ in $(seq 1 60); do
    code=$(curl -s -o /dev/null -w '%{http_code}' "$API_URL/health" || true)
    [ "$code" = "200" ] && return 0
    sleep 2
  done
  curl -sS "$API_URL/health" >&2 || true
  fail "API did not answer /health within 120s"
}

wait_for_health

run_json=$(curl -fsS -X POST "$API_URL/runs")
run_id=$(printf '%s' "$run_json" | jq -r '.runId // empty')
[ -n "$run_id" ] || fail "POST /runs returned no runId: $run_json"

body='{"id":101,"updated_at":"2026-05-01T10:00:00Z","email":"smoke@example.com","financial_status":"paid","fulfillment_status":null,"total_price":"99.00","shipping_address":{"city":"Ha Noi"},"note":null}'
signature=$(printf '%s' "$body" | openssl dgst -sha256 -hmac "$WEBHOOK_SECRET" -binary | base64)

response=$(curl -fsS -X POST "$API_URL/runs/$run_id/webhooks/shopify" \
  -H 'Content-Type: application/json' \
  -H "X-Shopify-Hmac-Sha256: $signature" \
  -H 'X-Shopify-Webhook-Id: wh-smoke' \
  -H 'X-Shopify-Topic: orders/updated' \
  -H 'X-Shopify-Shop-Domain: demo.myshopify.com' \
  -d "$body")

[ "$(printf '%s' "$response" | jq -r '.status // empty')" = "accepted" ] \
  || fail "webhook was not accepted: $response"
[ "$(printf '%s' "$response" | jq -r '.enqueued // false')" = "true" ] \
  || fail "webhook was not enqueued: $response"

effects=0
for _ in $(seq 1 60); do
  effects=$(curl -s "$API_URL/runs/$run_id/orders/$ORDER_ID" | jq -r '.effectsCount // 0')
  [ "$effects" = "1" ] && break
  sleep 1
done
[ "$effects" = "1" ] || fail "order $ORDER_ID never reached effectsCount=1 (got $effects)"

metrics=$(curl -fsS "$API_URL/runs/$run_id/metrics")
processed=$(printf '%s' "$metrics" | jq -r '.processed')
[ "$processed" = "1" ] || fail "metrics.processed expected 1, got $processed: $metrics"

echo "compose smoke OK: run=$run_id order=$ORDER_ID effects=$effects"
printf 'metrics: %s\n' "$(printf '%s' "$metrics" | jq -c .)"
