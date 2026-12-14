#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
npm run build
# Each invocation must fail in the named test, not during setup or teardown.
# A changed error (e.g. broker not starting) must not count as evidence.
negative() {
  local bug=$1 case_id=$2 expected=$3 output
  echo "Checking $bug against $case_id"
  if output=$(LAB_BUG="$bug" ./node_modules/.bin/jest --no-color --runInBand -t "^$case_id " 2>&1); then
    printf '%s\n' "$output"
    echo "$case_id unexpectedly passed with $bug" >&2
    exit 1
  fi
  printf '%s\n' "$output"
  grep -Fq "● $case_id " <<< "$output"
  grep -Eq "$expected" <<< "$output"
  grep -Eq "Tests: +1 failed" <<< "$output"
  echo "Verified $bug -> $case_id"
}
negative auto-ack T2 'After crash: ready=0, sent=1'
negative ack-before-db T2 'After crash: ready=0, sent=1'
negative without-inbox T2 'Received length: +2'
negative unlimited-prefetch T3 'Expected: +> 0.9'
negative without-dlx T4 'Received: +0'
negative without-mandatory T6 'Received: +201'
negative without-confirm T6 'Received: +201'
