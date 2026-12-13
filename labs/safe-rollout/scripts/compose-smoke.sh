#!/usr/bin/env bash
set -euo pipefail
here="$(cd -- "$(dirname -- "$0")/.." && pwd)"
dc=(docker compose -f "$here/compose.yaml" --profile rollout)
api=http://127.0.0.1:3008
json=(-H 'content-type: application/json')
: "${PROVIDER_HMAC_SECRET:?export the same synthetic HMAC secret used to start compose}"
for i in {1..60}; do
  if curl -fsS "$api/health" > /dev/null 2>&1; then break; fi
  if [[ "$i" == 60 ]]; then echo "lab API did not become healthy" >&2; exit 1; fi
  sleep 1
done
read -r run shop < <(curl -fsS "${json[@]}" --data '{"shopCount":2}' "$api/runs" | node -e \
  'const a=JSON.parse(require("fs").readFileSync(0)); console.log(a.runId,a.shops[0])')
setflag() {
  curl -fsS -X PUT "${json[@]}" -d "$1" "$api/runs/$run/flags/expiring_tokens" > /dev/null
}
setflag '{"percent":100,"reason":"compose smoke"}'
curl -fsS --get --data-urlencode "shop=$shop" "$api/runs/$run/flags/expiring_tokens/evaluate" \
 | node -e 'if(!JSON.parse(require("fs").readFileSync(0)).on) process.exit(1)'
echo "A: evaluated 100% flag on"
path="/internal/runs/$run/shops/$shop/token"
test "$(curl -sS -o /dev/null -w '%{http_code}' --data '{}' "${json[@]}" "$api$path")" = 404
provider() {
  local timestamp signature
  timestamp="$(date +%s)"
  signature="$(printf '%s.POST.%s.{}' "$timestamp" "$path" | openssl dgst -sha256 -hmac "$PROVIDER_HMAC_SECRET" -r | cut -d' ' -f1)"
  "${dc[@]}" exec -T lab8-api node -e '
    const [path,timestamp,signature,kind] = process.argv.slice(1);
    fetch("http://127.0.0.1:3108"+path,{method:"POST",headers:{"content-type":"application/json",
      "x-atlas-timestamp":timestamp,"x-atlas-signature":signature},body:"{}"})
      .then(async r=>{if(!r.ok)throw Error();const b=await r.json();
        if(b.kind!==kind || typeof b.accessToken!=="string")throw Error();})
      .catch(()=>{console.error("provider response did not meet smoke checks");process.exitCode=1;});
  ' "$path" "$timestamp" "$signature" "$1"
}
provider legacy
echo "B: signed internal provider ok; public port returns 404"
curl -fsS "${json[@]}" -d '{"batchSize":2}' "$api/runs/$run/migrations/expiring-tokens/run" \
 | node -e 'if(JSON.parse(require("fs").readFileSync(0)).migrated!==2) process.exit(1)'
echo "D: migrated and verified both canary shops"
"${dc[@]}" exec -T postgres psql -U rollout -d rollout -v ON_ERROR_STOP=1 -v run="$run" -v shop="$shop" <<'SQL' > /dev/null
UPDATE shop_tokens SET access_expires_at=now()-interval '1 second'
WHERE run_id=:'run'::uuid AND shop=:'shop';
SQL
provider expiring
curl -fsS "$api/runs/$run/metrics" | node -e '
 const m=JSON.parse(require("fs").readFileSync(0));
 if(m.refresh_calls!==1 || m.migrated!==2 || m.provider_ok!==2 || m.flag_on!==1) process.exit(1);
 console.log("C + metrics:",JSON.stringify({refresh_calls:m.refresh_calls,migrated:m.migrated,provider_ok:m.provider_ok,flag_on:m.flag_on}));
'
echo 'compose-smoke Safe Rollout: PASS'
